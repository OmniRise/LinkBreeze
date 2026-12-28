/**
 * Integration tests: the inbound Stripe webhook receiver (#17) against the
 * real DB — the full gate chain (secret configured -> signature verified ->
 * order event -> idempotent insert -> best-effort product mapping).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";
import "./integration-setup"; // temp DB, migrations, seed helpers
import { seedPage, db, schema } from "./integration-setup";
import { updateSetting } from "@/server/queries";
import { POST } from "@/app/api/webhooks/stripe/route";
import { STRIPE_WEBHOOK_SECRET_KEY } from "@/lib/stripe-webhook";

const SECRET = "whsec_integration_secret";

function sign(payload: string, timestamp: string): string {
  return createHmac("sha256", SECRET).update(`${timestamp}.${payload}`).digest("hex");
}

function makeRequest(raw: string, header: string | null): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (header !== null) headers.set("stripe-signature", header);
  return new NextRequest("http://localhost:3000/api/webhooks/stripe", {
    method: "POST",
    headers,
    body: raw,
  });
}

function signedRequest(event: Record<string, unknown>): NextRequest {
  const raw = JSON.stringify(event);
  const t = String(Math.floor(Date.now() / 1000));
  return makeRequest(raw, `t=${t},v1=${sign(raw, t)}`);
}

function completedSession(session: Record<string, unknown>, eventId = "evt_x"): Record<string, unknown> {
  return {
    id: eventId,
    type: "checkout.session.completed",
    data: { object: { id: "cs_1", payment_status: "paid", ...session } },
  };
}

beforeAll(async () => {
  seedPage();
});

describe("[integration] POST /api/webhooks/stripe", () => {
  it("refuses everything while no secret is configured (503)", async () => {
    const res = await POST(signedRequest(completedSession({})));
    expect(res.status).toBe(503);
    const rows = db.select().from(schema.orders).all();
    expect(rows).toHaveLength(0);
  });

  it("rejects a delivery without a signature header (400)", async () => {
    await updateSetting(STRIPE_WEBHOOK_SECRET_KEY, SECRET);
    const raw = JSON.stringify(completedSession({}));
    const res = await POST(makeRequest(raw, null));
    expect(res.status).toBe(400);
  });

  it("rejects a bad signature (400)", async () => {
    const raw = JSON.stringify(completedSession({}));
    const t = String(Math.floor(Date.now() / 1000));
    const forged = createHmac("sha256", "whsec_wrong").update(`${t}.${raw}`).digest("hex");
    const res = await POST(makeRequest(raw, `t=${t},v1=${forged}`));
    expect(res.status).toBe(400);
    expect(db.select().from(schema.orders).all()).toHaveLength(0);
  });

  it("acknowledges non-order events without recording (200, recorded:false)", async () => {
    const res = await POST(
      signedRequest({ id: "evt_nonorder", type: "checkout.session.expired", data: { object: {} } }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { received: boolean; recorded: boolean };
    expect(body.recorded).toBe(false);
  });

  it("records a paid checkout session with its fields", async () => {
    const res = await POST(
      signedRequest(
        completedSession(
          {
            amount_total: 2900,
            currency: "usd",
            payment_link: "plink_1",
            customer_details: { email: "buyer@example.com" },
          },
          "evt_first",
        ),
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { recorded: boolean };
    expect(body.recorded).toBe(true);
    const rows = db.select().from(schema.orders).all().filter((r) => r.eventId === "evt_first");
    expect(rows).toHaveLength(1);
    expect(rows[0].amountTotal).toBe(2900);
    expect(rows[0].currency).toBe("usd");
    expect(rows[0].paymentStatus).toBe("paid");
    expect(rows[0].email).toBe("buyer@example.com");
    expect(rows[0].sessionId).toBe("cs_1");
    expect(rows[0].source).toBe("stripe");
    expect(rows[0].payload).toContain("evt_first");
  });

  it("is idempotent on the event id (provider retries update nothing)", async () => {
    const event = completedSession({ amount_total: 500, currency: "eur" }, "evt_retry");
    const first = await POST(signedRequest(event));
    expect(((await first.json()) as { recorded: boolean }).recorded).toBe(true);
    const retry = await POST(signedRequest(event));
    expect(((await retry.json()) as { recorded: boolean }).recorded).toBe(false);
    expect(db.select().from(schema.orders).all().filter((r) => r.eventId === "evt_retry")).toHaveLength(1);
  });

  it("links a product reference only when it resolves to a product block", async () => {
    const product = await db
      .insert(schema.blocks)
      .values({
        pageId: 1,
        type: "product",
        contentJson: JSON.stringify({
          type: "product",
          title: "Sticker pack",
          description: null,
          url: "https://buy.stripe.com/test_x",
          icon: null,
          iconUrl: null,
          customIconUrl: null,
          iconMode: "auto",
          autoIcon: true,
          imageUrl: null,
          isHighlighted: false,
          cardStyle: "compact",
          popupText: null,
          ctaLabel: null,
          popupFooterSource: null,
          popupFooterText: null,
          ctaScheduleStart: null,
          ctaScheduleEnd: null,
          ctaConfig: null,
          abConfig: null,
          vcardConfig: null,
          calendarConfig: null,
          productConfig: '{"price":"$9.00"}',
        }),
        sectionId: null,
        orderIndex: 1,
        zone: "flow",
        isActive: true,
      })
      .returning()
      .get();

    const linked = await POST(
      signedRequest(
        completedSession({ metadata: { productBlockId: String(product.id) } }, "evt_linked"),
      ),
    );
    expect(((await linked.json()) as { recorded: boolean }).recorded).toBe(true);
    const linkedRow = db.select().from(schema.orders).all().find((r) => r.eventId === "evt_linked");
    expect(linkedRow!.productBlockId).toBe(product.id);

    // A reference to a nonexistent block stays unlinked (never dangling into
    // a wrong row) — and the order still records.
    const stray = await POST(
      signedRequest(completedSession({ metadata: { productBlockId: "999999" } }, "evt_stray")),
    );
    expect(((await stray.json()) as { recorded: boolean }).recorded).toBe(true);
    const strayRow = db.select().from(schema.orders).all().find((r) => r.eventId === "evt_stray");
    expect(strayRow!.productBlockId).toBeNull();
  });

  it("records async payment successes too", async () => {
    const res = await POST(
      signedRequest({
        id: "evt_async",
        type: "checkout.session.async_payment_succeeded",
        data: { object: { id: "cs_async", payment_status: "paid", amount_total: 1200, currency: "jpy" } },
      }),
    );
    expect(((await res.json()) as { recorded: boolean }).recorded).toBe(true);
    const row = db.select().from(schema.orders).all().find((r) => r.eventId === "evt_async");
    expect(row!.currency).toBe("jpy");
  });

  it("does not record unpaid sessions", async () => {
    const res = await POST(
      signedRequest(completedSession({ payment_status: "unpaid" }, "evt_unpaid")),
    );
    expect(((await res.json()) as { recorded: boolean }).recorded).toBe(false);
    expect(db.select().from(schema.orders).all().filter((r) => r.eventId === "evt_unpaid")).toHaveLength(0);
  });

  it("clearing the secret closes the endpoint again", async () => {
    await updateSetting(STRIPE_WEBHOOK_SECRET_KEY, "");
    const res = await POST(signedRequest(completedSession({}, "evt_after_clear")));
    expect(res.status).toBe(503);
    const count = db
      .select()
      .from(schema.orders)
      .all()
      .filter((r) => r.eventId === "evt_after_clear").length;
    expect(count).toBe(0);
    // Leave the secret set for any later test in this file.
    await updateSetting(STRIPE_WEBHOOK_SECRET_KEY, SECRET);
  });
});
