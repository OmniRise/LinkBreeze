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
  createLinkQuery: vi.fn(async (data: Record<string, unknown>) => ({
    id: 42,
    goal: (data.goal as string | null) ?? null,
  })),
  updateLinkQuery: vi.fn(async (_id: number, data: Record<string, unknown>) => {
    void _id;
    void data;
  }),
  getPageById: vi.fn(async (id: number) => (id === 1 ? { id: 1, slug: "p", userId: null } : null)),
  getLink: vi.fn(async () => ({ id: 42, pageId: 1 })),
  canEditPage: vi.fn((): boolean => true),
  getCapabilitiesForUser: vi.fn(async () => ({ caps: { pagesVisibility: "manage_all" } })),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ get: () => undefined })) }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/demo-guard", () => ({ demoGuard: () => mocks.demoBlock() }));
vi.mock("@/lib/ownership", () => ({ canEditPage: mocks.canEditPage }));
vi.mock("@/server/queries", () => ({
  createLink: mocks.createLinkQuery,
  updateLink: mocks.updateLinkQuery,
  getPageById: mocks.getPageById,
  getLink: mocks.getLink,
  getCapabilitiesForUser: mocks.getCapabilitiesForUser,
  updateSetting: vi.fn(),
  isSlugTaken: vi.fn(async () => false),
  getDefaultPage: vi.fn(async () => ({ id: 1, slug: "p", userId: null })),
}));
// The create path fetches favicons for url links and writes tag rows —
// stub both so the test never touches the network or real @/db.
vi.mock("@/lib/favicon", () => ({
  fetchAndCacheFavicon: vi.fn(async () => null),
  extractDomain: vi.fn(() => "example.com"),
}));
vi.mock("@/server/queries/tags", () => ({ setLinkTags: vi.fn(async () => {}) }));

import { createLink, updateLink } from "@/server/actions/links";

function fd(data: Record<string, string | undefined>): FormData {
  const out = new FormData();
  for (const [k, v] of Object.entries(data)) if (v !== undefined) out.set(k, v);
  return out;
}

const BASE_CREATE = {
  title: "Goal link",
  url: "https://example.com",
  type: "url",
  pageId: "1",
  // The real dialog always carries the checkbox fields — absent FormData
  // fields read as null, which fails the union before .default applies.
  isHighlighted: "false",
  isActive: "true",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.demoBlock.mockReturnValue(null);
  mocks.canEditPage.mockReturnValue(true);
  mocks.getPageById.mockResolvedValue({ id: 1, slug: "p", userId: null });
  mocks.getSession.mockResolvedValue({ userId: 7, username: "admin", exp: Date.now() + 600000, pv: 1, role: "admin" });
});

describe("link goal writes (v2 arc)", () => {
  it("createLink persists the goal", async () => {
    const res = await createLink(fd({ ...BASE_CREATE, goal: "signup" }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    expect(mocks.createLinkQuery).toHaveBeenCalledWith(expect.objectContaining({ goal: "signup" }));
  });

  it("createLink defaults to null without a goal field", async () => {
    await createLink(fd(BASE_CREATE));
    expect(mocks.createLinkQuery).toHaveBeenCalledWith(expect.objectContaining({ goal: null }));
  });

  it("updateLink writes a present goal (tri-state)", async () => {
    const res = await updateLink(fd({ id: "42", title: "T", url: "https://example.com", type: "url", isHighlighted: "false", isActive: "true", goal: "newsletter" }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    expect(mocks.updateLinkQuery).toHaveBeenCalledWith(42, expect.objectContaining({ goal: "newsletter" }));
  });

  it("updateLink maps an empty goal to null (clearing)", async () => {
    await updateLink(fd({ id: "42", title: "T", url: "https://example.com", type: "url", isHighlighted: "false", isActive: "true", goal: "" }));
    expect(mocks.updateLinkQuery).toHaveBeenCalledWith(42, expect.objectContaining({ goal: null }));
  });

  it("updateLink leaves goal untouched when the field is absent", async () => {
    await updateLink(fd({ id: "42", title: "T", url: "https://example.com", type: "url", isHighlighted: "false", isActive: "true" }));
    const data = mocks.updateLinkQuery.mock.calls[0][1] as Record<string, unknown>;
    expect("goal" in data).toBe(false);
  });

  it("updateLink rejects an invalid goal value", async () => {
    const res = await updateLink(fd({ id: "42", title: "T", url: "https://example.com", type: "url", isHighlighted: "false", isActive: "true", goal: "brand-awareness" }));
    expect(res.success).toBe(false);
    expect(mocks.updateLinkQuery).not.toHaveBeenCalled();
  });
});
