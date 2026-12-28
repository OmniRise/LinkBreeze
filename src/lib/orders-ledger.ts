/**
 * Orders ledger display helpers (#17) — PURE module: no @/db, no server-only
 * APIs. Money formatting knows that Stripe amounts are integer minor units
 * whose scale varies by currency (¥ has no decimals, most others two, a few
 * three) — Intl's resolved options supply the scale instead of a hardcoded
 * divisor table.
 */

export interface FormattedAmount {
  /** e.g. "$29.00", "¥1,200", "4.500 KWD" — never throws. */
  text: string;
}

const FALLBACK_SCALE = 100;

/**
 * Format a provider amount (minor units) + ISO currency code for the
 * admin ledger. Unknown/missing currency degrades to `<amount> <code>`.
 */
export function formatOrderAmount(
  amountTotal: number | null | undefined,
  currency: string | null | undefined,
): FormattedAmount {
  if (amountTotal === null || amountTotal === undefined) {
    return { text: "—" };
  }
  const code = (currency ?? "").trim().toUpperCase();
  if (!code) return { text: String(amountTotal) };
  // Intl happily invents formatting for well-formed but unknown codes
  // ("XYZ 1.23") — gate on the supported list so unknown codes degrade to
  // the honest raw display instead.
  let supported: readonly string[] | null = null;
  try {
    supported = Intl.supportedValuesOf("currency");
  } catch {
    supported = null; // runtime without the API — let Intl decide below.
  }
  if (supported && !supported.includes(code)) return { text: `${amountTotal} ${code}` };
  try {
    const fmt = new Intl.NumberFormat("en-US", { style: "currency", currency: code });
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
    const scale = Number.isFinite(digits) && digits >= 0 ? 10 ** digits : FALLBACK_SCALE;
    return { text: fmt.format(amountTotal / scale) };
  } catch {
    // Unsupported currency code — honest raw display.
    return { text: `${amountTotal} ${code}` };
  }
}

/** Map a ledger row's source column to a display label (English-only admin). */
export function orderSourceLabel(source: string): string {
  switch (source) {
    case "stripe":
      return "Stripe";
    default:
      return source;
  }
}
