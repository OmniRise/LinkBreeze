import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  demoBlock: vi.fn((): string | null => null),
  getSession: vi.fn(async (): Promise<{ userId: number; username: string; exp: number; pv: number; role?: string } | null> => ({ userId: 1, username: "admin", exp: Date.now() + 60000, pv: 1, role: "admin" })),
  revalidatePath: vi.fn(),
  createPage: vi.fn(async () => ({ id: 5 })),
  updatePage: vi.fn(async () => undefined),
  deletePage: vi.fn(async () => undefined),
  getDefaultPage: vi.fn(async () => ({ id: 1, slug: "home", userId: 1 })),
  getAllPages: vi.fn(async (): Promise<{ id: number; slug: string }[]> => []),
  getPageById: vi.fn(async () => ({ id: 1, slug: "home", userId: 1 })),
  getCapabilitiesForUser: vi.fn(async (userId: number): Promise<{ roleText: string; caps: { pagesLimit: number | null; visibility: string; manageAccounts: boolean; manageInstance: boolean } }> => ({
    roleText: userId === 1 ? "admin" : "owner",
    caps: userId === 1 ? { pagesLimit: null, visibility: "manage_all", manageAccounts: true, manageInstance: true } : { pagesLimit: 1, visibility: "own", manageAccounts: false, manageInstance: false },
  })),
  countPagesByOwner: vi.fn(async (): Promise<number> => 0),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/demo", () => ({ demoBlock: mocks.demoBlock }));
vi.mock("@/server/queries", () => ({
  createPage: mocks.createPage,
  updatePage: mocks.updatePage,
  deletePage: mocks.deletePage,
  getDefaultPage: mocks.getDefaultPage,
  getAllPages: mocks.getAllPages,
  getPageById: mocks.getPageById,
  getCapabilitiesForUser: mocks.getCapabilitiesForUser,
  countPagesByOwner: mocks.countPagesByOwner,
}));

import { createPageAction, updatePageAction, setPageThemeAction, deletePageAction } from "@/server/actions/pages";

function fd(data: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(data)) f.set(k, v);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.demoBlock.mockReturnValue(null);
  mocks.getSession.mockResolvedValue({ userId: 1, username: "admin", exp: Date.now() + 60000, pv: 1, role: "admin" });
  mocks.countPagesByOwner.mockResolvedValue(0);
  // Re-establish the default page owner — mockResolvedValue set by a test
  // (e.g. a member-owned page) persists past clearAllMocks.
  mocks.getPageById.mockResolvedValue({ id: 1, slug: "home", userId: 1 });
  // Same for the capabilities mock — the 2B pageLimit tests replace the
  // implementation wholesale and it would otherwise leak into later tests.
  mocks.getCapabilitiesForUser.mockImplementation(async (userId: number) => ({
    roleText: userId === 1 ? "admin" : "owner",
    caps: userId === 1
      ? { pagesLimit: null, visibility: "manage_all", manageAccounts: true, manageInstance: true }
      : { pagesLimit: 1, visibility: "own", manageAccounts: false, manageInstance: false },
  }));
});

describe("createPageAction", () => {
  it("creates a valid page", async () => {
    const res = await createPageAction(fd({ slug: "my-page", title: "My Page", bio: "" }));
    expect(res.success).toBe(true);
    if (res.success) expect(res.pageId).toBe(5);
  });

  it("rejects when unauthenticated", async () => {
    mocks.getSession.mockResolvedValue(null);
    const res = await createPageAction(fd({ slug: "test" }));
    expect(res.success).toBe(false);
  });

  it("rejects invalid slug (spaces)", async () => {
    const res = await createPageAction(fd({ slug: "has spaces" }));
    expect(res.success).toBe(false);
  });

  it("rejects invalid slug (special chars)", async () => {
    const res = await createPageAction(fd({ slug: "test@#$" }));
    expect(res.success).toBe(false);
  });

  it("allows a leading @ in the slug", async () => {
    const res = await createPageAction(fd({ slug: "@church", title: "Church", bio: "" }));
    expect(res.success).toBe(true);
  });

  it("rejects @ anywhere but the start", async () => {
    expect((await createPageAction(fd({ slug: "na@me" }))).success).toBe(false);
    expect((await createPageAction(fd({ slug: "name@" }))).success).toBe(false);
    expect((await createPageAction(fd({ slug: "@-nope" }))).success).toBe(false);
    expect((await createPageAction(fd({ slug: "@" }))).success).toBe(false);
  });

  it("rejects duplicate slug", async () => {
    mocks.getAllPages.mockResolvedValue([{ id: 1, slug: "exists" }]);
    const res = await createPageAction(fd({ slug: "exists" }));
    expect(res.success).toBe(false);
  });

  it("2B: blocks page creation when the member's role pagesLimit is reached", async () => {
    mocks.getSession.mockResolvedValue({ userId: 7, username: "bob", exp: Date.now() + 60000, pv: 1, role: "owner" });
    mocks.getCapabilitiesForUser.mockResolvedValue({
      roleText: "owner",
      caps: { pagesLimit: 1, visibility: "own", manageAccounts: false, manageInstance: false },
    });
    mocks.countPagesByOwner.mockResolvedValue(1);
    const res = await createPageAction(fd({ slug: "second-page", title: "Second" }));
    expect(res.success).toBe(false);
    if (!res.success) expect(res.errorCode).toBe("forbidden");
    expect(mocks.createPage).not.toHaveBeenCalled();
  });

  it("2B: a pagesLimit that still has room allows creation", async () => {
    mocks.getSession.mockResolvedValue({ userId: 7, username: "bob", exp: Date.now() + 60000, pv: 1, role: "owner" });
    mocks.getCapabilitiesForUser.mockResolvedValue({
      roleText: "owner",
      caps: { pagesLimit: 3, visibility: "own", manageAccounts: false, manageInstance: false },
    });
    mocks.countPagesByOwner.mockResolvedValue(1);
    const res = await createPageAction(fd({ slug: "second-page", title: "Second" }));
    expect(res.success).toBe(true);
    expect(mocks.createPage).toHaveBeenCalled();
  });

  it("2B: admins (unlimited pagesLimit) skip the count entirely", async () => {
    mocks.countPagesByOwner.mockResolvedValue(99);
    const res = await createPageAction(fd({ slug: "admin-page", title: "Admin" }));
    expect(res.success).toBe(true);
    expect(mocks.countPagesByOwner).not.toHaveBeenCalled();
  });
});

describe("updatePageAction", () => {
  it("updates a page", async () => {
    const res = await updatePageAction(fd({ pageId: "1", title: "Updated" }));
    expect(res.success).toBe(true);
  });

  // #124 hardening: analyticsScript/customCss are instance-admin-only (raw
  // code on the public page = member→admin XSS via the preview iframe).
  it("refuses analyticsScript from a non-instance-admin", async () => {
    mocks.getSession.mockResolvedValue({ userId: 2, username: "member", exp: Date.now() + 60000, pv: 1 });
    mocks.getPageById.mockResolvedValue({ id: 1, slug: "home", userId: 2 });
    const res = await updatePageAction(fd({ pageId: "1", analyticsScript: "<script>x()</script>" }));
    expect(res.success).toBe(false);
    expect(mocks.updatePage).not.toHaveBeenCalled();
  });

  it("refuses customCss from a non-instance-admin", async () => {
    mocks.getSession.mockResolvedValue({ userId: 2, username: "member", exp: Date.now() + 60000, pv: 1 });
    mocks.getPageById.mockResolvedValue({ id: 1, slug: "home", userId: 2 });
    const res = await updatePageAction(fd({ pageId: "1", customCss: ".x{}" }));
    expect(res.success).toBe(false);
    expect(mocks.updatePage).not.toHaveBeenCalled();
  });

  it("still lets a member save their own page without the code fields", async () => {
    mocks.getSession.mockResolvedValue({ userId: 2, username: "member", exp: Date.now() + 60000, pv: 1 });
    mocks.getPageById.mockResolvedValue({ id: 1, slug: "home", userId: 2 });
    const res = await updatePageAction(fd({ pageId: "1", title: "Member title" }));
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(1, expect.objectContaining({ title: "Member title" }));
  });

  it("lets an instance admin write analyticsScript", async () => {
    const res = await updatePageAction(fd({ pageId: "1", analyticsScript: "<script>a()</script>" }));
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(1, expect.objectContaining({ analyticsScript: "<script>a()</script>" }));
  });

  // ── Structured analytics (v1.7): per-page provider + config ──────────────

  it("stores the NORMALIZED provider config JSON", async () => {
    const res = await updatePageAction(fd({
      pageId: "1",
      analyticsProvider: "ga4",
      analyticsProviderConfig: JSON.stringify({ measurementId: "g-abcd1234", junk: "strip-me" }),
    }));
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(1, expect.objectContaining({
      analyticsProvider: "ga4",
      analyticsProviderConfig: '{"measurementId":"G-ABCD1234"}',
    }));
  });

  it("rejects an invalid provider config with the registry message", async () => {
    const res = await updatePageAction(fd({
      pageId: "1",
      analyticsProvider: "ga4",
      analyticsProviderConfig: JSON.stringify({ measurementId: "not-a-id" }),
    }));
    expect(res.success).toBe(false);
    expect(mocks.updatePage).not.toHaveBeenCalled();
  });

  it("rejects broken config JSON", async () => {
    const res = await updatePageAction(fd({ pageId: "1", analyticsProvider: "plausible", analyticsProviderConfig: "{oops" }));
    expect(res.success).toBe(false);
    expect(mocks.updatePage).not.toHaveBeenCalled();
  });

  it("rejects unknown provider ids", async () => {
    const res = await updatePageAction(fd({ pageId: "1", analyticsProvider: "hostile-cdn", analyticsProviderConfig: "{}" }));
    expect(res.success).toBe(false);
    expect(mocks.updatePage).not.toHaveBeenCalled();
  });

  it("clears the stored config when the provider is switched to off", async () => {
    const res = await updatePageAction(fd({ pageId: "1", analyticsProvider: "off", analyticsProviderConfig: '{"measurementId":"G-OLD1234"}' }));
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(1, expect.objectContaining({
      analyticsProvider: "off",
      analyticsProviderConfig: null,
    }));
  });

  it("maps an empty config string to NULL (cleared)", async () => {
    const res = await updatePageAction(fd({ pageId: "1", analyticsProvider: "", analyticsProviderConfig: "" }));
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(1, expect.objectContaining({
      analyticsProvider: "",
      analyticsProviderConfig: null,
    }));
  });

  it("refuses analyticsProvider fields from a non-instance-admin", async () => {
    mocks.getSession.mockResolvedValue({ userId: 2, username: "member", exp: Date.now() + 60000, pv: 1 });
    mocks.getPageById.mockResolvedValue({ id: 1, slug: "home", userId: 2 });
    const res = await updatePageAction(fd({ pageId: "1", analyticsProvider: "ga4", analyticsProviderConfig: '{"measurementId":"G-ABCD1234"}' }));
    expect(res.success).toBe(false);
    expect(mocks.updatePage).not.toHaveBeenCalled();
  });

  it("leaves analytics fields untouched when the form omits them", async () => {
    const res = await updatePageAction(fd({ pageId: "1", footerText: "Footer only" }));
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(1, { footerText: "Footer only" });
  });

  it("passes isDefault=true through to the query layer", async () => {
    const res = await updatePageAction(fd({ pageId: "3", isDefault: "true" }));
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(3, expect.objectContaining({ isDefault: true }));
  });

  it("preserves omitted fields like socialLinks during settings update", async () => {
    const res = await updatePageAction(fd({ pageId: "1", footerText: "New footer" }));

    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(1, { footerText: "New footer" });
  });

  it("updates socialLinks when explicitly provided by profile form", async () => {
    const links = JSON.stringify([{ platform: "github", url: "https://github.com/me" }]);
    const res = await updatePageAction(fd({ pageId: "1", socialLinks: links }));

    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(1, { socialLinks: links });
  });

  it("rejects when unauthenticated", async () => {
    mocks.getSession.mockResolvedValue(null);
    const res = await updatePageAction(fd({ pageId: "1" }));
    expect(res.success).toBe(false);
  });

  // ── OG image tri-state (present = write even when empty; absent = keep) ──
  it("og mode + url: writes both when present", async () => {
    const res = await updatePageAction(
      fd({ pageId: "1", ogImageMode: "custom", ogImageUrl: "/api/uploads/og.png" }),
    );
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ ogImageMode: "custom", ogImageUrl: "/api/uploads/og.png" }),
    );
  });

  it("og url cleared: present-but-empty persists NULL (delete path)", async () => {
    const res = await updatePageAction(
      fd({ pageId: "1", ogImageMode: "auto", ogImageUrl: "" }),
    );
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ ogImageMode: "auto", ogImageUrl: null }),
    );
  });

  it("og fields absent: left unchanged", async () => {
    const res = await updatePageAction(fd({ pageId: "1", footerText: "x" }));
    expect(res.success).toBe(true);
    const call = (mocks.updatePage.mock as { lastCall?: unknown[] }).lastCall?.[1] as
      | Record<string, unknown>
      | undefined;
    expect(call).toBeDefined();
    expect(call).not.toHaveProperty("ogImageMode");
    expect(call).not.toHaveProperty("ogImageUrl");
  });

  it("og mode: any non-custom value normalizes to auto", async () => {
    const res = await updatePageAction(fd({ pageId: "1", ogImageMode: "bogus" }));
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ ogImageMode: "auto" }),
    );
  });

  it("og adjustments: numeric tri-state with clamping, empty = reset", async () => {
    const res = await updatePageAction(
      fd({
        pageId: "1",
        ogImagePosX: "0.25",
        ogImagePosY: "",
        ogImageZoom: "9",
        ogImageFit: "contain",
      }),
    );
    expect(res.success).toBe(true);
    expect(mocks.updatePage).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        ogImagePosX: 0.25,
        ogImagePosY: null, // empty = explicit reset
        ogImageZoom: 3, // clamped to 1-3
        ogImageFit: "contain",
      }),
    );
  });

  it("og url rejects non-media schemes (safeMediaUrl allowlist)", async () => {
    const res = await updatePageAction(
      fd({ pageId: "1", ogImageMode: "custom", ogImageUrl: "javascript:alert(1)" }),
    );
    expect(res.success).toBe(false);
  });
});

describe("setPageThemeAction", () => {
  it("sets theme for a page", async () => {
    const res = await setPageThemeAction(1, 3);
    expect(res.success).toBe(true);
  });

  it("rejects when unauthenticated", async () => {
    mocks.getSession.mockResolvedValue(null);
    const res = await setPageThemeAction(1, 3);
    expect(res.success).toBe(false);
  });
});

describe("deletePageAction", () => {
  it("deletes a non-default page (keep mode)", async () => {
    const res = await deletePageAction(fd({ pageId: "7", mode: "keep" }));
    expect(res.success).toBe(true);
    expect(mocks.deletePage).toHaveBeenCalledWith(7, false);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/links");
  });

  it("deletes a non-default page (wipe mode)", async () => {
    const res = await deletePageAction(fd({ pageId: "7", mode: "wipe" }));
    expect(res.success).toBe(true);
    expect(mocks.deletePage).toHaveBeenCalledWith(7, true);
  });

  it("rejects when unauthenticated", async () => {
    mocks.getSession.mockResolvedValue(null);
    const res = await deletePageAction(fd({ pageId: "7", mode: "keep" }));
    expect(res.success).toBe(false);
    expect(mocks.deletePage).not.toHaveBeenCalled();
  });

  it("refuses to delete the default page", async () => {
    // Default page id is 1 per the getDefaultPage mock.
    const res = await deletePageAction(fd({ pageId: "1", mode: "keep" }));
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toBe("The default page cannot be deleted");
    expect(mocks.deletePage).not.toHaveBeenCalled();
  });

  it("rejects a non-numeric page id", async () => {
    const res = await deletePageAction(fd({ pageId: "abc", mode: "keep" }));
    expect(res.success).toBe(false);
    expect(mocks.deletePage).not.toHaveBeenCalled();
  });

  it("rejects an invalid delete mode", async () => {
    const res = await deletePageAction(fd({ pageId: "7", mode: "teleport" }));
    expect(res.success).toBe(false);
    expect(mocks.deletePage).not.toHaveBeenCalled();
  });

  it("returns an error when the query layer throws", async () => {
    mocks.deletePage.mockRejectedValueOnce(new Error("boom"));
    const res = await deletePageAction(fd({ pageId: "7", mode: "keep" }));
    expect(res.success).toBe(false);
  });
});
