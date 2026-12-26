/**
 * Conversion goals (v2 arc) — the closed goal set + normalization.
 *
 * PURE module: shared by the link validation schema (write boundary), the
 * dashboard aggregation, the dialog dropdown and the backup-restore
 * sanitizer. A goal marks a link as a funnel step; NULL = no goal.
 * 'purchase' rates stay pending until the store block ships — the link can
 * be marked today, the dashboard shows no conversion source for it yet.
 */

export const GOAL_VALUES = ["primary", "signup", "purchase", "newsletter"] as const;

export type LinkGoal = (typeof GOAL_VALUES)[number];

/** Normalize raw input to a goal value or null (anything else = none). */
export function normalizeGoal(value: unknown): LinkGoal | null {
  if (typeof value === "string" && (GOAL_VALUES as readonly string[]).includes(value)) {
    return value as LinkGoal;
  }
  return null;
}
