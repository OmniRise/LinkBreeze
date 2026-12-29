/**
 * /api/audit/export regression — the export is instance-admin-only, honors
 * the same filters as the page, comes in CSV and JSON, and audits ITSELF
 * (log.exported): "who dumped the audit log" must land in the log.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  gate: vi.fn(),
  list: vi.fn(async (): Promise<{ entries: Record<string, unknown>[]; hasMore: boolean }> => ({
    entries: [],
    hasMore: false,
  })),
  record: vi.fn(async () => undefined),
}));

vi.mock("@/server/access", () => ({
  requireInstanceAdminOrThrow: mocks.gate,
}));
vi.mock("@/server/audit", () => ({
  AUDIT_ACTIONS: [
    "settings.updated",
    "login.failed",
    "log.exported",
  ],
  AUDIT_EXPORT_LIMIT: 10_000,
  listAuditEntries: mocks.list,
  recordAudit: mocks.record,
}));

import { GET } from "@/app/api/audit/export/route";

const ENTRY = {
  id: 1,
  actorUserId: 7,
  actorUsername: "bob",
  action: "login.failed",
  target: null,
  detail: '{"ip":"10.0.0.9"}',
  ip: "10.0.0.9",
  createdAt: "2026-12-29 10:00:00",
};

function req(query: string): NextRequest {
  return new NextRequest(`http://localhost:3000/api/audit/export?${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.gate.mockResolvedValue(undefined);
  mocks.list.mockResolvedValue({ entries: [ENTRY], hasMore: false });
});

describe("GET /api/audit/export — gate, formats, self-audit", () => {
  it("401s without a session and never queries", async () => {
    mocks.gate.mockRejectedValue(new Error("Unauthorized"));
    const res = await GET(req("format=csv"));
    expect(res.status).toBe(401);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("403s a non-admin Member", async () => {
    mocks.gate.mockRejectedValue(new Error("Forbidden"));
    const res = await GET(req("format=csv"));
    expect(res.status).toBe(403);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("an admin gets CSV with header, rows and no-store", async () => {
    const res = await GET(req("format=csv"));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body.split("\n")[0]).toBe("when,actor,action,target,ip,detail");
    expect(body).toContain("bob");
    expect(body).toContain("login.failed");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toContain("linkbreeze-audit-");
  });

  it("an admin gets JSON when format=json", async () => {
    const res = await GET(req("format=json"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body)).toBe(true);
    expect(body[0].actorUsername).toBe("bob");
    expect(res.headers.get("content-disposition")).toContain(".json");
  });

  it("passes the page filters through to the query", async () => {
    await GET(req("format=csv&actor=7&action=login.failed&target=bob&ip=10.0&range=30"));
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 7,
        action: "login.failed",
        target: "bob",
        ip: "10.0",
        sinceDays: 30,
      }),
    );
  });

  it("ignores an unknown action value instead of passing it through", async () => {
    await GET(req("format=csv&action=not-a-real-action"));
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ action: undefined }));
  });

  it("caps the query at AUDIT_EXPORT_LIMIT rows", async () => {
    await GET(req("format=csv"));
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 10_000 }));
  });

  it("audits the export itself as log.exported", async () => {
    await GET(req("format=json&target=bob"));
    expect(mocks.record).toHaveBeenCalledWith(
      "log.exported",
      "1 entries",
      expect.objectContaining({ format: "json", filters: expect.objectContaining({ target: "bob" }) }),
    );
  });
});
