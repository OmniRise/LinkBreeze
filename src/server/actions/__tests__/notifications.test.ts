import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => {
  interface Attempt { attempt: number; ok: boolean; httpStatus: number | null; error: string | null }
  interface DeliveryOutcome { ok: boolean; attempts: Attempt[] }
  return {
    demoGuard: vi.fn((): { success: false; error: string; errorCode: string } | null => null),
    getSession: vi.fn(async (): Promise<{ userId: number } | null> => ({ userId: 1 })),
    revalidatePath: vi.fn(),
    getConfigByPage: vi.fn<(pageId: number) => Promise<Record<string, unknown> | null>>(
      async () => null,
    ),
    createConfig: vi.fn<(input: Record<string, unknown>) => Promise<unknown>>(
      async () => ({}),
    ),
    updateConfig: vi.fn<(id: number, input: Record<string, unknown>) => Promise<void>>(
      async () => undefined,
    ),
    deleteForPage: vi.fn<(pageId: number) => Promise<void>>(async () => undefined),
    deliverToWebhook: vi.fn<(...args: unknown[]) => Promise<DeliveryOutcome>>(
      async () => ({ ok: true, attempts: [{ attempt: 1, ok: true, httpStatus: 200, error: null }] }),
    ),
    deliverEmail: vi.fn<(...args: unknown[]) => Promise<DeliveryOutcome>>(
      async () => ({ ok: true, attempts: [{ attempt: 1, ok: true, httpStatus: null, error: null }] }),
    ),
    getCapabilitiesForUser: vi.fn<(userId: number) => Promise<{ roleText: string | null; caps: { manageInstance: boolean } }>>(
      async (userId: number) => ({
        roleText: userId === 1 ? "admin" : "member",
        caps: { manageInstance: userId === 1 },
      }),
    ),
  };
});

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/demo-guard", () => ({ demoGuard: mocks.demoGuard }));
vi.mock("@/server/queries/notifications", () => ({
  getNotificationConfigByPage: mocks.getConfigByPage,
  createNotificationConfig: mocks.createConfig,
  updateNotificationConfig: mocks.updateConfig,
  deleteNotificationConfigForPage: mocks.deleteForPage,
}));
vi.mock("@/server/notifications/emit", () => ({
  deliverToWebhook: mocks.deliverToWebhook,
  deliverEmailNotification: mocks.deliverEmail,
}));
vi.mock("@/server/queries", () => ({
  getCapabilitiesForUser: mocks.getCapabilitiesForUser,
}));

import {
  deleteNotificationConfigAction,
  saveNotificationConfigAction,
  sendTestNotificationAction,
} from "@/server/actions/notifications";

function fd(data: Record<string, string>): FormData {
  const out = new FormData();
  for (const [k, v] of Object.entries(data)) out.set(k, v);
  return out;
}

const VALID = {
  pageId: "3",
  url: "https://discord.com/api/webhooks/1/abc",
  provider: "discord",
  enabled: "true",
  clicksThreshold: "100",
  viewsThreshold: "",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.demoGuard.mockReturnValue(null);
  mocks.getSession.mockResolvedValue({ userId: 1 });
  mocks.getConfigByPage.mockResolvedValue(null);
  mocks.deliverToWebhook.mockResolvedValue({
    ok: true,
    attempts: [{ attempt: 1, ok: true, httpStatus: 200, error: null }],
  });
  // Re-establish the admin baseline — clearAllMocks clears CALLS only, so an
  // implementation replaced by a member test would otherwise leak into later tests.
  mocks.getCapabilitiesForUser.mockImplementation(async (userId: number) => ({
    roleText: userId === 1 ? "admin" : "member",
    caps: { manageInstance: userId === 1 },
  }));
});

describe("instance-admin gate (#124 hardening)", () => {
  // Webhook URLs are fetched server-side (SSRF posture) and embed receiver
  // tokens — the whole surface is instance-admin-only, mirroring the
  // analyticsScript/customCss gate (511c9b0). The UI already hides the
  // Integration tab from members; these tests close direct action calls.
  function asMember() {
    mocks.getSession.mockResolvedValue({ userId: 2 });
  }

  it("refuses config save from a non-instance-admin", async () => {
    asMember();
    const res = await saveNotificationConfigAction(fd(VALID));
    expect(res.success).toBe(false);
    if (!res.success) expect(res.errorCode).toBe("forbidden");
    expect(mocks.createConfig).not.toHaveBeenCalled();
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });

  it("refuses test-send from a non-instance-admin", async () => {
    asMember();
    mocks.getConfigByPage.mockResolvedValue({
      id: 7, pageId: 3, url: VALID.url, provider: "discord",
      clicksThreshold: 100, viewsThreshold: null,
    });
    const res = await sendTestNotificationAction(fd({ pageId: "3" }));
    expect(res.success).toBe(false);
    if (!res.success) expect(res.errorCode).toBe("forbidden");
    expect(mocks.deliverToWebhook).not.toHaveBeenCalled();
  });

  it("refuses config delete from a non-instance-admin", async () => {
    asMember();
    const res = await deleteNotificationConfigAction(fd({ pageId: "3" }));
    expect(res.success).toBe(false);
    if (!res.success) expect(res.errorCode).toBe("forbidden");
    expect(mocks.deleteForPage).not.toHaveBeenCalled();
  });

  it("still lets an instance admin save, test, and delete", async () => {
    mocks.getConfigByPage.mockResolvedValue({
      id: 7, pageId: 3, url: VALID.url, provider: "discord",
      clicksThreshold: 100, viewsThreshold: null,
    });
    expect((await saveNotificationConfigAction(fd(VALID))).success).toBe(true);
    expect((await sendTestNotificationAction(fd({ pageId: "3" }))).success).toBe(true);
    expect((await deleteNotificationConfigAction(fd({ pageId: "3" }))).success).toBe(true);
    expect(mocks.getCapabilitiesForUser).toHaveBeenCalledTimes(3);
  });
});

describe("saveNotificationConfigAction", () => {
  it("guards demo mode FIRST, before session and parsing", async () => {
    mocks.demoGuard.mockReturnValue({ success: false, error: "demo", errorCode: "demo" });
    const res = await saveNotificationConfigAction(fd({ pageId: "1" }));
    expect(res.success).toBe(false);
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it("rejects when unauthenticated", async () => {
    mocks.getSession.mockResolvedValue(null);
    const res = await saveNotificationConfigAction(fd(VALID));
    expect(res.success).toBe(false);
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });

  it("rejects non-http(s) webhook URLs", async () => {
    const res = await saveNotificationConfigAction(fd({ ...VALID, url: "file:///etc/passwd" }));
    expect(res.success).toBe(false);
    const res2 = await saveNotificationConfigAction(fd({ ...VALID, url: "not a url" }));
    expect(res2.success).toBe(false);
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });

  it("creates with parsed thresholds: empty string = null (metric off)", async () => {
    const res = await saveNotificationConfigAction(fd(VALID));
    expect(res.success).toBe(true);
    expect(mocks.createConfig).toHaveBeenCalledTimes(1);
    const arg = mocks.createConfig.mock.calls[0][0] as Record<string, unknown>;
    expect(arg).toMatchObject({
      pageId: 3,
      enabled: true,
      clicksThreshold: 100,
      viewsThreshold: null,
      provider: "discord",
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("updates the existing config for the page instead of creating a second row", async () => {
    mocks.getConfigByPage.mockResolvedValue({ id: 42, pageId: 3 });
    await saveNotificationConfigAction(fd(VALID));
    expect(mocks.createConfig).not.toHaveBeenCalled();
    expect(mocks.updateConfig).toHaveBeenCalledTimes(1);
    expect(mocks.updateConfig.mock.calls[0]?.[0]).toBe(42);
  });

  it("treats junk thresholds as off", async () => {
    await saveNotificationConfigAction(
      fd({ ...VALID, clicksThreshold: "-5", viewsThreshold: "abc" }),
    );
    const arg = mocks.createConfig.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(arg.clicksThreshold).toBeNull();
    expect(arg.viewsThreshold).toBeNull();
  });

  it("persists enabled=false", async () => {
    await saveNotificationConfigAction(fd({ ...VALID, enabled: "false" }));
    expect((mocks.createConfig.mock.calls[0]?.[0] as Record<string, unknown>).enabled).toBe(false);
  });
});

describe("sendTestNotificationAction", () => {
  it("requires a saved config", async () => {
    mocks.getConfigByPage.mockResolvedValue(null);
    const res = await sendTestNotificationAction(fd({ pageId: "3" }));
    expect(res.success).toBe(false);
    expect(mocks.deliverToWebhook).not.toHaveBeenCalled();
  });

  it("reports a delivered test with detail=null through the REAL pipeline call", async () => {
    mocks.getConfigByPage.mockResolvedValue({
      id: 7, pageId: 3, url: VALID.url, provider: "discord",
      clicksThreshold: 100, viewsThreshold: null,
    });
    const res = await sendTestNotificationAction(fd({ pageId: "3" }));
    expect(res.success).toBe(true);
    expect((res as { detail: string | null }).detail).toBeNull();
    expect(mocks.deliverToWebhook).toHaveBeenCalledTimes(1);
    const [config, event] = mocks.deliverToWebhook.mock.calls[0] as [
      { id: number },
      { type: string; dedupeKey: string },
    ];
    expect(config.id).toBe(7);
    expect(event.type).toBe("test");
    expect(event.dedupeKey).toMatch(/^test:7:/);
  });

  it("surfaces the last failure reason as detail on a failed delivery", async () => {
    mocks.getConfigByPage.mockResolvedValue({
      id: 7, pageId: 3, url: VALID.url, provider: "discord",
      clicksThreshold: 100, viewsThreshold: null,
    });
    mocks.deliverToWebhook.mockResolvedValue({
      ok: false,
      attempts: [
        { attempt: 1, ok: false, httpStatus: 500, error: "HTTP 500" },
        { attempt: 2, ok: false, httpStatus: 503, error: "HTTP 503" },
      ],
    });
    const res = await sendTestNotificationAction(fd({ pageId: "3" }));
    expect(res.success).toBe(true);
    expect((res as { detail: string | null }).detail).toBe("HTTP 503");
  });
});

describe("email provider (#130)", () => {
  it("saves an email config with a valid recipient in the url column", async () => {
    const res = await saveNotificationConfigAction(fd({
      pageId: "3",
      url: "owner@example.com",
      provider: "email",
      enabled: "true",
    }));
    expect(res.success).toBe(true);
    expect(mocks.createConfig).toHaveBeenCalled();
    const input = mocks.createConfig.mock.calls[0][0] as {
      provider: string;
      url: string;
    };
    expect(input.provider).toBe("email");
    expect(input.url).toBe("owner@example.com");
  });

  it("rejects an email config whose recipient is not an email address", async () => {
    const res = await saveNotificationConfigAction(fd({
      pageId: "3",
      url: "not-an-email",
      provider: "email",
      enabled: "true",
    }));
    expect(res.success).toBe(false);
    expect(mocks.createConfig).not.toHaveBeenCalled();
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });

  it("rejects an email config whose url is a webhook URL", async () => {
    const res = await saveNotificationConfigAction(fd({
      pageId: "3",
      url: "https://example.com/hook",
      provider: "email",
      enabled: "true",
    }));
    expect(res.success).toBe(false);
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });

  it("still rejects non-http(s) URLs for webhook providers", async () => {
    const res = await saveNotificationConfigAction(fd({
      pageId: "3",
      url: "ftp://example.com/hook",
      provider: "generic",
      enabled: "true",
    }));
    expect(res.success).toBe(false);
  });

  it("routes the test send through the SMTP transport for email configs", async () => {
    mocks.getConfigByPage.mockResolvedValue({
      id: 9, pageId: 3, url: "owner@example.com", provider: "email",
      clicksThreshold: null, viewsThreshold: null,
    });
    const res = await sendTestNotificationAction(fd({ pageId: "3" }));
    expect(res.success).toBe(true);
    expect((res as { detail: string | null }).detail).toBeNull();
    expect(mocks.deliverEmail).toHaveBeenCalledTimes(1);
    expect(mocks.deliverToWebhook).not.toHaveBeenCalled();
    const [config, event] = mocks.deliverEmail.mock.calls[0] as [
      { id: number; url: string },
      { type: string },
    ];
    expect(config.url).toBe("owner@example.com");
    expect(event.type).toBe("test");
  });

  it("surfaces SMTP failures as the test detail", async () => {
    mocks.getConfigByPage.mockResolvedValue({
      id: 9, pageId: 3, url: "owner@example.com", provider: "email",
      clicksThreshold: null, viewsThreshold: null,
    });
    mocks.deliverEmail.mockResolvedValue({
      ok: false,
      attempts: [
        { attempt: 1, ok: false, httpStatus: null, error: "relay down" },
      ],
    });
    const res = await sendTestNotificationAction(fd({ pageId: "3" }));
    expect(res.success).toBe(true);
    expect((res as { detail: string | null }).detail).toBe("relay down");
  });
});

describe("deleteNotificationConfigAction", () => {
  it("deletes the page's config (log cascades)", async () => {
    const res = await deleteNotificationConfigAction(fd({ pageId: "3" }));
    expect(res.success).toBe(true);
    expect(mocks.deleteForPage).toHaveBeenCalledWith(3);
  });

  it("rejects invalid page ids", async () => {
    const res = await deleteNotificationConfigAction(fd({ pageId: "nope" }));
    expect(res.success).toBe(false);
    expect(mocks.deleteForPage).not.toHaveBeenCalled();
  });
});
