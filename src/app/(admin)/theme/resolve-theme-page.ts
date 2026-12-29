import { resolveVisiblePage, type RoleCapabilities } from "@/lib/ownership";

/** Resolve only within the actor's visible pages, including all fallbacks. */
export function resolveThemePage<T extends { id: number; userId: number | null; isDefault: boolean }>(
  pages: T[], caps: RoleCapabilities, userId: number, requested?: string,
): T | undefined {
  // Delegates to the shared admin-surface resolver (ownership.ts) — same
  // rule for /theme, /links, /profile and /settings so they can't drift.
  return resolveVisiblePage(pages, caps, userId, requested);
}
