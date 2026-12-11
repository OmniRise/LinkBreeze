/**
 * Link time windows.
 *
 * Two levels exist:
 * - the LINK's own schedule (schedule_start/end) gates the whole card and its
 *   popup in SQL (getActiveLinks) — nothing renders outside it;
 * - the CTA window (cta_schedule_start/end) is evaluated at render time: the
 *   card and the popup text stay visible outside it, only the button hides.
 *
 * Stored values are 'YYYY-MM-DDTHH:MM' (a datetime-local input) or SQLite's
 * 'YYYY-MM-DD HH:MM:SS'. Both are read as UTC, matching datetime('now') in
 * getActiveLinks, so the two windows share one time base.
 */
export function parseScheduleTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = value
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] ?? 0),
  );
}

/**
 * Canonical storage form: 'YYYY-MM-DD HH:MM:SS' (UTC) — exactly the shape of
 * SQLite's datetime('now'), so the SQL string comparison in getActiveLinks is
 * exact. Accepts datetime-local values ('YYYY-MM-DDTHH:MM[:SS]') and already
 * normalized ones; empty/undefined/unparseable input becomes null (an invalid
 * bound must never hide a link forever).
 */
export function normalizeScheduleValue(value: string | null | undefined): string | null {
  const ms = parseScheduleTime(value);
  if (ms === null) return null;
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
  );
}

/**
 * True when `now` lies inside [start, end] (empty bound = unbounded).
 * Unparseable values degrade to "no bound" rather than hiding content.
 */
export function isWithinScheduleWindow(
  start: string | null | undefined,
  end: string | null | undefined,
  now: number = Date.now(),
): boolean {
  const s = parseScheduleTime(start);
  const e = parseScheduleTime(end);
  return (s === null || now >= s) && (e === null || now <= e);
}
