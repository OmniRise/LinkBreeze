import "server-only";

import { and, eq, isNotNull, sql } from "drizzle-orm";

import { db } from "@/db";
import { blocks, formSubmissions, forms, pages, subscribers } from "@/db/schema";
import { type LinkGoal } from "@/lib/link-goals";

/**
 * Conversion-goal aggregation (v2 arc) — per-goal funnel numbers for the
 * dashboard's Goals card, built ONLY from data that already exists:
 *
 * - Click-through: a goal link's clicks_count (real outbound/popup clicks)
 *   against the page's retention-proof views_count.
 * - Conversions (all-time, page-scoped): signup = intake-form submissions
 *   on the page; newsletter = subscriber opt-ins. 'purchase' has no event
 *   source until the store block ships — reported as pending.
 * - Conversion rate = conversions / clicks on that goal's links.
 *
 * All-time by design for v1: the analytics tables prune by age, so a
 * windowed rate would silently change meaning as rows age out. The card
 * labels itself "all time".
 */

export interface GoalStat {
  goal: LinkGoal;
  /** Links marked with this goal on the page. */
  links: number;
  /** Summed live click counters of those links. */
  clicks: number;
}

export interface GoalsOverview {
  pageViews: number;
  /** Only goals with at least one marked link, in GOAL order. */
  goals: GoalStat[];
  submissions: number;
  subscribers: number;
}

export async function getGoalsOverview(pageId: number): Promise<GoalsOverview> {
  const [goalRows, pageRow, submissionRows, subscriberRows] = await Promise.all([
    db
      .select({
        goal: blocks.goal,
        links: sql<number>`count(*)`,
        clicks: sql<number>`coalesce(sum(${blocks.clicksCount}), 0)`,
      })
      .from(blocks)
      .where(and(eq(blocks.pageId, pageId), isNotNull(blocks.goal)))
      .groupBy(blocks.goal),
    db.select({ viewsCount: pages.viewsCount }).from(pages).where(eq(pages.id, pageId)).limit(1),
    db
      .select({ count: sql<number>`count(*)` })
      .from(formSubmissions)
      .innerJoin(forms, eq(formSubmissions.formId, forms.id))
      .where(eq(forms.pageId, pageId)),
    db.select({ count: sql<number>`count(*)` }).from(subscribers),
  ]);

  const byGoal = new Map(
    goalRows.map((r) => [r.goal as LinkGoal, { links: Number(r.links), clicks: Number(r.clicks) }]),
  );

  return {
    pageViews: pageRow[0]?.viewsCount ?? 0,
    goals: [...byGoal.entries()]
      .map(([goal, v]) => ({ goal, links: v.links, clicks: v.clicks }))
      .sort((a, b) => a.goal.localeCompare(b.goal)),
    submissions: Number(submissionRows[0]?.count ?? 0),
    subscribers: Number(subscriberRows[0]?.count ?? 0),
  };
}
