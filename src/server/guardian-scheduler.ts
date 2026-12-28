import "server-only";

import {
  getAllLinks,
  getSettings,
  updateLinkGuardianState,
  updateSetting,
} from "@/server/queries";
import { demoBlock } from "@/lib/demo";
import { logError } from "@/lib/errors";
import { mapWithConcurrency } from "@/lib/concurrency";
import {
  guardianFetch,
  classifyGuardianResult,
  type GuardianFetchResult,
} from "@/lib/guardian-fetcher";
import {
  GUARDIAN_SETTING_KEYS,
  isGuardianDue,
  parseGuardianSchedule,
  parseGuardianSnapshot,
  serializeGuardianSnapshot,
  snapshotsDiffer,
  isCertExpiringSoon,
  type GuardianResultCode,
  type GuardianSchedule,
} from "@/lib/guardian-schedule";
import { guardianDedupeKey } from "@/lib/notifications/events";
import { emitNotification } from "@/server/notifications/emit";
import type { LinkRow } from "@/server/queries";

/**
 * Link-guardian engine (v1.7 wave 1).
 *
 * Opportunistic scheduling, same philosophy as the backup scheduler: no
 * external cron, no timers. `maybeRunScheduledGuardian()` is called on
 * activity (public pageviews/clicks, admin dashboard/settings loads),
 * throttled to at most one settings-read per minute; a full check run
 * starts when the first activity after the schedule interval arrives.
 *
 * Concurrency:
 * - one full run at a time (in-process flag; single-process deployments —
 *   the supported shape for self-hosted LinkBreeze — can never overlap),
 * - at most GUARDIAN_MAX_CONCURRENCY links checked in flight per run.
 *
 * Safety: every outbound check goes through the SSRF-safe fetcher
 * (lib/guardian-fetcher) — scheme/credentials policy, per-hop private-range
 * vetting inside the connection's lookup, byte cap, total deadline.
 */

export const GUARDIAN_MAX_CONCURRENCY = 10;

// ── Trigger ──────────────────────────────────────────────────────────────

let lastTriggerCheck = 0;
let runInProgress = false;
const TRIGGER_THROTTLE_MS = 60_000;

/** Fire-and-forget trigger for hot paths. Reads settings at most once per
 *  minute; the run itself is async so it never adds latency to the calling
 *  request. Never throws. */
export function maybeRunScheduledGuardian(): void {
  const now = Date.now();
  if (now - lastTriggerCheck < TRIGGER_THROTTLE_MS) return;
  lastTriggerCheck = now;
  void runGuardianCheckRun(false).catch((err) => logError("guardian-scheduler", err));
}

export interface GuardianRunResult {
  ok: boolean;
  code: GuardianResultCode;
  /** Links actually checked this run (0 when skipped/disabled). */
  checked?: number;
  skipped?: boolean;
}

/** Links eligible for checking: url-type links with an http(s) destination. */
function isCheckable(link: LinkRow): boolean {
  if (link.type !== "url") return false;
  try {
    const u = new URL(link.url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * One full (or forced) check run. `force` (the settings "Check now" button)
 * bypasses the due-check but still honors the run lock.
 */
export async function runGuardianCheckRun(force: boolean): Promise<GuardianRunResult> {
  // Demo instances are read-only and ephemeral — guardian writes would be
  // lost and the outbound checks pointless (same call as the backup engine).
  if (demoBlock()) return { ok: false, code: "busy", skipped: true };

  const s = await getSettings();
  const schedule = parseGuardianSchedule(s[GUARDIAN_SETTING_KEYS.schedule]);
  if (schedule === "off" && !force) {
    return { ok: false, code: "busy", skipped: true };
  }
  if (
    !force &&
    !isGuardianDue(Date.now(), schedule, s[GUARDIAN_SETTING_KEYS.lastRunAt])
  ) {
    return { ok: false, code: "busy", skipped: true };
  }

  if (runInProgress) return { ok: false, code: "busy" };
  runInProgress = true;
  try {
    const links = (await getAllLinks()).filter(isCheckable);
    await mapWithConcurrency(links, GUARDIAN_MAX_CONCURRENCY, async (link) => {
      await checkLink(link);
    });
    await updateSetting(GUARDIAN_SETTING_KEYS.lastRunAt, new Date().toISOString());
    await updateSetting(GUARDIAN_SETTING_KEYS.lastResult, "ok");
    return { ok: true, code: "ok", checked: links.length };
  } finally {
    runInProgress = false;
  }
}

/** Run-now entry point used by the server actions — lock conflicts surface
 *  as a real "busy" result instead of a silent skip. */
export async function performGuardianCheckNow(): Promise<GuardianRunResult> {
  return runGuardianCheckRun(true);
}

// ── Per-link check ───────────────────────────────────────────────────────

export interface GuardianLinkCheckOutcome {
  linkId: number;
  health: LinkRow["healthStatus"];
  changed: boolean;
  certExpiring: boolean;
}

/**
 * Check ONE link: fetch through the SSRF-safe policy, classify, diff the
 * destination snapshot, persist the state, and fire guardian notification
 * events on real transitions (broken / changed / cert-expiring). Never
 * throws — a failed write or webhook must not break a check run.
 */
export async function checkLink(link: LinkRow): Promise<GuardianLinkCheckOutcome | null> {
  try {
    if (!isCheckable(link)) return null;

    let result: GuardianFetchResult;
    try {
      result = await guardianFetch(link.url);
    } catch {
      // guardianFetch maps transport failures onto a result; a throw here is
      // an unexpected bug — record unknown rather than losing the run.
      result = {
        ok: false,
        status: null,
        finalUrl: null,
        title: null,
        ogImage: null,
        botWall: false,
        hops: 0,
        certExpiresAt: null,
        certExpired: false,
        bodyTruncated: false,
        bodySample: "",
        error: "network",
      };
    }

    const { health } = classifyGuardianResult(result);
    const checkedAt = new Date().toISOString();

    // Destination change detection: previous snapshot (what the dialog shows
    // as "old") vs the fresh one.
    const prevSnapshot = parseGuardianSnapshot(link.guardianSnapshot);
    const nextSnapshot = {
      finalUrl: result.finalUrl,
      title: result.title,
      ogImage: result.ogImage,
    };
    const changed = snapshotsDiffer(prevSnapshot, nextSnapshot);

    await updateLinkGuardianState(link.id, {
      healthStatus: health,
      healthCheckedAt: checkedAt,
      healthChanged: changed,
      guardianPrevSnapshot: prevSnapshot ? serializeGuardianSnapshot(prevSnapshot) : null,
      guardianSnapshot: serializeGuardianSnapshot(nextSnapshot),
      certExpiresAt: result.certExpiresAt,
    });

    // ── Notifications (opt-in: only configs subscribed to "guardian") ──
    const prevHealth = link.healthStatus ?? null;
    const becameBroken = health === "broken" && prevHealth !== "broken";
    if (becameBroken) {
      await emitNotification({
        type: "guardian",
        pageId: null,
        pageTitle: "",
        slug: null,
        title: `Link broken: ${link.title}`,
        message: `"${link.title}" (${link.url}) is unreachable — health check failed${
          result.status ? ` with HTTP ${result.status}` : ""
        }.`,
        dedupeKey: guardianDedupeKey("broken", link.id, checkedAt),
      });
    }
    if (changed) {
      await emitNotification({
        type: "guardian",
        pageId: null,
        pageTitle: "",
        slug: null,
        title: `Destination changed: ${link.title}`,
        message: `"${link.title}" now lands on ${result.finalUrl ?? link.url}${
          result.title ? ` (page title: "${result.title}")` : ""
        }.`,
        dedupeKey: guardianDedupeKey("changed", link.id, checkedAt),
      });
    }
    const certExpiring =
      health !== "broken" && isCertExpiringSoon(result.certExpiresAt);
    if (certExpiring && result.certExpiresAt) {
      // Occurrence = the expiry date: once per certificate, not per check.
      await emitNotification({
        type: "guardian",
        pageId: null,
        pageTitle: "",
        slug: null,
        title: `Certificate expiring: ${link.title}`,
        message: `The TLS certificate for "${link.title}" (${link.url}) expires on ${result.certExpiresAt.slice(0, 10)}.`,
        dedupeKey: guardianDedupeKey(
          "cert-expiring",
          link.id,
          result.certExpiresAt.slice(0, 10),
        ),
      });
    }

    return { linkId: link.id, health, changed, certExpiring };
  } catch (err) {
    logError(`guardian-scheduler:link-${link.id}`, err);
    return null;
  }
}

// ── Read model for the settings card ─────────────────────────────────────

export interface GuardianStatus {
  schedule: GuardianSchedule;
  lastRunAt: string | null;
  lastResult: GuardianResultCode | null;
}

export async function getGuardianStatus(): Promise<GuardianStatus> {
  const s = await getSettings();
  return {
    schedule: parseGuardianSchedule(s[GUARDIAN_SETTING_KEYS.schedule]),
    lastRunAt: s[GUARDIAN_SETTING_KEYS.lastRunAt] ?? null,
    lastResult: (s[GUARDIAN_SETTING_KEYS.lastResult] as GuardianResultCode) ?? null,
  };
}
