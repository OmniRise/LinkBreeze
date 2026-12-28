/**
 * Unit tests: Stripe webhook receiver core (#17) — signature verification
 * against the documented v1 HMAC scheme, defensive event parsing, and the
 * order extraction rules (paid checkout sessions only).
 *
 * Signatures here are generated with the same HMAC the verifier uses —
 * that is exactly how Stripe computes them (HMAC-SHA256 of
 * `${timestamp}.${payload}` with the signing secret).
 */
import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import {
  extractOrderFromEvent,
  parseStripeEvent,
  verifyStripeSignature,
  type StripeEvent,
} from "@/lib/stripe-webhook";

const SECRET = "whsec_test_secret_0123456789abcdef";

function sign(payload: string, timestamp: string, secret = SECRET): string {
  return createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
}

function signedHeader(payload: string, timestamp: number, secret = SECRET): string {
  const t = String(timestamp);
  return `t=${t},v1=${sign(payload, t, secret)}`;
}

const NOW_MS = 1_800_000_000_000; // fixed clock for tolerance tests

describe("verifyStripeSignature", () => {
  const payload = '{"id":"evt_1","type":"checkout.session.completed"}';

  it("accepts a correctly signed delivery", () => {
    const header = signedHeader(payload, Math.floor(NOW_MS / 1000));
    expect(verifyStripeSignature(payload, header, SECRET, { nowMs: NOW_MS })).toEqual({ ok: true });
  });

  it("accepts any listed v1 signature (rotation)", () => {
    const t = String(Math.floor(NOW_MS / 1000));
    const staleSig = sign(payload, t, "whsec_old");
    const freshSig = sign(payload, t);
    const header = `t=${t},v1=${staleSig},v1=${freshSig}`;
    expect(verifyStripeSignature(payload, header, SECRET, { nowMs: NOW_MS })).toEqual({ ok: true });
  });

  it("rejects a signature computed with the wrong secret", () => {
    const header = signedHeader(payload, Math.floor(NOW_MS / 1000), "whsec_other");
    const result = verifyStripeSignature(payload, header, SECRET, { nowMs: NOW_MS });
    expect(result).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a tampered payload", () => {
    const header = signedHeader(payload, Math.floor(NOW_MS / 1000));
    const result = verifyStripeSignature(
      payload.replace("evt_1", "evt_999"),
      header,
      SECRET,
      { nowMs: NOW_MS },
    );
    expect(result).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects deliveries outside the replay window", () => {
    const oldTs = Math.floor(NOW_MS / 1000) - 3600; // one hour stale
    const header = signedHeader(payload, oldTs);
    expect(verifyStripeSignature(payload, header, SECRET, { nowMs: NOW_MS })).toEqual({
      ok: false,
      reason: "bad_timestamp",
    });
    // Within tolerance still passes.
    const nearTs = Math.floor(NOW_MS / 1000) - 120;
    expect(
      verifyStripeSignature(payload, signedHeader(payload, nearTs), SECRET, { nowMs: NOW_MS }),
    ).toEqual({ ok: true });
  });

  it("rejects missing, empty, and malformed headers", () => {
    expect(verifyStripeSignature(payload, null, SECRET)).toEqual({
      ok: false,
      reason: "missing_header",
    });
    expect(verifyStripeSignature(payload, "", SECRET)).toEqual({
      ok: false,
      reason: "missing_header",
    });
    expect(verifyStripeSignature(payload, "not-a-signature", SECRET)).toEqual({
      ok: false,
      reason: "malformed_header",
    });
    expect(verifyStripeSignature(payload, `t=${Math.floor(NOW_MS / 1000)}`, SECRET)).toEqual({
      ok: false,
      reason: "malformed_header",
    });
    expect(verifyStripeSignature(payload, `v1=${"a".repeat(64)}`, SECRET)).toEqual({
      ok: false,
      reason: "malformed_header",
    });
    expect(
      verifyStripeSignature(payload, `t=12x3,v1=${"a".repeat(64)}`, SECRET),
    ).toEqual({ ok: false, reason: "bad_timestamp" });
  });
});

describe("parseStripeEvent", () => {
  it("parses a checkout session event", () => {
    const raw = JSON.stringify({
      id: "evt_1",
      type: "checkout.session.completed",
      data: { object: { id: "cs_1", payment_status: "paid" } },
    });
    const event = parseStripeEvent(raw);
    expect(event).not.toBeNull();
    expect(event!.id).toBe("evt_1");
    expect(event!.type).toBe("checkout.session.completed");
    expect(event!.data.object.id).toBe("cs_1");
  });

  it("returns null for junk", () => {
    expect(parseStripeEvent("nope")).toBeNull();
    expect(parseStripeEvent("[]")).toBeNull();
    expect(parseStripeEvent(JSON.stringify({ id: "evt_1" }))).toBeNull();
    expect(parseStripeEvent(JSON.stringify({ id: "evt_1", type: "x" }))).toBeNull();
    expect(
      parseStripeEvent(JSON.stringify({ id: "evt_1", type: "x", data: {} })),
    ).toBeNull();
    expect(
      parseStripeEvent(JSON.stringify({ id: "evt_1", type: "x", data: { object: 5 } })),
    ).toBeNull();
  });
});

describe("extractOrderFromEvent", () => {
  const baseSession = {
    id: "cs_test_1",
    payment_status: "paid",
    amount_total: 2900,
    currency: "USD",
    payment_link: "plink_1",
    customer_details: { email: "  buyer@example.com  " },
  };

  function completedEvent(session: Record<string, unknown>): StripeEvent {
    return {
      id: "evt_order",
      type: "checkout.session.completed",
      data: { object: session },
    };
  }

  it("extracts a paid checkout session", () => {
    const order = extractOrderFromEvent(
      completedEvent({ ...baseSession, metadata: { productBlockId: "42" } }),
    );
    expect(order).toEqual({
      eventId: "evt_order",
      sessionId: "cs_test_1",
      paymentLinkId: "plink_1",
      amountTotal: 2900,
      currency: "usd",
      paymentStatus: "paid",
      email: "buyer@example.com",
      productBlockId: 42,
    });
  });

  it("falls back to client_reference_id for the product mapping", () => {
    const order = extractOrderFromEvent(completedEvent({ ...baseSession }));
    expect(order!.productBlockId).toBeNull();
    const withRef = extractOrderFromEvent(
      completedEvent({ ...baseSession, client_reference_id: "7" }),
    );
    expect(withRef!.productBlockId).toBe(7);
  });

  it("ignores unpaid and non-order events", () => {
    expect(
      extractOrderFromEvent(completedEvent({ ...baseSession, payment_status: "unpaid" })),
    ).toBeNull();
    expect(
      extractOrderFromEvent({
        id: "evt_2",
        type: "checkout.session.expired",
        data: { object: { ...baseSession } },
      }),
    ).toBeNull();
    expect(
      extractOrderFromEvent({
        id: "evt_3",
        type: "payment_intent.succeeded",
        data: { object: { ...baseSession } },
      }),
    ).toBeNull();
  });

  it("accepts zero-amount sessions (no_payment_required) and async success", () => {
    const zero = extractOrderFromEvent(
      completedEvent({ ...baseSession, payment_status: "no_payment_required", amount_total: 0 }),
    );
    expect(zero).not.toBeNull();
    expect(zero!.amountTotal).toBe(0);
    const asyncPaid = extractOrderFromEvent({
      id: "evt_4",
      type: "checkout.session.async_payment_succeeded",
      data: { object: baseSession },
    });
    expect(asyncPaid).not.toBeNull();
  });

  it("caps a runaway email and ignores a garbage product reference", () => {
    const order = extractOrderFromEvent(
      completedEvent({
        ...baseSession,
        customer_details: { email: `x`.repeat(500) + "@example.com" },
        metadata: { productBlockId: "drop-table" },
      }),
    );
    expect(order!.email).toHaveLength(320);
    expect(order!.productBlockId).toBeNull();
  });
});
