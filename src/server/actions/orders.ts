"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { demoGuard } from "@/lib/demo-guard";
import { requireInstanceAdmin } from "@/server/access";
import { updateSetting } from "@/server/queries";
import { STRIPE_WEBHOOK_SECRET_KEY } from "@/lib/stripe-webhook";

/**
 * Orders ledger setup (#17): save the operator's Stripe webhook signing
 * secret (settings KV, same posture as the SMTP credentials). An empty
 * value clears it — the receiver then answers 503 until a secret is set,
 * so clearing the field takes the intake endpoint offline immediately.
 */
export async function saveStripeWebhookSecretAction(formData: FormData): Promise<void> {
  if (demoGuard()) {
    redirect(`/orders?rerr=${encodeURIComponent("This demo does not accept changes.")}`);
  }
  const denied = await requireInstanceAdmin();
  if (denied) redirect(`/orders?rerr=${encodeURIComponent("Not allowed.")}`);

  const raw = formData.get("stripeWebhookSecret");
  const secret = typeof raw === "string" ? raw.trim() : "";
  // Budget: a Stripe whsec secret is ~60-120 chars; refuse obvious garbage
  // without being fussy about the exact shape (Stripe rotates prefixes).
  if (secret.length > 255) {
    redirect(`/orders?rerr=${encodeURIComponent("That secret is too long.")}`);
  }
  await updateSetting(STRIPE_WEBHOOK_SECRET_KEY, secret);
  revalidatePath("/orders");
  redirect("/orders?saved=1");
}
