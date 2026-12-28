/**
 * Capture forwarding (#12, ROADMAP "Email capture v2 — forwarding").
 *
 * Forwards new email-capture subscriptions to an EXTERNAL provider:
 * a generic webhook or the Listmonk API. Double opt-in is respected —
 * payloads never mark a subscription confirmed and the Listmonk request
 * never sets preconfirm_subscriptions, so the provider's own opt-in flow
 * always applies. The local SQLite subscriber row is written BEFORE any
 * forwarding happens and is never affected by forwarding failures.
 *
 * PURE module: no db imports, fetch/sleep are injected (same test seam
 * style as the #13 delivery runner). The server-side caller that reads
 * the settings KV lives in src/server/capture-forward.ts.
 */

import { isValidWebhookUrl } from "@/lib/notifications/url";
import { deliverWithRetries, type DeliveryDeps, type DeliveryOutcome } from "@/lib/notifications/runner";

export const CAPTURE_FORWARD_PROVIDER_IDS = ["webhook", "listmonk"] as const;
export type CaptureForwardProviderId = (typeof CAPTURE_FORWARD_PROVIDER_IDS)[number];

export interface WebhookForwardConfig {
  url: string;
}

export interface ListmonkForwardConfig {
  url: string;
  username: string;
  apiKey: string;
  listIds: number[];
}

export type CaptureForwardConfig = WebhookForwardConfig | ListmonkForwardConfig;

export interface CaptureForwardSettings {
  provider: CaptureForwardProviderId;
  config: CaptureForwardConfig;
}

export interface ForwardSubscriberInput {
  email: string;
  /** Form provenance tag ("Title (#id)") or null (legacy path). */
  source: string | null;
  /** Consent evidence; null = no consent recorded (never forwarded as confirmed). */
  consentText: string | null;
  /** ISO timestamp of the consent, null when absent. */
  consentAt: string | null;
}

export class CaptureForwardConfigError extends Error {}

export function isCaptureForwardProviderId(value: unknown): value is CaptureForwardProviderId {
  return (
    typeof value === "string" &&
    (CAPTURE_FORWARD_PROVIDER_IDS as readonly string[]).includes(value)
  );
}

const MAX_LISTMONK_LISTS = 20;

/**
 * Parse Listmonk list ids. Accepts BOTH shapes: the save action's
 * comma-separated string ("2,7") and the stored normalized JSON's number
 * array ([2, 7]) so a saved config parses back cleanly.
 */
export function parseListIds(raw: unknown): number[] | null {
  if (Array.isArray(raw)) {
    if (raw.length === 0 || raw.length > MAX_LISTMONK_LISTS) return null;
    const ids: number[] = [];
    for (const item of raw) {
      const n =
        typeof item === "number"
          ? item
          : typeof item === "string" && /^\d+$/.test(item.trim())
            ? Number(item.trim())
            : NaN;
      if (!Number.isInteger(n) || n <= 0 || n > 2_000_000_000) return null;
      ids.push(n);
    }
    return ids;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (trimmed.length > 100) return null;
  if (!/^\d+(\s*,\s*\d+)*$/.test(trimmed)) return null;
  const ids = trimmed
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 2_000_000_000);
  if (ids.length === 0 || ids.length > MAX_LISTMONK_LISTS) return null;
  return ids;
}

/**
 * Validate a provider config parsed from raw JSON (the stored KV value or
 * the action's assembled object). Throws CaptureForwardConfigError with a
 * human-readable message on anything invalid. Returns the normalized config.
 */
export function validateCaptureForwardConfig(
  provider: CaptureForwardProviderId,
  raw: unknown,
): CaptureForwardConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CaptureForwardConfigError("Forwarding config must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;

  if (provider === "webhook") {
    if (!isValidWebhookUrl(obj.url)) {
      throw new CaptureForwardConfigError(
        "Webhook URL must be a valid http(s) URL (max 2048 characters)",
      );
    }
    return { url: obj.url };
  }

  // listmonk
  if (!isValidWebhookUrl(obj.url)) {
    throw new CaptureForwardConfigError(
      "Listmonk API endpoint must be a valid http(s) URL (max 2048 characters)",
    );
  }
  if (typeof obj.username !== "string" || obj.username.trim() === "" || obj.username.length > 320) {
    throw new CaptureForwardConfigError("Listmonk API username is required");
  }
  if (typeof obj.apiKey !== "string" || obj.apiKey === "" || obj.apiKey.length > 500) {
    throw new CaptureForwardConfigError("Listmonk API key is required");
  }
  const listIds = parseListIds(obj.listIds);
  if (!listIds) {
    throw new CaptureForwardConfigError(
      "Listmonk list IDs must be comma-separated positive integers (max 20)",
    );
  }
  return {
    url: obj.url,
    username: obj.username.trim(),
    apiKey: obj.apiKey,
    listIds,
  };
}

/**
 * Parse the stored settings-KV pair into a usable config. Returns null when
 * unconfigured (empty provider) or INVALID (fail closed: a hand-edited KV
 * value must never forward anywhere) — the server caller logs invalid state.
 */
export function parseCaptureForwardKv(
  providerRaw: unknown,
  configRaw: unknown,
): CaptureForwardSettings | null {
  const provider = typeof providerRaw === "string" ? providerRaw.trim() : "";
  if (!isCaptureForwardProviderId(provider)) return null;
  if (typeof configRaw !== "string" || configRaw.trim() === "") return null;
  let raw: unknown;
  try {
    raw = JSON.parse(configRaw);
  } catch {
    return null;
  }
  try {
    return { provider, config: validateCaptureForwardConfig(provider, raw) };
  } catch {
    return null;
  }
}

/**
 * Generic-webhook forward payload: canonical JSON so any automation
 * endpoint (Zapier/Make/n8n/custom) can consume it. `confirmed` is always
 * false — respecting double opt-in means the RECEIVING provider owns the
 * opt-in decision; we carry the consent evidence so it can apply its own
 * policy.
 */
export function buildWebhookForwardBody(sub: ForwardSubscriberInput): string {
  return JSON.stringify({
    event: "subscriber.created",
    email: sub.email,
    source: sub.source,
    consent: {
      given: sub.consentText !== null,
      text: sub.consentText,
      at: sub.consentAt,
    },
    confirmed: false,
  });
}

/** Basic auth header for the Listmonk API (username + API token). */
export function listmonkAuthHeader(username: string, apiKey: string): string {
  return `Basic ${Buffer.from(`${username}:${apiKey}`).toString("base64")}`;
}

/**
 * Listmonk create-subscriber request. preconfirm_subscriptions is ALWAYS
 * false: Listmonk's list-level opt-in policy (double or single) decides the
 * subscription status — we never pre-confirm on the subscriber's behalf.
 */
export function buildListmonkForwardRequest(
  config: ListmonkForwardConfig,
  sub: ForwardSubscriberInput,
): { url: string; headers: Record<string, string>; body: string } {
  return {
    url: config.url,
    headers: {
      "Content-Type": "application/json",
      Authorization: listmonkAuthHeader(config.username, config.apiKey),
    },
    body: JSON.stringify({
      email: sub.email,
      lists: config.listIds,
      preconfirm_subscriptions: false,
    }),
  };
}

export interface CaptureForwardDeps {
  /** Structural fetch signature (Bun's fetch type carries extra props). */
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxAttempts?: number;
}

/** Route a subscriber forward to the configured provider. Never throws. */
export async function forwardSubscriberToProvider(
  settings: CaptureForwardSettings,
  sub: ForwardSubscriberInput,
  deps: CaptureForwardDeps,
): Promise<DeliveryOutcome> {
  const request =
    settings.provider === "listmonk"
      ? buildListmonkForwardRequest(settings.config as ListmonkForwardConfig, sub)
      : {
          url: (settings.config as WebhookForwardConfig).url,
          headers: { "Content-Type": "application/json" },
          body: buildWebhookForwardBody(sub),
        };
  const deliveryDeps: DeliveryDeps = {
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep ?? (async () => {}),
    ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
    ...(deps.maxAttempts !== undefined ? { maxAttempts: deps.maxAttempts } : {}),
  };
  return deliverWithRetries(request, deliveryDeps);
}
