/**
 * Link tag helpers (v1.7 wave 1) — PURE functions (no db, no "use server")
 * so both the server actions and unit tests can import them freely.
 *
 * Model: free-form tags typed inline in the link dialog; a tag is created on
 * first use, instance-wide across all pages. Storage is the link_tags join
 * table (one row per link+tag, UNIQUE(link_id, tag)) — see migration 0047.
 */

/** Per-link cap so a paste can never explode the join table. */
export const MAX_TAGS_PER_LINK = 20;

/** Per-tag length cap; longer input is truncated, not rejected. */
export const MAX_TAG_LENGTH = 40;

/** Per-account cap on saved link filters (one small JSON row each). */
export const MAX_SAVED_FILTERS = 50;

/**
 * Canonical form of a tag list: trimmed, lowercased, deduped (first
 * occurrence wins), empties dropped, per-tag and per-link caps applied.
 */
export function normalizeTags(input: Iterable<unknown>): string[] {
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== "string") continue;
    const tag = item.trim().toLowerCase().slice(0, MAX_TAG_LENGTH);
    if (!tag) continue;
    if (!out.includes(tag)) out.push(tag);
    if (out.length >= MAX_TAGS_PER_LINK) break;
  }
  return out;
}

export type TagsParseResult =
  | { ok: true; tags: string[] }
  | { ok: false; error: string };

/** Shape of the saved-filter query payload (v1.7). */
export interface SavedFilterQuery {
  tags: string[];
}

/**
 * Parse a saved filter's stored query payload. A malformed or wrong-shaped
 * value degrades to "no tags" — an old or damaged row must never crash the
 * toolbar.
 */
export function parseSavedFilterQuery(value: string | null | undefined): SavedFilterQuery {
  if (!value) return { tags: [] };
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      parsed &&
      typeof parsed === "object" &&
      Array.isArray((parsed as { tags?: unknown }).tags)
    ) {
      return { tags: normalizeTags((parsed as { tags: unknown[] }).tags) };
    }
  } catch {
    // fall through
  }
  return { tags: [] };
}

/**
 * Parse the link dialog's hidden `tags` form field (JSON array of strings).
 * The action treats the field as TRI-STATE: present = replace the link's
 * tag set (an empty array clears every tag), absent = unchanged. A present
 * but malformed payload is a validation error, never a silent clear.
 */
export function parseTagsFieldValue(value: FormDataEntryValue | null): TagsParseResult {
  if (typeof value !== "string") {
    return { ok: false, error: "Tags payload must be a string" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { ok: false, error: "Tags payload must be valid JSON" };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: "Tags payload must be a JSON array" };
  }
  return { ok: true, tags: normalizeTags(parsed) };
}
