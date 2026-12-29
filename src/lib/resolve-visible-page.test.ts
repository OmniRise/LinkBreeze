import { describe, it, expect } from "vitest";
import {
  resolveVisiblePage,
  MEMBER_CAPABILITIES,
  ADMIN_CAPABILITIES,
  type RoleCapabilities,
} from "@/lib/ownership";

/**
 * #124 member read-scoping — the resolver behind /links, /profile and
 * /settings (?page= handling). A member pointing ?page= at another user's
 * page must fall back to their OWN page (never see the other page's data).
 * /theme resolves through the same function via resolveThemePage.
 */

const PAGES = [
  { id: 1, slug: "admin", userId: 1, isDefault: true },
  { id: 2, slug: "carol", userId: 2, isDefault: false },
  { id: 3, slug: "dave", userId: 3, isDefault: false },
  { id: 4, slug: "legacy", userId: null, isDefault: false },
];

const VIEW_ALL: RoleCapabilities = {
  pagesLimit: null,
  visibility: "view_all",
  manageAccounts: false,
  manageInstance: false,
};

describe("resolveVisiblePage — member (visibility: own)", () => {
  it("does NOT resolve another user's page from ?page= — falls back to the member's own", () => {
    // Carol (userId 2) asks for Alice's page 1: she gets her own page back.
    expect(resolveVisiblePage(PAGES, MEMBER_CAPABILITIES, 2, "1")?.id).toBe(2);
    // …and for Dave's page 3.
    expect(resolveVisiblePage(PAGES, MEMBER_CAPABILITIES, 2, "3")?.id).toBe(2);
  });

  it("falls back to the member's own page without a ?page= param", () => {
    expect(resolveVisiblePage(PAGES, MEMBER_CAPABILITIES, 2)?.id).toBe(2);
    expect(resolveVisiblePage(PAGES, MEMBER_CAPABILITIES, 3)?.id).toBe(3);
  });

  it("falls back to the member's own page for garbage ?page= values", () => {
    expect(resolveVisiblePage(PAGES, MEMBER_CAPABILITIES, 2, "abc")?.id).toBe(2);
    expect(resolveVisiblePage(PAGES, MEMBER_CAPABILITIES, 2, "999")?.id).toBe(2);
  });

  it("returns undefined for a member who owns no pages (page → dashboard)", () => {
    const notOwner = PAGES.filter((p) => p.userId !== 2);
    expect(resolveVisiblePage(notOwner, MEMBER_CAPABILITIES, 2)).toBeUndefined();
  });

  it("never hands a member a legacy NULL-owner page, even by id", () => {
    expect(
      resolveVisiblePage(PAGES, MEMBER_CAPABILITIES, 3, "4")?.id,
    ).not.toBe(4);
  });
});

describe("resolveVisiblePage — view_all roles can read but are still scoped", () => {
  it("resolves another user's page (read visibility granted by the role)", () => {
    expect(resolveVisiblePage(PAGES, VIEW_ALL, 2, "3")?.id).toBe(3);
  });

  it("legacy NULL-owner pages behave per the existing filterVisiblePages rule (returned — unchanged semantics)", () => {
    // filterVisiblePages hands every page to view_all roles, legacy rows
    // included; this resolver only narrows by visibility, never widens it.
    expect(resolveVisiblePage(PAGES, VIEW_ALL, 2, "4")?.id).toBe(4);
  });
});

describe("resolveVisiblePage — admin", () => {
  it("resolves any requested page", () => {
    expect(resolveVisiblePage(PAGES, ADMIN_CAPABILITIES, 1, "3")?.id).toBe(3);
  });

  it("falls back to the default page without a param", () => {
    expect(resolveVisiblePage(PAGES, ADMIN_CAPABILITIES, 1)?.id).toBe(1);
  });
});
