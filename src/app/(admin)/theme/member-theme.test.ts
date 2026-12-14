import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { ADMIN_CAPABILITIES, MEMBER_CAPABILITIES } from "@/lib/ownership";
import { resolveThemePage } from "./resolve-theme-page";

const source = (path: string) => readFileSync(path, "utf8");
const pages = [
  { id: 1, userId: 2, isDefault: true },
  { id: 2, userId: 1, isDefault: false },
  { id: 3, userId: null, isDefault: false },
];

describe("member theme selection", () => {
  it("resolves requested and fallback pages within visibility", () => {
    expect(resolveThemePage(pages, MEMBER_CAPABILITIES, 1, "2")?.id).toBe(2);
    expect(resolveThemePage(pages, MEMBER_CAPABILITIES, 1, "1")?.id).toBe(2);
    expect(resolveThemePage(pages, MEMBER_CAPABILITIES, 1, "3")?.id).toBe(2);
    expect(resolveThemePage(pages, MEMBER_CAPABILITIES, 9)).toBeUndefined();
    expect(resolveThemePage(pages, ADMIN_CAPABILITIES, 1, "3")?.id).toBe(3);
    expect(resolveThemePage(pages, ADMIN_CAPABILITIES, 1)?.id).toBe(1);
  });
  it("exposes theme navigation on both desktop and mobile", () => {
    expect(source("src/components/admin/AdminNav.tsx")).toContain('{renderItem({ href: "/theme", label: "theme", icon: Palette })}');
    expect(source("src/components/admin/MobileTabBar.tsx")).toContain('{ href: "/theme", label: "theme", icon: Palette }');
  });
  it("guards the no-page fallback and instance-wide controls", () => {
    const page = source("src/app/(admin)/theme/page.tsx");
    const manager = source("src/app/(admin)/theme/theme-manager.tsx");
    expect(page).toContain('if (!activePage && !caps.manageInstance) redirect("/dashboard")');
    expect(manager).toContain('{canManageInstance && <ThemeActions');
    expect(manager).toContain('onDeleteClick={canManageInstance ? setDeleteTarget : undefined}');
    expect(manager).toContain('{active && canManageInstance ? (');
    expect(manager).toContain('pageId ? await setPageThemeAction(pageId, id) : await activateTheme(id)');
  });
});
