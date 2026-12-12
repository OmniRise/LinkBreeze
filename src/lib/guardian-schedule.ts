/**
 * Link-guardian scheduling pure logic (v1.7 wave 1).
 *
 * No `@/db`, no `node:fs` — fixture-testable and shared between the server
 * scheduler, the settings actions, and the UI card. Follows the
 * scheduled-backups model: opportunistic request-triggered runs, no timers,
 * no external cron.
 */

export type GuardianSchedule = "off" | "daily" | "weekly";

export const GUARDIAN_SCHEDULES: readonly GuardianSchedule[] = ["off", "daily", "weekly"];

export function isGuardianSchedule(v: unknown): v is GuardianSchedule {
  return typeof v === "string" && (GUARDIAN_SCHEDULES as readonly string[]).includes(v);
}

export function parseGuardianSchedule(v: string | null | undefined): GuardianSchedule {
  return isGuardianSchedule(v) ? v : "off";
}

/** Settings keys (settings KV table) — same shape as the backup keys. */
export const GUARDIAN_SETTING_KEYS = {
  schedule: "guardianSchedule",
  lastRunAt: "guardianLastRunAt",
  lastResult: "guardianLastResult",
} as const;

/** Result codes stored in `guardianLastResult`. */
export type GuardianResultCode = "ok" | "busy";

/** Minimum interval between full runs, per schedule (ms). "off" never runs. */
const INTERVAL_MS: Record<Exclude<GuardianSchedule, "off">, number> = {
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

/** Is a scheduled run due? `lastRunAt` is an ISO string or null (never run). */
export function isGuardianDue(
  now: number,
  schedule: GuardianSchedule,
  lastRunAt: string | null | undefined,
): boolean {
  if (schedule === "off") return false;
  if (!lastRunAt) return true;
  const ms = Date.parse(lastRunAt);
  if (Number.isNaN(ms)) return true;
  return now - ms >= INTERVAL_MS[schedule];
}

// ── Per-link snapshot (destination change detection) ───────────────────────

/** What one check snapshots from the destination. JSON-serialized on the row. */
export interface GuardianSnapshot {
  /** Final URL after following redirects. */
  finalUrl: string | null;
  /** Page <title>. */
  title: string | null;
  /** og:image content. */
  ogImage: string | null;
}

export function parseGuardianSnapshot(raw: string | null | undefined): GuardianSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GuardianSnapshot>;
    if (typeof parsed !== "object" || parsed === null) return null;
    return {
      finalUrl: typeof parsed.finalUrl === "string" ? parsed.finalUrl : null,
      title: typeof parsed.title === "string" ? parsed.title : null,
      ogImage: typeof parsed.ogImage === "string" ? parsed.ogImage : null,
    };
  } catch {
    return null;
  }
}

export function serializeGuardianSnapshot(s: GuardianSnapshot): string {
  return JSON.stringify(s);
}

function sameNullable(a: string | null, b: string | null): boolean {
  return (a ?? null) === (b ?? null);
}

/** True when any tracked destination field differs between two snapshots. */
export function snapshotsDiffer(
  prev: GuardianSnapshot | null,
  next: GuardianSnapshot | null,
): boolean {
  if (!prev || !next) return false;
  return (
    !sameNullable(prev.finalUrl, next.finalUrl) ||
    !sameNullable(prev.title, next.title) ||
    !sameNullable(prev.ogImage, next.ogImage)
  );
}

/** Human-readable old→new diff lines for the admin UI (en source; locales
 *  wrap these labels). Each entry: { field, from, to }. */
export function snapshotDiff(
  prev: GuardianSnapshot | null,
  next: GuardianSnapshot | null,
): Array<{ field: "finalUrl" | "title" | "ogImage"; from: string; to: string }> {
  if (!prev || !next) return [];
  const diff: Array<{ field: "finalUrl" | "title" | "ogImage"; from: string; to: string }> = [];
  for (const field of ["finalUrl", "title", "ogImage"] as const) {
    if (!sameNullable(prev[field], next[field])) {
      diff.push({ field, from: prev[field] ?? "", to: next[field] ?? "" });
    }
  }
  return diff;
}

// ── SSL expiry ──────────────────────────────────────────────────────────────

/** Cert-expiry warning horizon: fire the cert-expiring event once inside it. */
export const CERT_EXPIRING_DAYS = 14;

/** True when the cert expires within the warning horizon (or already has). */
export function isCertExpiringSoon(certExpiresAt: string | null | undefined, now = Date.now()): boolean {
  if (!certExpiresAt) return false;
  const ms = Date.parse(certExpiresAt);
  if (Number.isNaN(ms)) return false;
  return ms - now <= CERT_EXPIRING_DAYS * 24 * 60 * 60 * 1000;
}
