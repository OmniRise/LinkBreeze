import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  demoBlock: vi.fn((): { success: false; error: string } | null => null),
  getSession: vi.fn(async (): Promise<{ userId: number; username: string; exp: number; pv: number; role?: string } | null> => ({ userId: 1, username: "admin", exp: Date.now() + 60000, pv: 1, role: "admin" })),
  revalidatePath: vi.fn(),
  countSavedFilters: vi.fn(async (): Promise<number> => 0),
  createSavedFilter: vi.fn(async () => ({ id: 9, userId: 1, name: "x", query: "{}", createdAt: "now" })),
  deleteSavedFilter: vi.fn(async (): Promise<boolean> => true),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/demo-guard", () => ({ demoGuard: () => mocks.demoBlock() }));
vi.mock("@/server/queries/saved-filters", () => ({
  countSavedFilters: mocks.countSavedFilters,
  createSavedFilter: mocks.createSavedFilter,
  deleteSavedFilter: mocks.deleteSavedFilter,
}));

import { MAX_SAVED_FILTERS } from "@/lib/link-tags";
import {
  saveCurrentFilter,
  deleteSavedFilterAction,
} from "@/server/actions/saved-filters";

function makeFormData(data: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(data)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.demoBlock.mockReturnValue(null);
  mocks.getSession.mockResolvedValue({ userId: 1, username: "admin", exp: Date.now() + 60000, pv: 1, role: "admin" });
  mocks.countSavedFilters.mockResolvedValue(0);
  mocks.deleteSavedFilter.mockResolvedValue(true);
});

describe("saveCurrentFilter (private per admin account)", () => {
  it("saves the canonical tag list as JSON for the session user", async () => {
    const res = await saveCurrentFilter(makeFormData({
      name: "  Press pack  ",
      query: '{"tags":[" Press ","news"]}',
    }));
    expect(res.success).toBe(true);
    expect(mocks.createSavedFilter).toHaveBeenCalledWith(
      1,
      "Press pack",
      '{"tags":["press","news"]}',
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/links");
  });

  it("requires auth", async () => {
    mocks.getSession.mockResolvedValue(null);
    const res = await saveCurrentFilter(makeFormData({ name: "x", query: '{"tags":[]}' }));
    expect(res.success).toBe(false);
    expect(mocks.createSavedFilter).not.toHaveBeenCalled();
  });

  it("rejects an empty name and an oversized name", async () => {
    expect((await saveCurrentFilter(makeFormData({ name: "   ", query: '{"tags":[]}' }))).success).toBe(false);
    expect((await saveCurrentFilter(makeFormData({ name: "x".repeat(81), query: '{"tags":[]}' }))).success).toBe(false);
    expect(mocks.createSavedFilter).not.toHaveBeenCalled();
  });

  it("rejects malformed or wrong-shaped query payloads", async () => {
    expect((await saveCurrentFilter(makeFormData({ name: "x", query: "{bad" }))).success).toBe(false);
    expect((await saveCurrentFilter(makeFormData({ name: "x", query: '["tags"]' }))).success).toBe(false);
    expect((await saveCurrentFilter(makeFormData({ name: "x" }))).success).toBe(false);
    expect(mocks.createSavedFilter).not.toHaveBeenCalled();
  });

  it("enforces the per-account cap", async () => {
    mocks.countSavedFilters.mockResolvedValue(MAX_SAVED_FILTERS);
    const res = await saveCurrentFilter(makeFormData({ name: "x", query: '{"tags":["a"]}' }));
    expect(res.success).toBe(false);
    expect(mocks.createSavedFilter).not.toHaveBeenCalled();
  });

  it("blocks demo mode", async () => {
    mocks.demoBlock.mockReturnValue({ success: false, error: "demo" });
    const res = await saveCurrentFilter(makeFormData({ name: "x", query: '{"tags":[]}' }));
    expect(res.success).toBe(false);
    expect(mocks.createSavedFilter).not.toHaveBeenCalled();
  });
});

describe("deleteSavedFilterAction (ownership-checked)", () => {
  it("deletes by id for the session user and toasts", async () => {
    const res = await deleteSavedFilterAction(makeFormData({ id: "3" }));
    expect(res.success).toBe(true);
    expect(mocks.deleteSavedFilter).toHaveBeenCalledWith(3, 1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/links");
  });

  it("a foreign row id reports not-found without deleting", async () => {
    mocks.deleteSavedFilter.mockResolvedValue(false);
    const res = await deleteSavedFilterAction(makeFormData({ id: "3" }));
    expect(res.success).toBe(false);
  });

  it("rejects junk ids", async () => {
    expect((await deleteSavedFilterAction(makeFormData({}))).success).toBe(false);
    expect((await deleteSavedFilterAction(makeFormData({ id: "abc" }))).success).toBe(false);
    expect((await deleteSavedFilterAction(makeFormData({ id: "-2" }))).success).toBe(false);
    expect(mocks.deleteSavedFilter).not.toHaveBeenCalled();
  });

  it("requires auth", async () => {
    mocks.getSession.mockResolvedValue(null);
    const res = await deleteSavedFilterAction(makeFormData({ id: "3" }));
    expect(res.success).toBe(false);
    expect(mocks.deleteSavedFilter).not.toHaveBeenCalled();
  });
});
