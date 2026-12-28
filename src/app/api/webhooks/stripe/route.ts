import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { blocks, orders } from "@/db/schema";
import { getSetting } from "@/server/queries";
import {
  STRIPE_WEBHOOK_SECRET_KEY,
  extractOrderFromEvent,
  parseStripeEvent,
  verifyStripeSignature,
} from "@/lib/stripe-webhook";

export const dynamic = "force-dynamic";

/** Hard body cap — checkout-session events are a few KB; anything bigger is abuse. */
const MAX_PAYLOAD_BYTES = 256 * 1024;

/**
 * Inbound Stripe webhook receiver (#17, "Product block and orders"): the
 * orders ledger's only writer. Every request is verified against the
 * operator's signing secret (settings KV — the BYO-keys posture the
 * roadmap names) before anything touches the database; an unconfigured
 * instance accepts nothing (503), so unsigned garbage can never mint
 * orders. Append-only + idempotent: the event id's UNIQUE index turns
 * provider retries into a no-op.
 *
 * This is a PUBLIC ingest endpoint (Stripe's servers post it — no admin
 * session, no CSRF), the same class as the intake-form receiver; the
 * signature check is the gate, so no rate limit rides in front of it
 * (a rate limit would only fight legitimate Stripe retry storms).
 */
export async function POST(request: NextRequest) {
  const secret = (await getSetting(STRIPE_WEBHOOK_SECRET_KEY))?.trim() ?? "";
  if (!secret) {
    return new Response("Stripe webhook not configured on this instance.", {
      status: 503,
      headers: { "content-type": "text/plain" },
    });
  }

  const signatureHeader = request.headers.get("stripe-signature");
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_PAYLOAD_BYTES) {
    return new Response("Payload too large.", {
      status: 413,
      headers: { "content-type": "text/plain" },
    });
  }
  const raw = await request.text();
  if (raw.length > MAX_PAYLOAD_BYTES) {
    return new Response("Payload too large.", {
      status: 413,
      headers: { "content-type": "text/plain" },
    });
  }

  const verification = verifyStripeSignature(raw, signatureHeader, secret);
  if (!verification.ok) {
    return new Response(`Signature verification failed (${verification.reason}).`, {
      status: 400,
      headers: { "content-type": "text/plain" },
    });
  }

  const event = parseStripeEvent(raw);
  if (!event) {
    return new Response("Unrecognized event payload.", {
      status: 400,
      headers: { "content-type": "text/plain" },
    });
  }

  const order = extractOrderFromEvent(event);
  if (!order) {
    // Verified and understood, but not an order (expiry, failure,
    // payment_intent lifecycle, ...) — acknowledge so Stripe stops retrying.
    return Response.json({ received: true, recorded: false });
  }

  // Best-effort product mapping: only accept a reference that resolves to
  // an actual product block on this instance (a stale or foreign id stays
  // unlinked rather than pointing at the wrong block).
  let productBlockId: number | null = null;
  if (order.productBlockId !== null) {
    const rows = await db
      .select({ id: blocks.id })
      .from(blocks)
      .where(and(eq(blocks.id, order.productBlockId), eq(blocks.type, "product")))
      .limit(1);
    productBlockId = rows[0]?.id ?? null;
  }

  // Cap the stored audit payload — a verified event is trusted-ish but the
  // ledger row should never balloon the DB.
  const payload = raw.length > 64 * 1024 ? raw.slice(0, 64 * 1024) : raw;

  const inserted = await db
    .insert(orders)
    .values({
      source: "stripe",
      eventId: order.eventId,
      sessionId: order.sessionId,
      paymentLinkId: order.paymentLinkId,
      productBlockId,
      amountTotal: order.amountTotal,
      currency: order.currency,
      paymentStatus: order.paymentStatus,
      email: order.email,
      payload,
    })
    .onConflictDoNothing({ target: orders.eventId })
    .returning({ id: orders.id });

  return Response.json({ received: true, recorded: inserted.length > 0 });
}
