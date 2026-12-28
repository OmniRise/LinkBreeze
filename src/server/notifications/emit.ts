import "server-only";
import { db } from "@/db";
import { notificationConfigs, settings } from "@/db/schema";
import { eq, inArray } from "drizzle-orm";
import {
  formSubmissionEachDedupeKey,
  milestoneDedupeKey,
  parseEventSubscription,
  type InstanceEventKind,
  type NotificationEvent,
  type NotificationProvider,
} from "@/lib/notifications/events";
import { formatWebhookRequest } from "@/lib/notifications/formatters";
import { crossedLevel, thresholdFor } from "@/lib/notifications/thresholds";
import {
  deliverWithRetries,
  type AttemptRecord,
  type DeliveryDeps,
} from "@/lib/notifications/runner";
import {
  buildEmailMessage,
  deliverViaSmtp,
  defaultSmtpTransportFactory,
  smtpSettingsFromKv,
  SMTP_SETTING_KEYS,
  type SmtpSettings,
  type SmtpTransportFactory,
} from "@/lib/notifications/email";
import {
  claimDelivery,
  completeDelivery,
  countRecentImmediateDeliveries,
  deliveryAlreadyFired,
  getNotificationPage,
  getPageClickCount,
  getPageViewCount,
} from "@/server/queries/notifications";

/** Immediate form-notify storm guard: max per-submission fires per config. */
const FORM_NOTIFY_EACH_HOURLY_CAP = 20;
/** Lookback window for the cap (hours). */
const FORM_NOTIFY_EACH_HOURLY_WINDOW_HOURS = 1;

export type NotificationConfigLike = {
  id: number;
  url: string;
  provider: NotificationProvider;
  events: string;
  pageId: number | null;
  clicksThreshold: number | null;
  viewsThreshold: number | null;
  formNotifyEach: number;
  formSubmissionsThreshold: number | null;
};

/** Narrow a DB row (provider is `string` there) to the emit-facing shape. */
function toConfigLike(row: {
  id: number;
  url: string;
  provider: string;
  events: string;
  pageId: number | null;
  clicksThreshold: number | null;
  viewsThreshold: number | null;
  formNotifyEach: number;
  formSubmissionsThreshold: number | null;
}): NotificationConfigLike {
  return {
    id: row.id,
    url: row.url,
    provider: row.provider as NotificationProvider,
    events: row.events,
    pageId: row.pageId,
    clicksThreshold: row.clicksThreshold,
    viewsThreshold: row.viewsThreshold,
    formNotifyEach: row.formNotifyEach,
    formSubmissionsThreshold: row.formSubmissionsThreshold,
  };
}

export interface EmitDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Test seam: replaces real webhook delivery. */
  deliverImpl?: (
    config: NotificationConfigLike,
    event: NotificationEvent,
  ) => Promise<void>;
  /** Test seam: replaces the nodemailer transport factory (email provider). */
  createTransportImpl?: SmtpTransportFactory;
}

// Module-level deps so callers that cannot thread arguments (the record*
// query paths) still get an injection seam for tests. Production never
// calls the setter, so the default (real fetch) applies there.
let injectedDeps: EmitDeps = {};

/** Test seam: override fetch/delivery for everything emitting afterwards. */
export function setEmitDeps(deps: EmitDeps): void {
  injectedDeps = deps;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message.slice(0, 500);
  return String(err).slice(0, 500);
}

/**
 * The ONE emit API. Features call this and can FORGET about it:
 * - never throws (all failures are logged to the server console),
 * - delivery is scheduled fire-and-forget so the caller's request path never
 *   waits on the network,
 * - each (config, dedupeKey) fires at most once: the dedupe key is CLAIMED
 *   before delivery starts, so even a crash mid-delivery cannot double-fire.
 */
export async function emitNotification(
  event: NotificationEvent,
  deps: EmitDeps = injectedDeps,
): Promise<void> {
  try {
    const configs = await db
      .select()
      .from(notificationConfigs)
      .where(eq(notificationConfigs.enabled, true));

    // Instance events (subscriber/admin/update/digest) route to
    // instance-wide configs (pageId NULL) subscribed to their kind via the
    // events CSV; page events keep the per-page threshold path.
    const instanceKind: Record<string, InstanceEventKind> = {
      subscriber: "subscribers",
      admin: "admin",
      update: "updates",
      digest: "digest",
      guardian: "guardian",
    };
    const isInstanceEvent = event.type in instanceKind;

    for (const row of configs) {
      if (isInstanceEvent) {
        if (row.pageId !== null) continue;
        if (!parseEventSubscription(row.events).has(instanceKind[event.type]))
          continue;
      } else if (event.type === "form_submission") {
        if (event.pageId !== null && row.pageId !== event.pageId) continue;
      } else {
        if (event.pageId !== null && row.pageId !== event.pageId) continue;
        if (event.metric !== "clicks" && event.metric !== "views") continue;
      }

      const config = toConfigLike(row);
      let dedupeKey: string;
      let resolved: NotificationEvent;

      if (isInstanceEvent) {
        // The event carries its pre-built occurrence-unique key; no
        // threshold math applies to instance events.
        dedupeKey = event.dedupeKey;
        resolved = { ...event, dedupeKey };
      } else if (event.type === "form_submission") {
        // Intake forms (#125): two owner-chosen semantics per config.
        // Immediate: fire per submission while the hourly cap holds (a spam
        // burst must not become a webhook storm). Milestone: fire when the
        // page's total submission count crosses a full threshold multiple.
        const submissionId = event.submissionId ?? 0;
        if (row.formNotifyEach === 1 && submissionId > 0) {
          if (
            (await countRecentImmediateDeliveries(
              row.id,
              FORM_NOTIFY_EACH_HOURLY_WINDOW_HOURS,
            )) >= FORM_NOTIFY_EACH_HOURLY_CAP
          ) {
            continue;
          }
          dedupeKey = formSubmissionEachDedupeKey(row.id, submissionId);
          resolved = { ...event, dedupeKey };
        } else {
          const threshold = thresholdFor(config, event.metric!);
          const level =
            threshold === null ? 0 : crossedLevel(event.total ?? 0, threshold);
          if (level <= 0) continue;
          dedupeKey = milestoneDedupeKey(config.id, event.metric!, level);
          resolved = { ...event, level, dedupeKey };
        }
      } else {
        const threshold = thresholdFor(config, event.metric!);
        const level = threshold === null ? 0 : crossedLevel(event.total!, threshold);
        if (level <= 0) continue;
        dedupeKey = milestoneDedupeKey(config.id, event.metric!, level);
        resolved = { ...event, level, dedupeKey };
      }

      if (await deliveryAlreadyFired(config.id, dedupeKey)) continue;

      const claim = await claimDelivery({
        configId: config.id,
        dedupeKey,
        provider: config.provider,
      });

      if (deps.deliverImpl) {
        // Test seam — awaited so assertions stay deterministic.
        await finishDelivery(claim.id, config, resolved, deps);
      } else if (deps.fetchImpl || deps.sleep || deps.createTransportImpl) {
        // Dep-overridden run (tests): awaited for determinism.
        await finishDelivery(claim.id, config, resolved, deps);
      } else {
        // Fire-and-forget: never block the click/view request path.
        void finishDelivery(claim.id, config, resolved, deps).catch((err) => {
          console.error("[notifications] delivery crashed:", err);
        });
      }
    }
  } catch (err) {
    console.error("[notifications] emit failed:", err);
  }
}

/** Deliver and record the outcome on the claim row. Never throws. */
async function finishDelivery(
  claimId: number,
  config: NotificationConfigLike,
  event: NotificationEvent,
  deps: EmitDeps,
): Promise<void> {
  try {
    let ok = false;
    let attempts: AttemptRecord[] = [];
    if (deps.deliverImpl) {
      await deps.deliverImpl(config, event);
      ok = true;
      attempts = [{ attempt: 1, ok: true, httpStatus: null, error: null }];
    } else if (config.provider === "email") {
      // #130: email rides the same claim/dedupe/delivery-log pipeline,
      // but the transport is SMTP instead of an HTTP POST.
      const outcome = await deliverEmailNotification(config, event, deps);
      ok = outcome.ok;
      attempts = outcome.attempts;
    } else {
      const outcome = await deliverToWebhook(config, event, deps);
      ok = outcome.ok;
      attempts = outcome.attempts;
    }
    const last = attempts[attempts.length - 1] ?? null;
    await completeDelivery(claimId, {
      status: ok ? "success" : "failed",
      httpStatus: last?.httpStatus ?? null,
      attempt: attempts.length,
      error: ok ? null : (last?.error ?? "delivery failed"),
    });
    if (!ok) {
      console.error(
        `[notifications] delivery for config #${config.id} failed after ${attempts.length} attempt(s)`,
      );
    }
  } catch (err) {
    await completeDelivery(claimId, {
      status: "failed",
      httpStatus: null,
      attempt: 1,
      error: errorText(err),
    }).catch((logErr) => console.error("[notifications] log write failed:", logErr));
    console.error("[notifications] delivery error:", err);
  }
}

/**
 * Real delivery: format per provider, POST with timeout + bounded retries.
 * Returns the attempt records (the caller logs the outcome); never throws.
 */
export async function deliverToWebhook(
  config: NotificationConfigLike,
  event: NotificationEvent,
  deps: EmitDeps = {},
): Promise<{ ok: boolean; attempts: AttemptRecord[] }> {
  const request = formatWebhookRequest(config.provider, config.url, event);
  const runnerDeps: DeliveryDeps = {
    fetchImpl: deps.fetchImpl ?? fetch,
    sleep: deps.sleep ?? defaultSleep,
  };
  return deliverWithRetries(request, runnerDeps);
}

/** Shown in the delivery log when the email provider fires without SMTP config. */
const SMTP_NOT_CONFIGURED =
  "SMTP is not configured (Webhooks page - Email (SMTP))";

/**
 * Read the SMTP transport config from the settings KV with a DIRECT db
 * select — mirrors instance-events.ts's local KV helpers (cycle guard:
 * this module must not import the queries/index barrel).
 */
async function loadSmtpSettings(): Promise<SmtpSettings | null> {
  const rows = await db
    .select()
    .from(settings)
    .where(inArray(settings.key, [...SMTP_SETTING_KEYS]));
  const kv: Record<string, string> = {};
  for (const row of rows) kv[row.key] = row.value;
  return smtpSettingsFromKv(kv);
}

/**
 * #130: deliver a #13 event as email through the instance's SMTP transport.
 * The recipient rides the config's `url` column (validated at save time).
 * Single attempt by design — a down relay must not amplify into repeated
 * sends; the caller logs the outcome like any webhook attempt.
 */
export async function deliverEmailNotification(
  config: NotificationConfigLike,
  event: NotificationEvent,
  deps: EmitDeps = {},
): Promise<{ ok: boolean; attempts: AttemptRecord[] }> {
  const smtp = await loadSmtpSettings();
  if (!smtp) {
    return {
      ok: false,
      attempts: [
        { attempt: 1, ok: false, httpStatus: null, error: SMTP_NOT_CONFIGURED },
      ],
    };
  }
  const message = buildEmailMessage(event, config.url);
  const outcome = await deliverViaSmtp(
    smtp,
    message,
    deps.createTransportImpl ?? defaultSmtpTransportFactory,
  );
  return {
    ok: outcome.ok,
    attempts: [
      { attempt: 1, ok: outcome.ok, httpStatus: null, error: outcome.error },
    ],
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Milestone emitter: computes all-time counts for a page and pushes the two
 * canonical milestone events through emitNotification. Called from
 * recordClick / recordPageview; never throws.
 */
export async function emitPageMilestones(pageId: number): Promise<void> {
  try {
    const page = await getNotificationPage(pageId);
    if (!page) return;
    const base = {
      type: "milestone" as const,
      pageId,
      pageTitle: page.title,
      slug: page.slug,
    };
    const clicks = await getPageClickCount(pageId);
    if (clicks > 0) {
      await emitNotification({ ...base, metric: "clicks", level: 0, total: clicks, dedupeKey: "" });
    }
    const views = await getPageViewCount(pageId);
    if (views > 0) {
      await emitNotification({ ...base, metric: "views", level: 0, total: views, dedupeKey: "" });
    }
  } catch (err) {
    console.error("[notifications] milestone emit failed:", err);
  }
}
