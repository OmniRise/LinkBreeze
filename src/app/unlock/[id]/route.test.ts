/**
 * /unlock/<ref> — the on-page gate submission: verifies the secret, sets
 * the signed cookie, routes dialog links back to the page (auto-open) and
 * redirect targets straight through /go.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

beforeAll(() => {
  process.env.SECRET_KEY = "test-secret-key-for-lock-tests";
});

const mocks = vi.hoisted(() => ({
  getLinkByRef: vi.fn(),
  getPageById: vi.fn(async () => ({ id: 1, slug: "test" })),
}));

vi.mock("@/server/queries", () => ({
  getLinkByRef: mocks.getLinkByRef,
  getPageById: mocks.getPageById,
}));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => ({ ok: true, remaining: 59, resetAt: Date.now() + 60000 })),
}));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));

import { POST } from "@/app/unlock/[id]/route";
import { NextRequest } from "next/server";
import { hashPassword } from "@/lib/password";

function link(hash: string | null, mode = "password", overrides: Record<string, unknown> = {}) {
  return {
    id: 9,
    pageId: 1,
    type: "url",
    url: "https://example.com",
    isActive: true,
    redirectSlug: null,
    lockMode: mode,
    lockSecretHash: hash,
    lockPrompt: null,
    ...overrides,
  };
}

function post(ref: string, secret: string | null, host = "localhost:3000") {
  const fd = new FormData();
  if (secret !== null) fd.set("secret", secret);
  return new NextRequest(`http://${host}/unlock/${ref}`, { method: "POST", body: fd });
}

async function params(ref: string) {
  return { params: Promise.resolve({ id: ref }) };
}

describe("POST /unlock/[ref]", () => {
  it("right secret + redirect target: cookie set, bounces through /go", async () => {
    mocks.getLinkByRef.mockReset();
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(link(hash));
    const res = await POST(post("9", "pw"), await params("9"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost:3000/go/9");
    const set = res.headers.get("set-cookie") ?? "";
    expect(set).toContain("lb_lock=");
    expect(set.toLowerCase()).toContain("httponly");
  });

  it("right secret + dialog target: back to the page with ?lock=<id>", async () => {
    mocks.getLinkByRef.mockReset();
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(link(hash, "password", { type: "vcard" }));
    const res = await POST(post("9", "pw"), await params("9"));
    expect(res.headers.get("location")).toBe("http://localhost:3000/test?lock=9");
  });

  it("unlock TTL is the ADMIN's lock_ttl_min — client remember is ignored", async () => {
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(link(hash, "password", { lockTtlMin: 1440 }));
    const fd = new FormData();
    fd.set("secret", "pw");
    fd.set("remember", "1"); // must be IGNORED
    const res = await POST(
      new NextRequest("http://localhost:3000/unlock/9", { method: "POST", body: fd }),
      await params("9"),
    );
    expect(res.headers.get("set-cookie")).toContain("Max-Age=86400");

    mocks.getLinkByRef.mockReset();
    mocks.getLinkByRef.mockResolvedValue(link(hash, "password", { lockTtlMin: 0 }));
    const none = await POST(post("9", "pw"), await params("9"));
    expect(none.headers.get("set-cookie")).toContain("Max-Age=60"); // handoff minimum

    mocks.getLinkByRef.mockReset();
    mocks.getLinkByRef.mockResolvedValue(link(hash));
    const plain = await POST(post("9", "pw"), await params("9"));
    const sc = plain.headers.get("set-cookie") ?? "";
    expect(sc).toContain("lb_lock=");
    expect(sc).toContain("Max-Age=1800"); // NULL = default 30 min
  });

  it("wrong secret: no cookie, back with &e=1", async () => {
    mocks.getLinkByRef.mockReset();
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(link(hash));
    const res = await POST(post("9", "nope"), await params("9"));
    expect(res.headers.get("location")).toBe("http://localhost:3000/test?lock=9&e=1");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("age gate unlocks with an empty submission — same TTL as the other gates", async () => {
    mocks.getLinkByRef.mockReset();
    mocks.getLinkByRef.mockResolvedValue(link(null, "age", { type: "text" }));
    const res = await POST(post("9", ""), await params("9"));
    expect((res.headers.get("set-cookie") ?? "")).toContain("lb_lock=");
    expect((res.headers.get("set-cookie") ?? "")).toContain("Max-Age=1800"); // NULL ttl = default
    expect(res.headers.get("location")).toContain("lock=9");
  });

  it("age gate with minAge: underage birthdate is rejected", async () => {
    mocks.getLinkByRef.mockReset();
    mocks.getLinkByRef.mockResolvedValue(link(null, "age", { type: "text", lockMinAge: 18 }));
    const fd = new FormData();
    fd.set("secret", new Date().toISOString().slice(0, 10)); // born today = age 0
    const res = await POST(
      new NextRequest("http://localhost:3000/unlock/9", { method: "POST", body: fd }),
      await params("9"),
    );
    expect(res.headers.get("location")).toContain("e=1");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("an unlocked link just goes back to the page, no cookie", async () => {
    mocks.getLinkByRef.mockReset();
    mocks.getLinkByRef.mockResolvedValue(link(null, "", { lockMode: null }));
    const res = await POST(post("9", "whatever"), await params("9"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost:3000/test");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("JSON mode (fetch from the gate): redirect targets answer newTab+/go, cookie still set", async () => {
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(link(hash));
    const req = new NextRequest("http://localhost:3000/unlock/9", {
      method: "POST",
      body: (() => { const f = new FormData(); f.set("secret", "pw"); return f; })(),
      headers: { accept: "application/json" },
    });
    const res = await POST(req, await params("9"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; newTab: boolean; url: string };
    expect(body).toEqual({ ok: true, newTab: true, url: "/go/9" });
    expect(res.headers.get("set-cookie")).toContain("lb_lock=");
  });

  it("JSON mode: dialog targets answer same-tab navigation to the page", async () => {
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(link(hash, "password", { type: "vcard" }));
    const req = new NextRequest("http://localhost:3000/unlock/9", {
      method: "POST",
      body: (() => { const f = new FormData(); f.set("secret", "pw"); return f; })(),
      headers: { accept: "application/json" },
    });
    const res = await POST(req, await params("9"));
    const body = (await res.json()) as { ok: boolean; newTab: boolean; url: string };
    expect(body).toEqual({ ok: true, newTab: false, url: "/test?lock=9" });
  });

  it("JSON mode: wrong secret answers 401 JSON with the back target", async () => {
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(link(hash));
    const req = new NextRequest("http://localhost:3000/unlock/9", {
      method: "POST",
      body: (() => { const f = new FormData(); f.set("secret", "nope"); return f; })(),
      headers: { accept: "application/json" },
    });
    const res = await POST(req, await params("9"));
    expect(res.status).toBe(401);
    expect(((await res.json()) as { back: string }).back).toBe("/test?lock=9&e=1");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("unknown ref 404s", async () => {
    mocks.getLinkByRef.mockReset();
    mocks.getLinkByRef.mockResolvedValue(null);
    const res = await POST(post("999", "x"), await params("999"));
    expect(res.status).toBe(404);
  });

  it("redirect targets prefer the vanity slug", async () => {
    mocks.getLinkByRef.mockReset();
    const hash = await hashPassword("pw");
    mocks.getLinkByRef.mockResolvedValue(link(hash, "password", { redirectSlug: "family" }));
    const res = await POST(post("family", "pw"), await params("family"));
    expect(res.headers.get("location")).toBe("http://localhost:3000/go/family");
  });
});
