/**
 * Product block (roadmap #17, "Product block and orders") — pure codec for
 * the product card's config. The lifted `product` link kind stores its
 * display price as canonical JSON in the link's `productConfig` column
 * (same canonical-JSON-in-a-TEXT-column pattern as calendarConfig/
 * vcardConfig/feedConfig); image, description and the payment URL ride the
 * existing imageUrl / description / url columns.
 *
 * This module is PURE: no `server-only`, no db imports. The admin link
 * dialog imports the codec for edit-state initialization; the renderer is
 * the server component in components/public/ProductCardElement.tsx.
 *
 * Price posture: a free-text display string ("$29", "€19.99 / mo"). The
 * authoritative price lives in the operator's Stripe payment link / Gumroad
 * product — this block never computes or formats money, it only shows what
 * the operator typed, so the two can never disagree silently.
 */

export interface ProductCardConfig {
  price: string;
}

export const PRODUCT_PRICE_MAX = 40;
export const PRODUCT_PRICE_DEFAULT = "";

/** Coerce any partial config into a valid one (never throws). */
export function sanitizeProductCardConfig(
  input: Partial<ProductCardConfig> | null | undefined,
): ProductCardConfig {
  const raw = typeof input?.price === "string" ? input.price : "";
  return { price: raw.trim().slice(0, PRODUCT_PRICE_MAX) };
}

/**
 * Canonical storage encoding for the link's `productConfig`.
 * An empty price encodes as an empty string (a product may legitimately
 * show no price — the renderer hides the line).
 */
export function encodeProductLinkConfig(
  input: Partial<ProductCardConfig> | null | undefined,
): string {
  const c = sanitizeProductCardConfig(input);
  return JSON.stringify({ price: c.price });
}

/** Defensive parse: null for missing/corrupt configs — callers apply defaults. */
export function parseProductLinkConfig(
  raw: string | null | undefined,
): ProductCardConfig | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    return sanitizeProductCardConfig({
      price: typeof record.price === "string" ? record.price : undefined,
    });
  } catch {
    return null;
  }
}
