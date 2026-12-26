/**
 * Smart ordering pure logic (roadmap "Next" wave).
 *
 * No `@/db`, no `node:fs` — fixture-testable and shared between the server
 * scheduler, the settings action, and the links toolbar. Follows the
 * guardian-schedule model: opportunistic request-triggered daily runs, no
 * timers, no external cron.
 *
 * Semantics (ROADMAP, click-through mode):
 * - only TOP-LEVEL link-family blocks rank (section children keep their own
 *   order inside the section);
 * - 'pinned' rank_mode keeps its manual slot — drags pin, new links are born
 *   pinned so they never jump;
 * - actively RUNNING A/B tests never move, whatever their rank_mode;
 * - inactive links don't render, so they neither move nor take slots;
 * - remaining slots fill by lifetime clicks descending (tie: current order).
 */

export type SmartOrderMode = "off" | "clicks";

export const SMART_ORDER_MODES: readonly SmartOrderMode[] = ["off", "clicks"];

export function isSmartOrderMode(v: unknown): v is SmartOrderMode {
  return typeof v === "string" && (SMART_ORDER_MODES as readonly string[]).includes(v);
}

export function parseSmartOrderMode(v: string | null | undefined): SmartOrderMode {
  return isSmartOrderMode(v) ? v : "off";
}

export type LinkRankMode = "auto" | "pinned";

export const LINK_RANK_MODES: readonly LinkRankMode[] = ["auto", "pinned"];

export function isLinkRankMode(v: unknown): v is LinkRankMode {
  return typeof v === "string" && (LINK_RANK_MODES as readonly string[]).includes(v);
}

export function parseLinkRankMode(v: string | null | undefined): LinkRankMode {
  return isLinkRankMode(v) ? v : "pinned";
}

/** Settings-KV marker for the last daily recompute (ISO string or null). */
export const SMART_ORDER_LAST_RUN_KEY = "smartOrderingLastRunAt";

/** Minimum interval between full recomputes (ms) — the daily schedule. */
const INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Is a scheduled recompute due? `lastRunAt` is an ISO string or null. */
export function isSmartOrderDue(
  now: number,
  lastRunAt: string | null | undefined,
): boolean {
  if (!lastRunAt) return true;
  const ms = Date.parse(lastRunAt);
  if (Number.isNaN(ms)) return true;
  return now - ms >= INTERVAL_MS;
}

/** What one block contributes to the ranking plan (projected from blocks). */
export interface SmartOrderEntry {
  id: number;
  orderIndex: number;
  rankMode: LinkRankMode;
  clicksCount: number;
  /** Actively RUNNING A/B test — excluded from reordering whatever else. */
  abActive: boolean;
  /** Inactive links don't render — they keep their slot untouched. */
  isActive: boolean;
}

/** One position change the plan produces. */
export interface SmartOrderMove {
  id: number;
  orderIndex: number;
}

/**
 * Compute the position writes for one page's top-level links.
 *
 * Positions are normalized 0..n-1 by current order (stable, order-
 * preserving). Pinned / A-B-active / inactive entries HOLD their stored
 * orderIndex — the scheduler never writes their rows, even when a delete
 * leaves the list sparse (the next manual drag renumbers contiguously as
 * before). Mobile entries fill the remaining normalized slots by clicks
 * descending (tie: current order), and only entries whose position
 * actually changes come back, so the caller writes a minimal diff.
 */
export function planSmartOrder(entries: SmartOrderEntry[]): SmartOrderMove[] {
  const byIndex = [...entries].sort(
    (a, b) => a.orderIndex - b.orderIndex || a.id - b.id,
  );
  const n = byIndex.length;
  const slotOf = new Map<number, number>();
  byIndex.forEach((e, i) => slotOf.set(e.id, i));

  const fixedIds = new Set(
    byIndex
      .filter((e) => e.rankMode === "pinned" || e.abActive || !e.isActive)
      .map((e) => e.id),
  );
  const freeSlots = Array.from({ length: n }, (_, i) => i).filter(
    (i) => !fixedIds.has(byIndex[i].id),
  );

  const mobile = byIndex.filter((e) => !fixedIds.has(e.id));
  const sorted = [...mobile].sort(
    (a, b) => b.clicksCount - a.clicksCount || a.orderIndex - b.orderIndex,
  );

  const plan: SmartOrderMove[] = [];
  sorted.forEach((entry, i) => {
    const target = freeSlots[i];
    if (target !== slotOf.get(entry.id)) {
      plan.push({ id: entry.id, orderIndex: target });
    }
  });
  return plan;
}
