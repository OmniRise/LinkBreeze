/**
 * Saved links-page filter queries (v1.7 wave 1). PRIVATE per admin account:
 * every read/write is scoped to the session user's id — rows are never
 * shared between accounts. `query` holds JSON ({ tags: string[] }); parsing
 * and canonical normalization live in src/lib/link-tags.ts.
 */
import { and, asc, eq } from "drizzle-orm";

import { db } from "@/db";
import { savedLinkFilters } from "@/db/schema";

export type SavedFilterRow = typeof savedLinkFilters.$inferSelect;

export async function getSavedFilters(userId: number): Promise<SavedFilterRow[]> {
  return db
    .select()
    .from(savedLinkFilters)
    .where(eq(savedLinkFilters.userId, userId))
    .orderBy(asc(savedLinkFilters.id));
}

export async function getSavedFilter(
  id: number,
  userId: number,
): Promise<SavedFilterRow | null> {
  const rows = await db
    .select()
    .from(savedLinkFilters)
    .where(and(eq(savedLinkFilters.id, id), eq(savedLinkFilters.userId, userId)));
  return rows[0] ?? null;
}

export async function countSavedFilters(userId: number): Promise<number> {
  const rows = await db
    .select({ id: savedLinkFilters.id })
    .from(savedLinkFilters)
    .where(eq(savedLinkFilters.userId, userId));
  return rows.length;
}

export async function createSavedFilter(
  userId: number,
  name: string,
  query: string,
): Promise<SavedFilterRow> {
  const created = await db
    .insert(savedLinkFilters)
    .values({ userId, name, query })
    .returning();
  return created[0];
}

/** Ownership-checked delete: only the owning account's row is removed. */
export async function deleteSavedFilter(id: number, userId: number): Promise<boolean> {
  const result = await db
    .delete(savedLinkFilters)
    .where(and(eq(savedLinkFilters.id, id), eq(savedLinkFilters.userId, userId)))
    .returning({ id: savedLinkFilters.id });
  return result.length > 0;
}
