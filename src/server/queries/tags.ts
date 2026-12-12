/**
 * Link tag queries (v1.7 wave 1). Tags live in the link_tags join table
 * (one row per link+tag, UNIQUE(link_id, tag)); canonical normalization is
 * src/lib/link-tags.ts. Reads are page-agnostic (tags are instance-wide).
 */
import { asc, eq, inArray } from "drizzle-orm";

import { db } from "@/db";
import { linkTags } from "@/db/schema";
import { normalizeTags } from "@/lib/link-tags";

/** linkId -> ordered tag list for the given links (missing keys = no tags). */
export async function getTagsForLinks(
  linkIds: number[],
): Promise<Map<number, string[]>> {
  const map = new Map<number, string[]>();
  if (linkIds.length === 0) return map;
  const rows = await db
    .select({ linkId: linkTags.linkId, tag: linkTags.tag })
    .from(linkTags)
    .where(inArray(linkTags.linkId, linkIds))
    .orderBy(asc(linkTags.id));
  for (const row of rows) {
    const list = map.get(row.linkId);
    if (list) list.push(row.tag);
    else map.set(row.linkId, [row.tag]);
  }
  return map;
}

/**
 * Replace a link's whole tag set. Full replace (delete + re-insert in one
 * transaction) keeps the unique(link_id, tag) invariant without upsert
 * bookkeeping; callers pass the canonical list from normalizeTags.
 * An empty array clears every tag on the link.
 */
export async function setLinkTags(linkId: number, tags: string[]): Promise<void> {
  const canonical = normalizeTags(tags);
  db.transaction((tx) => {
    tx.delete(linkTags).where(eq(linkTags.linkId, linkId)).run();
    for (const tag of canonical) {
      tx.insert(linkTags).values({ linkId, tag }).run();
    }
  });
}
