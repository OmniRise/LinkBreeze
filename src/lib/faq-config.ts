/**
 * FAQ link items (expandable question/answer list).
 *
 * links.faq_config (JSON) holds an ordered list for links of type="faq":
 *   [{ q, a }]
 *
 * A FAQ card opens a dialog with one native <details> element per item —
 * no client JS, the browser owns the expand/collapse. Items carry no ids,
 * urls, slugs or time windows: there is nothing to address (no /go hop,
 * no per-item analytics), so the shape stays minimal on purpose.
 * - NULL column = not a FAQ / no items yet. The column is only written for
 *   type="faq" rows (encodeFaqConfigForStorage), so converting a link away
 *   from faq clears stale items.
 *
 * Pure module: no db imports, safe for client bundles and tests.
 */
import { z } from "zod";

/** Hard cap: 20 questions per FAQ (scrollable dialog sanity). */
export const FAQ_MAX_ITEMS = 20;

export interface FaqItem {
  /** Question — required (items with an empty question are dropped). */
  q: string;
  /** Answer — rendered as plain text inside the collapsed area. */
  a: string;
}

const rawItemSchema = z.object({
  q: z.string().max(200).optional().nullable(),
  a: z.string().max(2000).optional().nullable(),
});

/** Accepted wire shapes: JSON string (admin form / REST), array, or null. */
export const faqConfigInputSchema = z.union([
  z.string().max(60000),
  z.array(rawItemSchema),
  z.null(),
]);

/**
 * Defensive parse + canonicalize. Drops items without a question, trims
 * both fields, caps the list. Never throws: bad JSON / bad entries degrade
 * to an empty list (same philosophy as container/cta configs).
 */
export function normalizeFaqItems(input: unknown): FaqItem[] {
  let raw: unknown = input;
  if (typeof input === "string") {
    if (!input.trim()) return [];
    try {
      raw = JSON.parse(input);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];

  const out: FaqItem[] = [];
  for (const item of raw) {
    if (out.length >= FAQ_MAX_ITEMS) break;
    const parsed = rawItemSchema.safeParse(item);
    if (!parsed.success) continue;
    const q = (parsed.data.q ?? "").trim();
    if (!q) continue;
    out.push({ q, a: (parsed.data.a ?? "").trim() });
  }
  return out;
}

/** Canonical storage form; null when there is nothing to store. */
export function encodeFaqConfig(input: unknown): string | null {
  const items = normalizeFaqItems(input);
  return items.length ? JSON.stringify(items) : null;
}

/**
 * Storage form used by every write path: only faq-type links carry a
 * config. Anything else (or an empty list) collapses to NULL, so converting
 * a link away from faq never leaves stale items behind.
 */
export function encodeFaqConfigForStorage(
  input: unknown,
  type: string,
): string | null {
  if (type !== "faq") return null;
  return encodeFaqConfig(input);
}

/** Read the stored column (bad/legacy JSON degrades to an empty list). */
export function parseFaqConfig(value: string | null | undefined): FaqItem[] {
  if (!value) return [];
  return normalizeFaqItems(value);
}
