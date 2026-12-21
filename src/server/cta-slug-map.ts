import "server-only";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { ctaSlugMap, blocks } from "@/db/schema";
import { parseCtaConfig } from "@/lib/cta-config";
import { normalizeSlug } from "@/lib/link-slug";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Sync cta_slug_map rows for one link inside an existing transaction. Called
 * from queries.updateLink (which wraps the link update + sync atomically) and
 * from queries.createLink's insert transaction. Pure with respect to the
 * transaction: reads the link's current map rows, deletes them, inserts the
 * new (slug, button_id) set.
 *
 * The UNIQUE primary key on slug is the race backstop: if two concurrent
 * saves claim the same slug, the loser's insert throws and the WHOLE
 * surrounding transaction rolls back (the link row keeps its old state).
 */
export async function syncCtaSlugMapTx(
  tx: Tx,
  linkId: number,
  storedConfig: string | null,
): Promise<void> {
  const previous = await tx
    .select({ slug: ctaSlugMap.slug, buttonId: ctaSlugMap.buttonId })
    .from(ctaSlugMap)
    .where(eq(ctaSlugMap.linkId, linkId));

  const buttons = storedConfig ? parseCtaConfig(storedConfig) : [];
  const rows = buttons
    .filter((b) => b.slug)
    .map((b) => ({ slug: normalizeSlug(b.slug!), linkId, buttonId: b.id }));

  // Skip when the (slug, button_id) pairs are identical — the usual
  // re-save-without-edit path. Pairs matter, not just slugs: a
  // deleted-and-recreated button keeps its slug but gets a new stable id.
  const prevPairs = previous
    .map((r) => `${r.slug}:${r.buttonId}`)
    .sort()
    .join("|");
  const nextPairs = rows
    .map((r) => `${r.slug}:${r.buttonId}`)
    .sort()
    .join("|");
  if (prevPairs === nextPairs) return;

  if (previous.length) {
    await tx
      .delete(ctaSlugMap)
      .where(inArray(ctaSlugMap.slug, previous.map((r) => r.slug)));
  }
  if (rows.length) await tx.insert(ctaSlugMap).values(rows);
}

/**
 * Standalone sync for callers without an open transaction. The error return
 * mirrors the ctaSlugError wording so the UI message stays identical.
 */
export async function syncCtaSlugMap(
  linkId: number,
  storedConfig: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await db.transaction(async (tx) => {
      await syncCtaSlugMapTx(tx, linkId, storedConfig);
    });
  } catch {
    return { ok: false, error: 'A "/go/" slug from this list is already in use' };
  }
  return { ok: true };
}

/**
 * Full rebuild used by backup restore (rows arrive in bulk): clear the map
 * and re-derive it from the links table. Invalid/unparseable configs are
 * skipped, same as the migration backfill. First slug wins on a collision —
 * restores are trusted backups, and the pre-0049 data cannot collide
 * (write-time checks existed since #152).
 */
export async function rebuildCtaSlugMap(): Promise<void> {
  // Reads link-family BLOCKS since 0061 — cta_config lives in content_json.
  const rows = await db
    .select({ id: blocks.id, contentJson: blocks.contentJson })
    .from(blocks)
    .where(inArray(blocks.type, ["link", "embed", "divider", "calendar"]));
  const map: { slug: string; linkId: number; buttonId: number }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    let ctaConfig: string | null = null;
    if (row.contentJson) {
      try {
        const parsed: unknown = JSON.parse(row.contentJson);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          ctaConfig = ((parsed as Record<string, unknown>).ctaConfig as string | null) ?? null;
        }
      } catch {
        ctaConfig = null;
      }
    }
    if (!ctaConfig) continue;
    for (const b of parseCtaConfig(ctaConfig)) {
      if (!b.slug) continue;
      const slug = normalizeSlug(b.slug);
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      map.push({ slug, linkId: row.id, buttonId: b.id });
    }
  }
  await db.transaction(async (tx) => {
    await tx.delete(ctaSlugMap);
    if (map.length) await tx.insert(ctaSlugMap).values(map);
  });
}
