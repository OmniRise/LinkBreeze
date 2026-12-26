import "server-only";
import { db } from "@/db";
import { blocks, pages } from "@/db/schema";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { getSetting, updateSetting } from "@/server/queries";
import {
  isAbActive,
  parseAbConfig,
} from "@/lib/ab-test";
import {
  isSmartOrderDue,
  parseLinkRankMode,
  parseSmartOrderMode,
  planSmartOrder,
  SMART_ORDER_LAST_RUN_KEY,
  type LinkRankMode,
  type SmartOrderEntry,
} from "@/lib/smart-order";
import { LINK_FAMILY_BLOCK_TYPES } from "@/server/blocks";

/**
 * Smart ordering scheduler (roadmap "Next").
 *
 * Same shape as the guardian/backup schedulers: opportunistic,
 * request-triggered, fire-and-forget, never throws into the caller. The
 * public page render and the /go redirect both call maybeRunSmartOrdering();
 * a module throttle caps setting reads on the hot path and a settings-KV
 * marker (SMART_ORDER_LAST_RUN_KEY) enforces the daily schedule.
 *
 * Click-through mode ranks a page's TOP-LEVEL link-family blocks by lifetime
 * clicks (clicks_count), skipping pinned rows (manual slot — drags and new
 * links), actively RUNNING A/B tests, and inactive links. Section children
 * keep their own in-section order.
 */

const THROTTLE_MS = 10 * 60 * 1000;

let lastCheck = 0;

/** Reset the throttle — tests only. */
export function _resetSmartOrderThrottle(): void {
  lastCheck = 0;
}

export function maybeRunSmartOrdering(): void {
  const now = Date.now();
  if (now - lastCheck < THROTTLE_MS) return;
  lastCheck = now;
  void (async () => {
    const lastRunAt = await getSetting(SMART_ORDER_LAST_RUN_KEY);
    if (!isSmartOrderDue(Date.now(), lastRunAt)) return;
    await runSmartOrderRecomputeAll();
    await updateSetting(SMART_ORDER_LAST_RUN_KEY, new Date().toISOString());
  })().catch((err) => {
    console.error("[smart-order] scheduled recompute failed", err);
  });
}

/** Pages with smart ordering enabled (id + mode). */
async function loadEnabledPages(): Promise<Array<{ id: number; mode: string }>> {
  return db
    .select({ id: pages.id, mode: pages.smartOrdering })
    .from(pages)
    .where(ne(pages.smartOrdering, "off"))
    .all();
}

/**
 * Recompute one page's top-level link order. Returns the number of rows
 * written. Safe on pages with smart ordering off (no-op).
 */
export async function recomputePageSmartOrder(pageId: number): Promise<number> {
  const page = await db
    .select({ id: pages.id, mode: pages.smartOrdering })
    .from(pages)
    .where(eq(pages.id, pageId))
    .limit(1);
  if (!page[0] || parseSmartOrderMode(page[0].mode) === "off") return 0;
  const rows = await db
    .select({
      id: blocks.id,
      orderIndex: blocks.orderIndex,
      rankMode: blocks.rankMode,
      clicksCount: blocks.clicksCount,
      isActive: blocks.isActive,
      contentJson: blocks.contentJson,
    })
    .from(blocks)
    .where(
      and(
        eq(blocks.pageId, pageId),
        isNull(blocks.sectionId),
        inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
      ),
    )
    .all();

  const entries: SmartOrderEntry[] = rows.map((r) => {
    // abConfig rides inside contentJson on the blocks tree (0061 split) —
    // same extraction the LinkRow projection uses.
    let abRaw: string | null = null;
    if (r.contentJson) {
      try {
        abRaw = ((JSON.parse(r.contentJson) as Record<string, unknown>).abConfig as string | null) ?? null;
      } catch {
        abRaw = null;
      }
    }
    return {
      id: r.id,
      orderIndex: r.orderIndex,
      rankMode: parseLinkRankMode(r.rankMode),
      clicksCount: r.clicksCount,
      abActive: isAbActive(parseAbConfig(abRaw)),
      isActive: r.isActive,
    };
  });

  const plan = planSmartOrder(entries);
  if (plan.length === 0) return 0;
  db.transaction((tx) => {
    for (const move of plan) {
      // .returning().all() — the sql.js-safe write pattern (bare .run()
      // updates don't flush reliably under the drizzle sql-js driver).
      const written = tx
        .update(blocks)
        .set({ orderIndex: move.orderIndex })
        .where(eq(blocks.id, move.id))
        .returning({ id: blocks.id })
        .all();
      if (written.length === 0) throw new Error(`smart order: block ${move.id} vanished mid-recompute`);
    }
  });
  return plan.length;
}

/** Recompute every enabled page. Returns rows written. */
export async function runSmartOrderRecomputeAll(): Promise<number> {
  let written = 0;
  for (const page of await loadEnabledPages()) {
    if (parseSmartOrderMode(page.mode) === "off") continue;
    try {
      written += await recomputePageSmartOrder(page.id);
    } catch (err) {
      // One broken page never blocks the others.
      console.error("[smart-order] page recompute failed", page.id, err);
    }
  }
  return written;
}

/**
 * Enable/disable a page's smart ordering: flips the page's top-level links
 * to auto (enable, then recomputes immediately so the user sees the new
 * order) or back to pinned (disable — manual control restored, positions
 * preserved). Returns rows flipped.
 */
export async function applySmartOrderingMode(
  pageId: number,
  mode: "off" | "clicks",
): Promise<number> {
  db.update(pages)
    .set({ smartOrdering: mode })
    .where(eq(pages.id, pageId))
    .returning({ id: pages.id })
    .all();
  const scope = and(
    eq(blocks.pageId, pageId),
    isNull(blocks.sectionId),
    inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
  );
  db.update(blocks)
    .set({ rankMode: mode === "clicks" ? "auto" : "pinned" })
    .where(scope)
    .returning({ id: blocks.id })
    .all();
  if (mode === "clicks") {
    await recomputePageSmartOrder(pageId);
  }
  return db
    .select({ c: sql<number>`count(*)` })
    .from(blocks)
    .where(scope)
    .get()?.c ?? 0;
}

/** Pin or unpin one link (row button / drag). Returns 1 when the row exists. */
export async function setLinkRankMode(
  linkId: number,
  rankMode: LinkRankMode,
): Promise<boolean> {
  const result = db
    .update(blocks)
    .set({ rankMode })
    .where(
      and(
        eq(blocks.id, linkId),
        inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
      ),
    )
    .returning({ id: blocks.id })
    .all();
  return result.length > 0;
}
