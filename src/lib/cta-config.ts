/**
 * Multi-CTA popup buttons.
 *
 * links.cta_config (JSON) holds an ordered list of popup buttons:
 *   { id, label, url, row, scheduleStart, scheduleEnd, slug }
 *
 * - Index 0 is the PRIMARY button: its url is the link's own `url` column
 *   (null in the JSON), so the existing URL field stays the single source of
 *   truth. Entries 1..n carry their own url.
 * - `id` is the stable per-link identity: /go?b=<id> and the analytics
 *   cta_id address it, so reordering never retargets existing links.
 *   Legacy entries without an id get their position on read (index == id),
 *   so pre-feature ?b=<index> URLs keep addressing the same button.
 * - `slug` is an optional vanity alias (/go/<slug>), sharing the ONE /go
 *   namespace with link slugs.
 * - `row` groups buttons into visual rows (consecutive entries with the same
 *   row value share a row). Default 0 = one auto-packed row.
 * - Each button has its own optional time window (canonical UTC strings,
 *   same rules as every other schedule bound).
 * - NULL column = legacy single CTA (cta_label / cta_schedule_*), so old
 *   rows, old backups and old clients keep working unchanged.
 *
 * Pure module: no db imports, safe for client bundles and tests.
 */
import { z } from "zod";
import { isAllowedLinkUrl } from "@/lib/link-url";
import { normalizeSlug, slugError } from "@/lib/link-slug";
import { normalizeScheduleValue } from "@/lib/schedule";

/** Hard caps: 10 buttons total, 5 per row (tap-target sanity). */
export const CTA_MAX_BUTTONS = 10;
export const CTA_MAX_PER_ROW = 5;

export interface CtaButton {
  /** Stable per-link identity (/go?b=<id>, analytics cta_id). */
  id: number;
  label: string;
  /** null on index 0 = use the link's own url column. */
  url: string | null;
  row: number;
  scheduleStart: string | null;
  scheduleEnd: string | null;
  /** Optional vanity alias (/go/<slug>) - null = no custom ref. */
  slug: string | null;
}

const rawButtonSchema = z.object({
  id: z.coerce.number().int().min(0).optional().nullable(),
  label: z.string().max(80).optional().nullable(),
  url: z.string().max(2048).optional().nullable(),
  row: z.coerce.number().int().min(0).max(50).optional().nullable(),
  scheduleStart: z.string().optional().nullable(),
  scheduleEnd: z.string().optional().nullable(),
  slug: z.string().max(200).optional().nullable(),
});

/** Accepted wire shapes: JSON string (admin form / REST), array, or null. */
export const ctaConfigInputSchema = z.union([
  z.string().max(20000),
  z.array(rawButtonSchema),
  z.null(),
]);

/**
 * Defensive parse + canonicalize. Drops empty labels, trims urls, normalizes
 * every schedule bound, renumbers rows in first-appearance order and caps the
 * list. Never throws: bad JSON / bad entries degrade to an empty list.
 */
export function normalizeCtaButtons(input: unknown): CtaButton[] {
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

  const out: Array<Omit<CtaButton, "id"> & { id: number | null }> = [];
  const rowOrder: number[] = [];
  for (const item of raw) {
    if (out.length >= CTA_MAX_BUTTONS) break;
    const parsed = rawButtonSchema.safeParse(item);
    if (!parsed.success) continue;
    const label = (parsed.data.label ?? "").trim();
    if (!label) continue;
    const rawRow = Math.max(0, parsed.data.row ?? 0);
    let row = rowOrder.indexOf(rawRow);
    if (row === -1) {
      row = rowOrder.length;
      rowOrder.push(rawRow);
    }
    out.push({
      id:
        typeof parsed.data.id === "number" && Number.isInteger(parsed.data.id)
          ? parsed.data.id
          : null,
      label,
      url: (parsed.data.url ?? "").trim() || null,
      row,
      scheduleStart: normalizeScheduleValue(parsed.data.scheduleStart ?? null),
      scheduleEnd: normalizeScheduleValue(parsed.data.scheduleEnd ?? null),
      slug: normalizeSlug(parsed.data.slug ?? "") || null,
    });
  }

  // Stable ids: keep the first valid unique one per entry, fill the rest
  // with max+1. A legacy list (no ids) becomes 0..n-1 = its indexes, so old
  // ?b=<index> URLs still address the same button.
  const used = new Set<number>();
  for (const b of out) {
    if (b.id !== null && !used.has(b.id)) used.add(b.id);
    else b.id = null;
  }
  let next = used.size ? Math.max(...used) + 1 : 0;
  for (const b of out) {
    if (b.id === null) {
      b.id = next;
      used.add(next);
      next += 1;
    }
  }
  return out as CtaButton[];
}

/** Canonical storage form; null when there is nothing to store. */
export function encodeCtaConfig(input: unknown): string | null {
  const buttons = normalizeCtaButtons(input);
  return buttons.length ? JSON.stringify(buttons) : null;
}

/**
 * Storage form used by every write path: a single button without a slug fits
 * the legacy columns (cta_config = NULL), everything else is JSON.
 */
export function encodeCtaConfigForStorage(input: unknown): string | null {
  const buttons = normalizeCtaButtons(input);
  if (!buttons.length) return null;
  if (buttons.length === 1 && !buttons[0].slug) return null;
  return JSON.stringify(buttons);
}

/** Read the stored column (bad/legacy JSON degrades to an empty list). */
export function parseCtaConfig(value: string | null | undefined): CtaButton[] {
  if (!value) return [];
  return normalizeCtaButtons(value);
}

/**
 * The /go ref a button rides: its vanity slug, else the link ref with the
 * stable button id (?b=<id>).
 */
export function ctaButtonHref(linkRef: string | number, button: CtaButton): string {
  return button.slug ? `/go/${button.slug}` : `/go/${linkRef}?b=${button.id}`;
}

/**
 * The effective target of a button: its own url, falling back to the link's
 * url for index 0 (legacy single-CTA rows carry no url in the JSON).
 */
export function ctaButtonTarget(
  linkUrl: string,
  button: CtaButton,
  index: number,
): string {
  const own = (button.url ?? "").trim();
  if (own) return own;
  return index === 0 ? linkUrl.trim() : "";
}

/**
 * Cross-field validation shared by the admin action and REST v1: every
 * button needs an allowed http(s) target and no row may exceed the per-row
 * cap. Returns a human-readable error or null.
 */
export function validateCtaButtons(buttons: CtaButton[], linkUrl: string): string | null {
  if (buttons.length > CTA_MAX_BUTTONS) return `At most ${CTA_MAX_BUTTONS} CTA buttons`;
  let previousRow: number | null = null;
  let rowCount = 0;
  const seenSlugs = new Set<string>();
  for (let i = 0; i < buttons.length; i += 1) {
    const button = buttons[i];
    if (button.slug) {
      if (slugError(button.slug)) return `CTA button ${i + 1}: invalid slug`;
      if (seenSlugs.has(button.slug)) return `CTA button ${i + 1}: duplicate slug`;
      seenSlugs.add(button.slug);
    }
    if (button.row !== previousRow) {
      previousRow = button.row;
      rowCount = 0;
    }
    rowCount += 1;
    if (rowCount > CTA_MAX_PER_ROW) {
      return `At most ${CTA_MAX_PER_ROW} buttons per row`;
    }
    const target = ctaButtonTarget(linkUrl, button, i);
    if (!target || !isAllowedLinkUrl("url", target)) {
      return `CTA button ${i + 1}: a valid http(s) URL is required`;
    }
  }
  return null;
}
