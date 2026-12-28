/**
 * Async messaging inbox (#10) action tests. The @/db boundary is mocked at
 * the drizzle chain level (the actions own their queries); the email
 * transport is mocked at deliverViaSmtp while the REAL recipient validation
 * (isValidEmailRecipient) and KV parsing (smtpSettingsFromKv) run.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  // Rows returned by plain select().from().where().limit() lookups — the
  // shape differs per caller (submit resolves {id,slug} pages; mark-read
  // resolves {readAt}); each test sets the shape it needs.
  whereRows: [] as Array<Record<string, unknown>>,
  messageRows: [] as Array<{
    message: {
      id: number;
      pageId: number;
      name: string | null;
      email: string;
      body: string;
      readAt: string | null;
      repliedAt: string | null;
      replyBody: string | null;
    };
    pageTitle: string;
  }>,
  insertValues: vi.fn(),
  updateSet: vi.fn(),
  updateWhere: vi.fn(),
  deleteWhere: vi.fn(),
  updateSetting: vi.fn(async () => undefined),
  getSetting: vi.fn(async (): Promise<string | null> => "true"),
  getSettings: vi.fn(async (): Promise<Record<string, string>> => ({})),
  deliverViaSmtp: vi.fn(async (): Promise<{ ok: boolean; error: string | null }> => ({
    ok: true,
    error: null,
  })),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "127.0.0.1" }),
}));
vi.mock("@/lib/demo-guard", () => ({ demoGuard: () => null }));
vi.mock("@/server/access", () => ({ requireInstanceAdmin: async () => null }));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: () => ({ ok: true, remaining: 4, resetAt: Date.now() + 60_000 }),
}));
vi.mock("@/server/queries", () => ({
  getSetting: mocks.getSetting,
  getSettings: mocks.getSettings,
  updateSetting: mocks.updateSetting,
}));
vi.mock("@/lib/notifications/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications/email")>();
  return { ...actual, deliverViaSmtp: mocks.deliverViaSmtp };
});
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => mocks.whereRows }),
        innerJoin: () => ({
          where: () => ({
            limit: async () => mocks.messageRows,
            orderBy: () => ({ limit: async () => mocks.messageRows }),
          }),
          orderBy: () => ({ limit: async () => mocks.messageRows }),
        }),
        orderBy: () => ({ limit: async () => mocks.messageRows }),
      }),
    }),
    insert: () => ({ values: mocks.insertValues }),
    update: () => ({
      set: (vals: unknown) => {
        mocks.updateSet(vals);
        return { where: mocks.updateWhere };
      },
    }),
    delete: () => ({ where: mocks.deleteWhere }),
  },
}));

import { redirect } from "next/navigation";
import {
  deleteMessageAction,
  markMessageReadAction,
  replyToMessageAction,
  setMessageFormEnabledAction,
  submitMessageAction,
} from "@/server/actions/messages";

function fd(data: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(data)) f.set(k, v);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.whereRows = [{ id: 7, slug: "ada" }];
  mocks.messageRows = [];
  mocks.getSetting.mockResolvedValue("true");
  mocks.getSettings.mockResolvedValue({});
  mocks.deliverViaSmtp.mockResolvedValue({ ok: true, error: null });
});

describe("submitMessageAction", () => {
  it("inserts the message and redirects to the success banner", async () => {
    await expect(
      submitMessageAction(
        fd({
          pageId: "7",
          name: "Grace",
          email: "grace@example.com",
          message: "Hello there",
          ts: String(Date.now() - 5000),
        }),
      ),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.insertValues).toHaveBeenCalledWith({
      pageId: 7,
      name: "Grace",
      email: "grace@example.com",
      body: "Hello there",
    });
  });

  it("stores a missing name as NULL", async () => {
    await expect(
      submitMessageAction(
        fd({
          pageId: "7",
          email: "grace@example.com",
          message: "Hi",
          ts: String(Date.now() - 5000),
        }),
      ),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ name: null }),
    );
  });

  it("honeypot fills are dropped silently", async () => {
    await expect(
      submitMessageAction(
        fd({
          pageId: "7",
          email: "bot@example.com",
          message: "spam",
          website: "http://spam.example",
          ts: String(Date.now() - 5000),
        }),
      ),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.insertValues).not.toHaveBeenCalled();
  });

  it("too-fast submissions are dropped (time-trap)", async () => {
    await expect(
      submitMessageAction(
        fd({
          pageId: "7",
          email: "fast@example.com",
          message: "hi",
          ts: String(Date.now() - 10),
        }),
      ),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.insertValues).not.toHaveBeenCalled();
  });

  it("rejects an invalid recipient email", async () => {
    await expect(
      submitMessageAction(
        fd({
          pageId: "7",
          email: "not-an-email",
          message: "hi",
          ts: String(Date.now() - 5000),
        }),
      ),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.insertValues).not.toHaveBeenCalled();
  });

  it("rejects when the form is turned off", async () => {
    mocks.getSetting.mockResolvedValue("false");
    await expect(
      submitMessageAction(
        fd({
          pageId: "7",
          email: "grace@example.com",
          message: "hi",
          ts: String(Date.now() - 5000),
        }),
      ),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.insertValues).not.toHaveBeenCalled();
  });

  it("junk pageId redirects home without inserting", async () => {
    mocks.whereRows = [];
    await expect(
      submitMessageAction(fd({ pageId: "999999", email: "a@b.co", message: "x" })),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.insertValues).not.toHaveBeenCalled();
  });
});

describe("replyToMessageAction", () => {
  const row = {
    message: {
      id: 3,
      pageId: 7,
      name: "Ada",
      email: "ada@example.com",
      body: "Hello!",
      readAt: null,
      repliedAt: null,
      replyBody: null,
    },
    pageTitle: "My Page",
  };

  it("sends via SMTP and records the reply (marks read)", async () => {
    mocks.messageRows = [row];
    mocks.getSettings.mockResolvedValue({
      smtpHost: "smtp.example.com",
      smtpPort: "587",
      smtpFrom: "owner@example.com",
    });
    await expect(
      replyToMessageAction(fd({ messageId: "3", reply: "On it!" })),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.deliverViaSmtp).toHaveBeenCalledWith(
      expect.objectContaining({ host: "smtp.example.com", from: "owner@example.com" }),
      expect.objectContaining({ to: "ada@example.com" }),
    );
    expect(mocks.updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ replyBody: "On it!", repliedAt: expect.any(String) }),
    );
  });

  it("reports an unconfigured transport without updating", async () => {
    mocks.messageRows = [row];
    mocks.getSettings.mockResolvedValue({});
    await expect(
      replyToMessageAction(fd({ messageId: "3", reply: "On it!" })),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.deliverViaSmtp).not.toHaveBeenCalled();
    expect(mocks.updateSet).not.toHaveBeenCalled();
  });

  it("reports a failed send without recording a reply", async () => {
    mocks.messageRows = [row];
    mocks.getSettings.mockResolvedValue({ smtpHost: "smtp.example.com", smtpFrom: "o@example.com" });
    mocks.deliverViaSmtp.mockResolvedValue({ ok: false, error: "connection refused" });
    await expect(
      replyToMessageAction(fd({ messageId: "3", reply: "On it!" })),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.updateSet).not.toHaveBeenCalled();
  });

  it("rejects an empty reply", async () => {
    mocks.messageRows = [row];
    await expect(
      replyToMessageAction(fd({ messageId: "3", reply: "   " })),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.deliverViaSmtp).not.toHaveBeenCalled();
  });
});

describe("markMessageReadAction", () => {
  it("marks an unread message read", async () => {
    mocks.whereRows = [{ readAt: null }];
    await expect(markMessageReadAction(fd({ messageId: "3" }))).rejects.toThrow(
      /NEXT_REDIRECT/,
    );
    expect(mocks.updateSet).toHaveBeenCalled();
  });

  it("leaves an already-read message alone", async () => {
    mocks.whereRows = [{ readAt: "2026-12-28 05:00:00" }];
    await expect(markMessageReadAction(fd({ messageId: "3" }))).rejects.toThrow(
      /NEXT_REDIRECT/,
    );
    expect(mocks.updateSet).not.toHaveBeenCalled();
  });
});

describe("deleteMessageAction", () => {
  it("deletes the message row", async () => {
    await expect(deleteMessageAction(fd({ messageId: "3" }))).rejects.toThrow(
      /NEXT_REDIRECT/,
    );
    expect(mocks.deleteWhere).toHaveBeenCalled();
  });
});

describe("setMessageFormEnabledAction", () => {
  it("writes true when the checkbox is on", async () => {
    await expect(
      setMessageFormEnabledAction(fd({ messageFormEnabled: "on" })),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    expect(mocks.updateSetting).toHaveBeenCalledWith("messageFormEnabled", "true");
  });

  it("writes false when the checkbox is absent", async () => {
    await expect(setMessageFormEnabledAction(fd({}))).rejects.toThrow(
      /NEXT_REDIRECT/,
    );
    expect(mocks.updateSetting).toHaveBeenCalledWith("messageFormEnabled", "false");
  });
});

// redirect() is imported for type parity with the action surface; the tests
// assert the NEXT_REDIRECT rejection directly.
void redirect;
