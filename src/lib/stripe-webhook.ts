/**
 * Stripe webhook receiver core (roadmap #17, "Product block and orders") —
 * signature verification + checkout-session extraction for the inbound
 * /api/webhooks/stripe endpoint. The orders ledger is append-only and
 * idempotent on the provider event id.
 *
 * Signature verification is hand-rolled against Stripe's documented v1
 * scheme (HMAC-SHA256 over `${timestamp}.${payload}`, compared in constant
 * time against every v1 entry in the Stripe-Signature header, with a
 * replay window) — no stripe SDK dependency, matching the repo's
 * zero-new-dependency posture. The operator brings their own signing
 * secret (whsec_...) from the Stripe dashboard; it lives in the settings
 * KV like the SMTP credentials.
 *
 * This module is PURE logic (node:crypto only): the route handler does the
 * settings lookup and the DB write; unit tests drive these functions
 * directly with locally-generated signatures.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/** Settings KV key carrying the operator's Stripe webhook signing secret. */
export const STRIPE_WEBHOOK_SECRET_KEY = "stripeWebhookSecret";

/** Replay window for the timestamp check (Stripe SDK default: 5 minutes). */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

export type SignatureFailure =
  | "missing_header"
  | "malformed_header"
  | "bad_timestamp"
  | "signature_mismatch";

export type SignatureResult =
  | { ok: true }
  | { ok: false; reason: SignatureFailure };

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

/**
 * Verify a Stripe-Signature header against a raw payload body.
 * Header format: `t=<unix_seconds>,v1=<hex_sig>[,v1=<hex_sig2>...]`
 * (live signatures rotate, so ANY listed v1 may match).
 */
export function verifyStripeSignature(
  payload: string,
  header: string | null | undefined,
  secret: string,
  options: { toleranceSeconds?: number; nowMs?: number } = {},
): SignatureResult {
  if (!header || header.trim() === "") return { ok: false, reason: "missing_header" };
  if (!secret) return { ok: false, reason: "signature_mismatch" };

  let timestamp: string | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) return { ok: false, reason: "malformed_header" };
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === "t") {
      timestamp = value;
    } else if (key === "v1" && value !== "") {
      signatures.push(value);
    }
    // Unknown keys (e.g. future schemes, hoist hints) are ignored, mirroring
    // the official libraries.
  }
  if (timestamp === null || signatures.length === 0) {
    return { ok: false, reason: "malformed_header" };
  }
  if (!/^\d+$/.test(timestamp)) return { ok: false, reason: "bad_timestamp" };

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");

  let matched = false;
  for (const sig of signatures) {
    if (constantTimeHexEqual(sig, expected)) {
      matched = true;
      break;
    }
  }
  if (!matched) return { ok: false, reason: "signature_mismatch" };

  const tolerance = options.toleranceSeconds ?? STRIPE_SIGNATURE_TOLERANCE_SECONDS;
  const ageMs = Math.abs((options.nowMs ?? Date.now()) - Number(timestamp) * 1000);
  if (ageMs > tolerance * 1000) return { ok: false, reason: "bad_timestamp" };
  return { ok: true };
}

// ─── Event extraction ────────────────────────────────────────────────────────

/** The checkout-session events that constitute a completed order. */
export const ORDER_EVENT_TYPES = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
] as const;

export interface StripeEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

/** Defensive parse of the raw webhook body into the shape we consume. */
export function parseStripeEvent(payload: string): StripeEvent | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : null;
    const type = typeof record.type === "string" ? record.type : null;
    if (!id || !type) return null;
    const data = record.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const object = (data as Record<string, unknown>).object;
    if (!object || typeof object !== "object" || Array.isArray(object)) return null;
    return { id, type, data: { object: object as Record<string, unknown> } };
  } catch {
    return null;
  }
}

export interface ExtractedOrder {
  eventId: string;
  sessionId: string | null;
  paymentLinkId: string | null;
  /** Stripe amount_total: integer minor units of `currency`. */
  amountTotal: number | null;
  currency: string | null;
  paymentStatus: string | null;
  email: string | null;
  /**
   * Best-effort product mapping: the operator may set `productBlockId` in
   * the payment link's metadata (or the checkout session's
   * client_reference_id) to a product block id on this instance. The route
   * validates the reference before storing it.
   */
  productBlockId: number | null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * Reduce a verified event to an order row's interesting fields.
 * Returns null for every event that is not a paid checkout session
 * (expiries, failures, payment_intent events, ...) — the ledger records
 * orders, not checkout traffic.
 */
export function extractOrderFromEvent(event: StripeEvent): ExtractedOrder | null {
  if (!(ORDER_EVENT_TYPES as readonly string[]).includes(event.type)) return null;
  const session = event.data.object;
  const paymentStatus = nonEmptyString(session.payment_status);
  // A completed session that never got paid (no_payment_required holds for
  // zero-amount sessions — a real order too) is not an order.
  if (paymentStatus !== "paid" && paymentStatus !== "no_payment_required") return null;

  const amountRaw = session.amount_total;
  const amountTotal = typeof amountRaw === "number" && Number.isFinite(amountRaw)
    ? Math.trunc(amountRaw)
    : null;

  const currencyRaw = nonEmptyString(session.currency);
  const currency = currencyRaw ? currencyRaw.toLowerCase().slice(0, 10) : null;

  const customerDetails = session.customer_details;
  const email =
    (customerDetails && typeof customerDetails === "object" && !Array.isArray(customerDetails)
      ? nonEmptyString((customerDetails as Record<string, unknown>).email)
      : null) ?? nonEmptyString(session.customer_email);

  const metadata = session.metadata;
  const metaRef =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? nonEmptyString((metadata as Record<string, unknown>).productBlockId)
      : null;
  const refRaw = metaRef ?? nonEmptyString(session.client_reference_id);
  const refNum = refRaw !== null && /^\d{1,12}$/.test(refRaw) ? Number(refRaw) : null;

  return {
    eventId: event.id,
    sessionId: nonEmptyString(session.id),
    paymentLinkId: nonEmptyString(session.payment_link),
    amountTotal,
    currency,
    paymentStatus,
    email: email === null ? null : email.slice(0, 320),
    productBlockId: refNum,
  };
}
