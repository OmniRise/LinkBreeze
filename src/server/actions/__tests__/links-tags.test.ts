import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  demoBlock: vi.fn((): string | null => null),
  getSession: vi.fn(async (): Promise<{ userId: number; username: string; exp: number; pv: number; role?: string } | null> => ({ userId: 1, username: "admin", exp: Date.now() + 60000, pv: 1, role: "admin" })),
  revalidatePath: vi.fn(),
  createLink: vi.fn(async (): Promise<{ id: number }> => ({ id: 42 })),
  updateLink: vi.fn(async () => undefined),
  setLinkTags: vi.fn(async () => undefined),
  isSlugTaken: vi.fn(async () => false),
  getLink: vi.fn(async () => ({ id: 1, pageId: 1 })),
  getPageById: vi.fn(async () => ({ id: 1, slug: "home", userId: 1 })),
  getDefaultPage: vi.fn(async () => ({ id: 1, slug: "home", userId: 1 })),
  fetchAndCacheFavicon: vi.fn(async (): Promise<string | null> => null),
  extractDomain: vi.fn((url: string): string | null => {
    try { return new URL(url).hostname; } catch { return null; }
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/demo", () => ({ demoBlock: mocks.demoBlock }));
vi.mock("@/lib/demo-guard", () => ({ demoGuard: () => mocks.demoBlock() }));
vi.mock("@/lib/favicon", () => ({
  fetchAndCacheFavicon: mocks.fetchAndCacheFavicon,
  extractDomain: mocks.extractDomain,
}));
vi.mock("@/server/queries", () => ({
  createLink: mocks.createLink,
  updateLink: mocks.updateLink,
  isSlugTaken: mocks.isSlugTaken,
  getLink: mocks.getLink,
  getPageById: mocks.getPageById,
  getDefaultPage: mocks.getDefaultPage,
  getCapabilitiesForUser: vi.fn(async () => ({
    roleText: "admin",
    caps: { pagesLimit: null, visibility: "manage_all", manageAccounts: true, manageInstance: true },
  })),
  countPagesByOwner: vi.fn(async (): Promise<number> => 0),
}));
vi.mock("@/server/queries/tags", () => ({
  setLinkTags: mocks.setLinkTags,
  getTagsForLinks: vi.fn(async () => new Map()),
}));

import { createLink, updateLink } from "@/server/actions/links";

function makeFormData(data: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(data)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.demoBlock.mockReturnValue(null);
  mocks.getSession.mockResolvedValue({ userId: 1, username: "admin", exp: Date.now() + 60000, pv: 1, role: "admin" });
});

describe("link tags tri-state in createLink/updateLink (v1.7)", () => {
  it("createLink writes tags on the new row when the field is present", async () => {
    const res = await createLink(makeFormData({
      title: "New",
      url: "https://example.com",
      isHighlighted: "false",
      isActive: "true",
      tags: '[" Press ","news"]',
    }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    expect(mocks.setLinkTags).toHaveBeenCalledWith(42, ["press", "news"]);
  });

  it("createLink with an empty tags array writes an empty set (explicit none)", async () => {
    const res = await createLink(makeFormData({
      title: "New",
      url: "https://example.com",
      isHighlighted: "false",
      isActive: "true",
      tags: "[]",
    }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    expect(mocks.setLinkTags).toHaveBeenCalledWith(42, []);
  });

  it("createLink without the tags field never touches tags", async () => {
    const res = await createLink(makeFormData({
      title: "New",
      url: "https://example.com",
      isHighlighted: "false",
      isActive: "true",
    }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    expect(mocks.setLinkTags).not.toHaveBeenCalled();
  });

  it("createLink rejects a malformed tags payload", async () => {
    const res = await createLink(makeFormData({
      title: "New",
      url: "https://example.com",
      isHighlighted: "false",
      isActive: "true",
      tags: "{nope",
    }));
    expect(res.success).toBe(false);
    expect(mocks.setLinkTags).not.toHaveBeenCalled();
    expect(mocks.createLink).not.toHaveBeenCalled();
  });

  it("updateLink replaces the tag set when the field is present", async () => {
    const res = await updateLink(makeFormData({
      id: "7",
      title: "Edit",
      url: "https://example.com",
      isHighlighted: "false",
      isActive: "true",
      tags: '["campaign"]',
    }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    expect(mocks.updateLink).toHaveBeenCalled();
    expect(mocks.setLinkTags).toHaveBeenCalledWith(7, ["campaign"]);
  });

  it("updateLink without the tags field leaves tags untouched (tri-state)", async () => {
    const res = await updateLink(makeFormData({
      id: "7",
      title: "Edit",
      url: "https://example.com",
      isHighlighted: "false",
      isActive: "true",
    }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    expect(mocks.setLinkTags).not.toHaveBeenCalled();
  });

  it("updateLink with an empty array clears every tag", async () => {
    const res = await updateLink(makeFormData({
      id: "7",
      title: "Edit",
      url: "https://example.com",
      isHighlighted: "false",
      isActive: "true",
      tags: "[]",
    }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    expect(mocks.setLinkTags).toHaveBeenCalledWith(7, []);
  });

  it("updateLink rejects a non-array tags payload before any write", async () => {
    const res = await updateLink(makeFormData({
      id: "7",
      title: "Edit",
      url: "https://example.com",
      isHighlighted: "false",
      isActive: "true",
      tags: '"campaign"',
    }));
    expect(res.success).toBe(false);
    expect(mocks.updateLink).not.toHaveBeenCalled();
    expect(mocks.setLinkTags).not.toHaveBeenCalled();
  });

  it("requires auth before touching tags", async () => {
    mocks.getSession.mockResolvedValue(null);
    const res = await updateLink(makeFormData({
      id: "7",
      title: "Edit",
      url: "https://example.com",
      isHighlighted: "false",
      isActive: "true",
      tags: '["x"]',
    }));
    expect(res.success).toBe(false);
    expect(mocks.setLinkTags).not.toHaveBeenCalled();
  });
});
