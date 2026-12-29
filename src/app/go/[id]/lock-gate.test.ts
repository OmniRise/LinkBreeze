/**
 * Link-Lock gate at /go: locked links render the JS-free gate instead of
 * redirecting (no click recorded), the signed cookie unlocks the redirect,
 * and POST validates the secret (wrong → back with ?e=1, right → cookie).
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";

beforeAll(() => {
  process.env.SECRET_KEY = "test-secret-key-for-lock-tests";
});

const mocks = vi.hoisted(() => ({
  getLinkByRef: vi.fn(),
  getPageById: vi.fn(async () => ({ id: 1, slug: "test" })),
  findCtaButtonBySlug: vi.fn(async (): Promise<unknown> => null),
  findContainerItemBySlug: vi.fn(async (): Promise<unknown> => null),
  recordClick: vi.fn(async () => {}),
  getSession: vi.fn(async () => null),
}));

vi.mock("@/server/queries", () => ({
  getLinkByRef: mocks.getLinkByRef,
  getPageById: mocks.getPageById,
  findCtaButtonBySlug: mocks.findCtaButtonBySlug,
  findContainerItemBySlug: mocks.findContainerItemBySlug,
  recordClick: mocks.recordClick,
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => ({ ok: true, remaining: 59, resetAt: Date.now() + 60000 })),
}));
vi.mock("@/lib/bot-detect", () => ({ isBot: vi.fn(() => false) }));
vi.mock("@/server/backup-scheduler", () => ({ maybeRunScheduledBackup: vi.fn() }));
vi.mock("@/server/ab-auto-promote", () => ({ maybeAutoPromoteAbTests: vi.fn() }));
vi.mock("@/lib/visitor", () => ({
  getVisitorHash: vi.fn(() => "hash"),
  stripReferrer: vi.fn((r: string) => r),
}));

import { GET, POST } from "@/app/go/[id]/route";
import { createUnlockToken } from "@/lib/lock";
import { hashPassword } from "@/lib/password";
import { NextRequest } from "next/server";

function lockedLink(hash: string | null, mode = "password", overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    pageId: 1,
    type: "url",
    title: "Secret link",
    url: "https://example.com",
    isActive: true,
    redirectSlug: null,
    lockMode: mode,
    lockSecretHash: hash,
    lockPrompt: null,
    scheduleStart: null,
    scheduleEnd: null,
    ctaScheduleStart: null,
    ctaScheduleEnd: null,
    ...overrides,
  };
}

function getReq(ref: string, cookie?: string) {
  return new NextRequest(`http://localhost:3000/go/${ref}`, {
    headers: cookie ? { cookie } : {},
  });
}

function postReq(ref: string, secret: string | null) {
  const fd = new FormData();
  if (secret !== null) fd.set("secret", secret);
  return new NextRequest(`http://localhost:3000/go/${ref}`, { method: "POST", body: fd });
}

async function params(ref: string) {
  return { params: Promise.resolve({ id: ref }) };
}

describe("GET /go: link lock gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getLinkByRef.mockReset();
  });

  it("a locked link serves the gate, not the redirect (no click recorded)", async () => {
    mocks.getLinkByRef.mockResolvedValue(lockedLink(await hashPassword("pw")));
    const res = await GET(getReq("7"), await params("7"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('method="post"');
    expect(html).toContain('type="password"');
    expect(html).toContain("noindex");
    expect(html).not.toContain("example.com");
    expect(mocks.recordClick).not.toHaveBeenCalled();
  });

  it("a valid unlock cookie passes through: 302 + click recorded", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(lockedLink(hash));
    const token = createUnlockToken(7, hash);
    const res = await GET(getReq("7", `lb_lock=${token}`), await params("7"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://example.com/");
    expect(mocks.recordClick).toHaveBeenCalledTimes(1);
  });

  it("a foreign or stale unlock cookie does NOT pass", async () => {
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(lockedLink(hash));
    const foreign = createUnlockToken(8, hash);
    const staleSecret = createUnlockToken(7, await hashPassword("changed"));
    for (const token of [foreign, staleSecret, "x.y"]) {
      const res = await GET(getReq("7", `lb_lock=${token}`), await params("7"));
      expect(res.status).toBe(200);
      expect((await res.text())).toContain('method="post"');
    }
    expect(mocks.recordClick).not.toHaveBeenCalled();
  });

  it("an unlocked link is untouched (regression)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    mocks.getLinkByRef.mockResolvedValue(lockedLink(null, "", { lockMode: null }));
    const res = await GET(getReq("7"), await params("7"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://example.com/");
    expect(mocks.recordClick).toHaveBeenCalledTimes(1);
  });

  it("a locked CTA-button redirect (?b=) gates too", async () => {
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(
      lockedLink(hash, "password", {
        type: "text",
        ctaConfig: JSON.stringify([{ id: 1, label: "Open", url: "https://example.com/b", row: 0 }]),
        url: "https://example.com",
      }),
    );
    const res = await GET(getReq("7?b=1"), await params("7?b=1"));
    expect(res.status).toBe(200);
    expect((await res.text())).toContain("go/7?b=1");
    expect(mocks.recordClick).not.toHaveBeenCalled();
  });
});

describe("POST /go: gate submission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getLinkByRef.mockReset();
  });

  it("the right secret sets an httpOnly cookie and bounces to the GET", async () => {
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(lockedLink(hash));
    const res = await POST(postReq("7", "pw"), await params("7"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost:3000/go/7");
    const set = res.headers.get("set-cookie") ?? "";
    expect(set).toContain("lb_lock=");
    expect(set.toLowerCase()).toContain("httponly");
    expect(mocks.recordClick).not.toHaveBeenCalled();
  });

  it("the wrong secret bounces back with ?e=1 and sets NO cookie", async () => {
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(lockedLink(hash));
    const res = await POST(postReq("7", "nope"), await params("7"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("e=1");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(mocks.recordClick).not.toHaveBeenCalled();
  });

  it("an age gate unlocks with an empty submission", async () => {
    mocks.getLinkByRef.mockResolvedValue(lockedLink(null, "age"));
    const res = await POST(postReq("7", ""), await params("7"));
    expect(res.status).toBe(303);
    expect(res.headers.get("set-cookie") ?? "").toContain("lb_lock=");
  });

  it("the ?b=/ ?c= target survives the unlock round-trip", async () => {
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(lockedLink(hash));
    const res = await POST(postReq("7?b=1", "pw"), await params("7?b=1"));
    expect(res.headers.get("location")).toBe("http://localhost:3000/go/7?b=1");
  });

  it("an unlocked link's POST just falls through to the GET", async () => {
    mocks.getLinkByRef.mockResolvedValue(lockedLink(null, "", { lockMode: null }));
    const res = await POST(postReq("7", "whatever"), await params("7"));
    expect(res.status).toBe(303);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("an unknown ref 404s on POST too", async () => {
    mocks.getLinkByRef.mockResolvedValue(null);
    const res = await POST(postReq("999", "x"), await params("999"));
    expect(res.status).toBe(404);
  });
});
