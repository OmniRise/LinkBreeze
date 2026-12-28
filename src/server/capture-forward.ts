import "server-only";

import { db } from "@/db";
import { settings } from "@/db/schema";
import { inArray } from "drizzle-orm";
import {
  forwardSubscriberToProvider,
  parseCaptureForwardKv,
  type CaptureForwardDeps,
  type CaptureForwardSettings,
  type ForwardSubscriberInput,
} from "@/lib/capture-forward";

/**
 * Server-side capture forwarding (#12). Reads the settings KV DIRECTLY
 * (cycle guard: this module is imported by queries/index.ts, so it must
 * never import the queries barrel — same rule as notifications/emit.ts).
 *
 * Forwarding is fire-and-forget and never throws: the local subscriber
 * row is already written when this runs, and a down provider must never
 * fail a public signup. The local SQLite copy always stays regardless of
 * the forwarding outcome.
 */

export const CAPTURE_FORWARD_PROVIDER_KEY = "captureForwardProvider";
export const CAPTURE_FORWARD_CONFIG_KEY = "captureForwardConfig";

let injectedDeps: CaptureForwardDeps | null = null;

/** Test seam: override fetch (and optionally sleep/timeouts) for everyone. */
export function setCaptureForwardDeps(deps: CaptureForwardDeps | null): void {
  injectedDeps = deps;
}

function deps(): CaptureForwardDeps {
  return injectedDeps ?? { fetchImpl: fetch };
}

export async function readCaptureForwardKv(): Promise<CaptureForwardSettings | null> {
  const rows = await db
    .select()
    .from(settings)
    .where(
      inArray(settings.key, [CAPTURE_FORWARD_PROVIDER_KEY, CAPTURE_FORWARD_CONFIG_KEY]),
    );
  const kv: Record<string, string> = {};
  for (const row of rows) kv[row.key] = row.value;
  const parsed = parseCaptureForwardKv(
    kv[CAPTURE_FORWARD_PROVIDER_KEY] ?? "",
    kv[CAPTURE_FORWARD_CONFIG_KEY] ?? "",
  );
  if (
    !parsed &&
    typeof kv[CAPTURE_FORWARD_PROVIDER_KEY] === "string" &&
    kv[CAPTURE_FORWARD_PROVIDER_KEY] !== ""
  ) {
    // Provider key set but the config is missing/invalid — fail closed, log it.
    console.error("[capture-forward] stored config is invalid; skipping forward");
  }
  return parsed;
}

/**
 * Forward one new subscriber. Called fire-and-forget from addSubscriber;
 * swallows everything and logs only. Unconfigured = no-op.
 */
export async function forwardNewSubscriber(sub: ForwardSubscriberInput): Promise<void> {
  try {
    const cfg = await readCaptureForwardKv();
    if (!cfg) return;
    const outcome = await forwardSubscriberToProvider(cfg, sub, deps());
    if (!outcome.ok) {
      const last = outcome.attempts[outcome.attempts.length - 1] ?? null;
      console.error(
        "[capture-forward] forward failed:",
        last?.httpStatus ?? null,
        last?.error ?? "unknown error",
      );
    }
  } catch (err) {
    console.error("[capture-forward] forward crashed:", err);
  }
}

export interface CaptureForwardTestOutcome {
  ok: boolean;
  /** Human-readable outcome detail for the inline test feedback. */
  detail: string | null;
}

/**
 * Send a test forward through the REAL configured provider (same seam as
 * production forwarding) with a synthetic subscriber. Writes nothing; the
 * outcome is reported inline like the #13 webhook test-send.
 */
export async function runCaptureForwardTest(): Promise<CaptureForwardTestOutcome> {
  const cfg = await readCaptureForwardKv();
  if (!cfg) return { ok: false, detail: "Forwarding is not configured" };
  const testSub: ForwardSubscriberInput = {
    email: "forward-test@linkbreeze.local",
    source: "Forward test",
    consentText: null,
    consentAt: null,
  };
  const outcome = await forwardSubscriberToProvider(cfg, testSub, deps());
  const last = outcome.attempts[outcome.attempts.length - 1] ?? null;
  if (outcome.ok) return { ok: true, detail: null };
  return {
    ok: false,
    detail:
      last?.error ??
      (last?.httpStatus ? `HTTP ${last.httpStatus}` : "Delivery failed"),
  };
}
