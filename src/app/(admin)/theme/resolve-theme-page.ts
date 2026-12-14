import { filterVisiblePages, type RoleCapabilities } from "@/lib/ownership";

/** Resolve only within the actor's visible pages, including all fallbacks. */
export function resolveThemePage<T extends { id: number; userId: number | null; isDefault: boolean }>(
  pages: T[], caps: RoleCapabilities, userId: number, requested?: string,
): T | undefined {
  const visible = filterVisiblePages(pages, caps, userId);
  return visible.find((page) => page.id === Number(requested))
    ?? visible.find((page) => page.isDefault) ?? visible[0];
}
