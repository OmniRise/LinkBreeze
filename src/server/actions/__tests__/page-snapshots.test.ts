import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  demoBlock: vi.fn((): { success: false; error: string } | null => null),
  getSession: vi.fn(async (): Promise<{ userId: number; username: string; exp: number; pv: number; role?: string } | null> => ({
    userId: 7,
    username: "admin",
    exp: Date.now() + 600000,
    pv: 1,
    role: "admin",
  })),
  revalidatePath: vi.fn(),
  getPageById: vi.fn(async (id: number) =>
    id === 1 ? { id: 1, slug: "test-page", userId: null } : null,
  ),
  canEditPage: vi.fn((): boolean => true),
  getCapabilitiesForUser: vi.fn(async () => ({ caps: { pagesVisibility: "manage_all" } })),
  createPageSnapshot: vi.fn(async (_pageId: number, opts?: { reason?: string }) => 100 + (opts?.reason === "pre_restore" ? 1 : 0)),
  restorePageSnapshot: vi.fn(async (): Promise<{ ok: true } | { ok: false; reason: string }> => ({ ok: true })),
  deletePageSnapshot: vi.fn(async (): Promise<boolean> => true),
  rebuildCtaSlugMap: vi.fn(async () => {}),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/demo-guard", () => ({ demoGuard: () => mocks.demoBlock() }));
vi.mock("@/lib/ownership", () => ({ canEditPage: mocks.canEditPage }));
vi.mock("@/server/queries", () => ({
  getPageById: mocks.getPageById,
  getCapabilitiesForUser: mocks.getCapabilitiesForUser,
}));
vi.mock("@/server/cta-slug-map", () => ({ rebuildCtaSlugMap: mocks.rebuildCtaSlugMap }));
vi.mock("@/server/queries/page-snapshots", () => ({
  createPageSnapshot: mocks.createPageSnapshot,
  restorePageSnapshot: mocks.restorePageSnapshot,
  deletePageSnapshot: mocks.deletePageSnapshot,
}));

import {
  savePageSnapshot,
  restorePageSnapshotAction,
  deletePageSnapshotAction,
} from "@/server/actions/page-snapshots";

function makeFormData(data: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(data)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.demoBlock.mockReturnValue(null);
  // clearAllMocks clears CALLS only — implementations queued by earlier
  // tests (mockResolvedValue(null) for the session, notably) persist.
  // Re-establish the working baseline explicitly.
  mocks.getSession.mockResolvedValue({ userId: 7, username: "admin", exp: Date.now() + 600000, pv: 1, role: "admin" });
  mocks.canEditPage.mockReturnValue(true);
  mocks.getPageById.mockResolvedValue({ id: 1, slug: "test-page", userId: null });
  mocks.restorePageSnapshot.mockResolvedValue({ ok: true });
  mocks.deletePageSnapshot.mockResolvedValue(true);
  mocks.createPageSnapshot.mockImplementation(
    async (_pageId: number, opts?: { reason?: string }) => 100 + (opts?.reason === "pre_restore" ? 1 : 0),
  );
});

describe("savePageSnapshot", () => {
  it("blocks in demo mode first", async () => {
    mocks.demoBlock.mockReturnValue({ success: false, error: "demo" } as never);
    expect((await savePageSnapshot(makeFormData({ pageId: "1" }))).success).toBe(false);
    expect(mocks.createPageSnapshot).not.toHaveBeenCalled();
  });

  it("requires a session and a page the actor can edit", async () => {
    mocks.getSession.mockResolvedValue(null);
    const unauth = await savePageSnapshot(makeFormData({ pageId: "1" }));
    expect(unauth.success).toBe(false);

    // Restore the session baseline; the page itself is missing.
    mocks.getSession.mockResolvedValue({ userId: 7, username: "admin", exp: Date.now() + 600000, pv: 1, role: "admin" });
    mocks.getPageById.mockResolvedValue(null);
    const noPage = await savePageSnapshot(makeFormData({ pageId: "404" }));
    expect(noPage.success).toBe(false);

    // Page exists but the actor may not edit it.
    mocks.getPageById.mockResolvedValue({ id: 1, slug: "test-page", userId: null });
    mocks.canEditPage.mockReturnValue(false);
    const forbidden = await savePageSnapshot(makeFormData({ pageId: "1" }));
    expect(forbidden.success).toBe(false);
    expect(mocks.createPageSnapshot).not.toHaveBeenCalled();
  });

  it("saves with the trimmed label and revalidates /links", async () => {
    const res = await savePageSnapshot(makeFormData({ pageId: "1", label: "  Launch day  " }));
    expect(res).toEqual({ success: true, id: 100 });
    expect(mocks.createPageSnapshot).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ reason: "manual", label: "Launch day", createdBy: 7 }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/links");
  });

  it("rejects an over-long label", async () => {
    const res = await savePageSnapshot(makeFormData({ pageId: "1", label: "x".repeat(121) }));
    expect(res.success).toBe(false);
    expect(mocks.createPageSnapshot).not.toHaveBeenCalled();
  });
});

describe("restorePageSnapshotAction", () => {
  it("snapshots the CURRENT state first, restores, rebuilds the slug map", async () => {
    const order: string[] = [];
    mocks.createPageSnapshot.mockImplementation(async (_p: number, opts?: { reason?: string }) => {
      order.push(`capture:${opts?.reason}`);
      return 101;
    });
    mocks.restorePageSnapshot.mockImplementation(async () => {
      order.push("restore");
      return { ok: true };
    });
    mocks.rebuildCtaSlugMap.mockImplementation(async () => {
      order.push("slugmap");
    });

    const res = await restorePageSnapshotAction(makeFormData({ pageId: "1", id: "55" }));
    expect(res.success).toBe(true);
    expect(order).toEqual(["capture:pre_restore", "restore", "slugmap"]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/links");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("still restores when the pre-restore capture fails (failure-tolerant undo point)", async () => {
    mocks.createPageSnapshot.mockRejectedValue(new Error("disk"));
    const res = await restorePageSnapshotAction(makeFormData({ pageId: "1", id: "55" }));
    expect(res.success).toBe(true);
    expect(mocks.restorePageSnapshot).toHaveBeenCalledWith(55, 1);
    expect(mocks.rebuildCtaSlugMap).toHaveBeenCalled();
  });

  it("maps missing and corrupt payloads to validation errors", async () => {
    mocks.restorePageSnapshot.mockResolvedValue({ ok: false, reason: "missing" });
    expect((await restorePageSnapshotAction(makeFormData({ pageId: "1", id: "55" }))).success).toBe(false);

    mocks.restorePageSnapshot.mockResolvedValue({ ok: false, reason: "corrupt" });
    const corrupt = await restorePageSnapshotAction(makeFormData({ pageId: "1", id: "55" }));
    expect(corrupt.success).toBe(false);
    // No slug rebuild when nothing was restored.
    expect(mocks.rebuildCtaSlugMap).not.toHaveBeenCalled();
  });

  it("validates the snapshot id", async () => {
    expect((await restorePageSnapshotAction(makeFormData({ pageId: "1" }))).success).toBe(false);
    expect((await restorePageSnapshotAction(makeFormData({ pageId: "1", id: "0" }))).success).toBe(false);
  });
});

describe("deletePageSnapshotAction", () => {
  it("deletes and revalidates", async () => {
    const res = await deletePageSnapshotAction(makeFormData({ pageId: "1", id: "55" }));
    expect(res.success).toBe(true);
    expect(mocks.deletePageSnapshot).toHaveBeenCalledWith(55, 1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/links");
  });

  it("reports a missing snapshot", async () => {
    mocks.deletePageSnapshot.mockResolvedValue(false);
    expect((await deletePageSnapshotAction(makeFormData({ pageId: "1", id: "55" }))).success).toBe(false);
  });
});
