import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { desc, inArray } from "drizzle-orm";
import { db } from "@/db";
import { blocks, orders } from "@/db/schema";
import { getSession } from "@/lib/auth";
import { STRIPE_WEBHOOK_SECRET_KEY } from "@/lib/stripe-webhook";
import { formatOrderAmount, orderSourceLabel } from "@/lib/orders-ledger";
import { getCapabilitiesForUser, getSetting } from "@/server/queries";
import { saveStripeWebhookSecretAction } from "@/server/actions/orders";

export const dynamic = "force-dynamic";

/** Ledger page size (newest first; the full history stays in the DB). */
const LEDGER_LIMIT = 200;

/** Shorten a provider session id for the ledger column (full id in the title). */
function shortId(id: string | null): string {
  if (!id) return "—";
  return id.length > 14 ? `…${id.slice(-10)}` : id;
}

/**
 * Orders admin page (#17, "Product block and orders"): the append-only
 * ledger written by the inbound Stripe webhook receiver, plus the setup
 * card for the operator's signing secret. Instance-admin gated.
 *
 * Server-rendered, no client JavaScript (plain server-action form for the
 * secret; feedback via ?saved=/?rerr= — the intake-forms admin contract).
 */
export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; rerr?: string }>;
}) {
  const { saved, rerr } = await searchParams;
  const session = await getSession();
  if (!session) redirect("/login");

  const { caps } = await getCapabilitiesForUser(session.userId);
  if (!caps.manageInstance) redirect("/dashboard");

  const t = await getTranslations("orders");
  const [rows, secret] = await Promise.all([
    db.select().from(orders).orderBy(desc(orders.receivedAt), desc(orders.id)).limit(LEDGER_LIMIT),
    getSetting(STRIPE_WEBHOOK_SECRET_KEY),
  ]);
  const secretSet = (secret ?? "").trim() !== "";

  // Resolve best-effort product references to their block titles (the
  // ledger row survives product deletion; a missing block shows "—").
  const productIds = [
    ...new Set(rows.map((r) => r.productBlockId).filter((id): id is number => id !== null)),
  ];
  const productTitles = new Map<number, string>();
  if (productIds.length > 0) {
    const productRows = await db
      .select({ id: blocks.id, contentJson: blocks.contentJson })
      .from(blocks)
      .where(inArray(blocks.id, productIds));
    for (const row of productRows) {
      let title: string | null = null;
      try {
        const parsed: unknown = row.contentJson ? JSON.parse(row.contentJson) : null;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const raw = (parsed as Record<string, unknown>).title;
          if (typeof raw === "string" && raw.trim() !== "") title = raw;
        }
      } catch {
        // Corrupt payload — the ledger still shows the order, just unmapped.
      }
      productTitles.set(row.id, title ?? `#${row.id}`);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t("title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>

      {/* Setup: the operator's Stripe webhook signing secret (settings KV)
          + the instance's receiver path. */}
      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-semibold tracking-tight">{t("setupTitle")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("setupHint")}</p>
        <p className="mt-2 text-sm">
          <span className="text-muted-foreground">{t("endpointLabel")}</span>{" "}
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">/api/webhooks/stripe</code>
        </p>
        <form action={saveStripeWebhookSecretAction} className="mt-3 flex flex-col gap-2">
          <label htmlFor="stripeWebhookSecret" className="text-sm font-medium">
            {t("secretLabel")}
          </label>
          <input
            id="stripeWebhookSecret"
            name="stripeWebhookSecret"
            type="password"
            autoComplete="off"
            placeholder={secretSet ? t("secretPlaceholderSet") : t("secretPlaceholder")}
            className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
          />
          <p className="text-xs text-muted-foreground">
            {secretSet ? t("secretSetHint") : t("secretMissingHint")}
          </p>
          <div>
            <button
              type="submit"
              className="rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-accent hover:text-accent-foreground"
            >
              {t("save")}
            </button>
          </div>
        </form>
      </section>

      {saved ? (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-sm text-emerald-600 dark:text-emerald-400">
          {t("secretSaved")}
        </p>
      ) : null}
      {rerr ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {String(rerr)}
        </p>
      ) : null}

      <section className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold tracking-tight">{t("ledgerTitle")}</h2>
          {rows.length > 0 ? (
            <span className="text-xs text-muted-foreground">{t("ledgerCount", { count: rows.length })}</span>
          ) : null}
        </div>

        {rows.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-8 text-center">
            <p className="text-sm font-medium">{t("empty")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t("emptyHint")}</p>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {rows.map((order) => {
              const productTitle =
                order.productBlockId !== null
                  ? (productTitles.get(order.productBlockId) ?? "—")
                  : null;
              return (
                <li
                  key={order.id}
                  className="flex flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2 text-sm"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="font-semibold">
                      {formatOrderAmount(order.amountTotal, order.currency).text}
                    </span>
                    <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
                      {order.paymentStatus ?? "—"}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {orderSourceLabel(order.source)} · {order.receivedAt}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    <span>{order.email ?? t("noEmail")}</span>
                    <span>
                      {productTitle
                        ? t("productRef", { product: productTitle })
                        : t("noProductRef")}
                    </span>
                    <span title={order.sessionId ?? undefined}>{shortId(order.sessionId)}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
