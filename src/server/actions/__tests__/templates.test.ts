import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * applyTemplateAction unit tests — the gallery's create-page surface.
 *
 * The action DELEGATES page creation to createPageAction (all gates live
 * there and are tested in pages.test.ts); these tests pin the wrapper
 * contract: templateId absent/blank/oversized = blank page (no seeding),
 * valid id = seeded + revalidated, create failure propagates verbatim,
 * seed failure keeps the page (success + pageId) and never throws.
 */

const mocks = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  createPageAction: vi.fn(),
  seedPageTemplate: vi.fn(async () => ({ sections: 3, links: 8 })),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/server/actions/pages", () => ({
  createPageAction: mocks.createPageAction,
}));
vi.mock("@/server/page-templates", () => ({
  seedPageTemplate: mocks.seedPageTemplate,
}));

import { applyTemplateAction } from "@/server/actions/templates";

function fd(data: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(data)) f.set(k, v);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createPageAction.mockResolvedValue({ success: true, pageId: 5 });
});

describe("applyTemplateAction", () => {
  it("seeds the chosen template onto the created page", async () => {
    const res = await applyTemplateAction(
      fd({ slug: "creator-page", title: "", bio: "", templateId: "creator" }),
    );
    expect(res.success).toBe(true);
    if (res.success) expect(res.pageId).toBe(5);
    expect(mocks.seedPageTemplate).toHaveBeenCalledWith("creator", 5);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(3);
  });

  it("blank templateId behaves exactly like a blank createPageAction", async () => {
    const res = await applyTemplateAction(
      fd({ slug: "blank", templateId: "" }),
    );
    expect(res.success).toBe(true);
    expect(mocks.seedPageTemplate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("absent templateId field seeds nothing", async () => {
    const res = await applyTemplateAction(fd({ slug: "blank" }));
    expect(res.success).toBe(true);
    expect(mocks.seedPageTemplate).not.toHaveBeenCalled();
  });

  it("whitespace-only templateId is treated as blank", async () => {
    await applyTemplateAction(fd({ slug: "blank", templateId: "   " }));
    expect(mocks.seedPageTemplate).not.toHaveBeenCalled();
  });

  it("oversized templateId is treated as blank (zod max 40)", async () => {
    await applyTemplateAction(fd({ slug: "blank", templateId: "x".repeat(41) }));
    expect(mocks.seedPageTemplate).not.toHaveBeenCalled();
  });

  it("propagates createPageAction failure verbatim without seeding", async () => {
    const failure = {
      success: false,
      error: "A page with this slug already exists",
      errorCode: "CONFLICT",
    } as const;
    mocks.createPageAction.mockResolvedValue(failure);
    const res = await applyTemplateAction(
      fd({ slug: "exists", templateId: "creator" }),
    );
    expect(res).toEqual(failure);
    expect(mocks.seedPageTemplate).not.toHaveBeenCalled();
  });

  it("seed failure keeps the page (success + pageId), never fails the create", async () => {
    mocks.seedPageTemplate.mockRejectedValue(new Error("boom"));
    const res = await applyTemplateAction(
      fd({ slug: "partial", templateId: "creator" }),
    );
    expect(res.success).toBe(true);
    if (res.success) expect(res.pageId).toBe(5);
  });
});
