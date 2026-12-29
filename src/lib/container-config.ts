/**
 * Container link items ("buttons inside a button").
 *
 * links.container_config (JSON) holds an ordered list of items for links of
 * type="container":
 *   { id, label, url, scheduleStart, scheduleEnd, slug }
 *
 * Unlike cta_config, EVERY item carries its own url — a container card opens
 * a dialog instead of navigating, so there is no link-url fallback and no
 * row grouping (v1 renders one full-width button per item).
 * - `id` is the stable per-link identity: /go/<linkRef>?c=<id> and the
 *   analytics cta_id address it, so reordering never retargets clicks.
 * - `slug` is an optional vanity alias (/go/<slug>), sharing the ONE /go
 *   namespace with link and CTA slugs.
 * - Each item has its own optional time window (canonical UTC strings,
 *   same rules as every other schedule bound).
 * - NULL column = not a container / no items yet. The column is only
 *   written for type="container" rows (encodeContainerConfigForStorage),
 *   so converting a link away from container clears stale items.
 *
 * Pure module: no db imports, safe for client bundles and tests.
 */
import { z } from "zod";
import { isAllowedLinkUrl } from "@/lib/link-url";
import { normalizeSlug, slugError } from "@/lib/link-slug";
import { normalizeScheduleValue } from "@/lib/schedule";

/** Hard cap: 20 buttons per container (scrollable dialog sanity). */
export const CONTAINER_MAX_ITEMS = 20;

export interface ContainerItem {
  /** Stable per-link identity (/go?c=<id>, analytics cta_id). */
  id: number;
  label: string;
  url: string;
  scheduleStart: string | null;
  scheduleEnd: string | null;
  /** Optional vanity alias (/go/<slug>) - null = no custom ref. */
  slug: string | null;
}

const rawItemSchema = z.object({
  id: z.coerce.number().int().min(0).optional().nullable(),
  label: z.string().max(80).optional().nullable(),
  url: z.string().max(2048).optional().nullable(),
  scheduleStart: z.string().optional().nullable(),
  scheduleEnd: z.string().optional().nullable(),
  slug: z.string().max(200).optional().nullable(),
});

/** Accepted wire shapes: JSON string (admin form / REST), array, or null. */
export const containerConfigInputSchema = z.union([
  z.string().max(30000),
  z.array(rawItemSchema),
  z.null(),
]);

/**
 * Defensive parse + canonicalize. Drops empty labels, trims urls, normalizes
 * every schedule bound. Never throws: bad JSON / bad entries degrade to an
 * empty list.
 */
export function normalizeContainerItems(input: unknown): ContainerItem[] {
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

  const out: Array<Omit<ContainerItem, "id"> & { id: number | null }> = [];
  for (const item of raw) {
    if (out.length >= CONTAINER_MAX_ITEMS) break;
    const parsed = rawItemSchema.safeParse(item);
    if (!parsed.success) continue;
    const label = (parsed.data.label ?? "").trim();
    if (!label) continue;
    out.push({
      id:
        typeof parsed.data.id === "number" && Number.isInteger(parsed.data.id)
          ? parsed.data.id
          : null,
      label,
      url: (parsed.data.url ?? "").trim(),
      scheduleStart: normalizeScheduleValue(parsed.data.scheduleStart ?? null),
      scheduleEnd: normalizeScheduleValue(parsed.data.scheduleEnd ?? null),
      slug: normalizeSlug(parsed.data.slug ?? "") || null,
    });
  }

  // Stable ids: keep the first valid unique one per entry, fill the rest
  // with max+1. A legacy list (no ids) becomes 0..n-1 = its indexes.
  const used = new Set<number>();
  for (const item of out) {
    if (item.id !== null && !used.has(item.id)) used.add(item.id);
    else item.id = null;
  }
  let next = used.size ? Math.max(...used) + 1 : 0;
  for (const item of out) {
    if (item.id === null) {
      item.id = next;
      used.add(next);
      next += 1;
    }
  }
  return out as ContainerItem[];
}

/** Canonical storage form; null when there is nothing to store. */
export function encodeContainerConfig(input: unknown): string | null {
  const items = normalizeContainerItems(input);
  return items.length ? JSON.stringify(items) : null;
}

/**
 * Storage form used by every write path: only container-type links carry a
 * config. Anything else (or an empty list) collapses to NULL, so converting
 * a link away from container never leaves stale items behind.
 */
export function encodeContainerConfigForStorage(
  input: unknown,
  type: string,
): string | null {
  if (type !== "container") return null;
  return encodeContainerConfig(input);
}

/** Read the stored column (bad/legacy JSON degrades to an empty list). */
export function parseContainerConfig(
  value: string | null | undefined,
): ContainerItem[] {
  if (!value) return [];
  return normalizeContainerItems(value);
}

/**
 * The /go ref an item rides: its vanity slug, else the link ref with the
 * stable item id (?c=<id>). Distinct from the CTA ?b=<id> param so a
 * container link and a popup link can never address each other's buttons.
 */
export function containerItemHref(linkRef: string | number, item: ContainerItem): string {
  return item.slug ? `/go/${item.slug}` : `/go/${linkRef}?c=${item.id}`;
}

/**
 * Cross-field validation shared by the admin action and REST v1: every item
 * needs an allowed http(s) target of its own (no fallback) and slugs stay
 * unique within the list. Returns a human-readable error or null.
 */
export function validateContainerItems(items: ContainerItem[]): string | null {
  if (items.length > CONTAINER_MAX_ITEMS) {
    return `At most ${CONTAINER_MAX_ITEMS} buttons per container`;
  }
  const seenSlugs = new Set<string>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.slug) {
      if (slugError(item.slug)) return `Button ${i + 1}: invalid slug`;
      if (seenSlugs.has(item.slug)) return `Button ${i + 1}: duplicate slug`;
      seenSlugs.add(item.slug);
    }
    if (!item.url || !isAllowedLinkUrl("url", item.url)) {
      return `Button ${i + 1}: a valid http(s) URL is required`;
    }
  }
  return null;
}
