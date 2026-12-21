import { z } from "zod";
// Entry schemas + limits come from vcard-fields (leaf module) — importing
// them from vcard-link here creates a vcard-link -> wallet/vcard ->
// vcard-extra -> vcard-link cycle that breaks Turbopack evaluation.
import {
  VCARD_BLOCK_LIMITS,
  vcardLayoutSchema,
  sectionItemSchema,
  phoneEntrySchema,
  emailEntrySchema,
  addressEntrySchema,
  urlEntrySchema,
  socialEntrySchema,
  customSectionSchema,
  deriveSocialPlatform,
  socialEntryHasContent,
  type VcardLayoutEntry,
} from "@/lib/vcard-fields";

/**
 * Page-level vCard EXTRA rows (Settings -> Contact card, "+ add field").
 *
 * The existing vcard_* scalar columns on pages stay the standard rows —
 * vcard_extra carries only the rows the operator ADDS on top (labeled
 * phones, emails, addresses, urls, socials). Merged after the scalars by
 * pageToVCardInput, so the standard fields keep their exact 1.6.x card
 * output and extras append below them.
 *
 * Stored as JSON in pages.vcard_extra; versioned, parsed defensively —
 * malformed/tampered JSON degrades to NULL (no extras), never a crash.
 */

/**
 * v2 (vCard 2.2): ONE ordered layout (same model as the link config v4).
 * v1 (kind arrays + optional custom blocks) migrates on read.
 */
export const vcardExtraSchema = z.object({
  v: z.literal(2),
  layout: vcardLayoutSchema,
});

export type VCardExtra = z.infer<typeof vcardExtraSchema>;

const vcardExtraV1Schema = z.object({
  v: z.literal(1),
  phones: z.array(
    phoneEntrySchema.extend({ type: z.enum(["cell", "home", "work", "fax", "other"]).default("cell") }),
  ).max(VCARD_BLOCK_LIMITS.phone),
  emails: z.array(emailEntrySchema).max(VCARD_BLOCK_LIMITS.email),
  addresses: z.array(addressEntrySchema).max(VCARD_BLOCK_LIMITS.address),
  urls: z.array(urlEntrySchema).max(VCARD_BLOCK_LIMITS.url),
  socials: z.array(socialEntrySchema).max(VCARD_BLOCK_LIMITS.social),
  custom: z.array(customSectionSchema).max(12).optional(),
});

/** v1 -> v2: kind arrays + custom blocks fold into the layout list. */
function migrateExtraV1(c: z.infer<typeof vcardExtraV1Schema>): VCardExtra {
  const layout: VcardLayoutEntry[] = [
    ...c.phones.map((p) => ({ ...p, kind: "phone" as const })),
    ...c.emails.map((e) => ({ ...e, kind: "email" as const })),
    ...c.addresses.map((a) => ({ ...a, kind: "address" as const })),
    ...c.urls.map((u) => ({ ...u, kind: "url" as const })),
    ...c.socials.map((s) => ({ ...s, kind: "social" as const })),
    ...(c.custom ?? []).map((x) =>
      x.kind === "divider"
        ? { kind: "divider" as const, label: x.label ?? null }
        : { kind: "text" as const, title: x.title ?? null, body: x.body },
    ),
  ];
  return { v: 2, layout };
}

export function parseVCardExtra(raw: string | null | undefined): VCardExtra | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const v2 = vcardExtraSchema.safeParse(parsed);
    if (v2.success) return v2.data;
    const v1 = vcardExtraV1Schema.safeParse(parsed);
    return v1.success ? migrateExtraV1(v1.data) : null;
  } catch {
    return null;
  }
}

/** Build the canonical stored JSON from raw (untrusted) rows. */
export function encodeVCardExtra(fields: {
  layout?: VcardLayoutEntry[] | null;
}): string {
  const extra: VCardExtra = {
    v: 2,
    // per-entry sanitize: malformed rows drop individually (never throw).
    // Social rows fill an empty platform from their URL BEFORE the schema
    // check (the min(1) rule would silently delete them otherwise) and
    // carry content via url, not value — same contract as the link
    // config's sanitizeLayout.
    layout: ((fields.layout ?? []).slice(0, 40).map((e) => {
      const n = e as unknown as Record<string, unknown>;
      if (n.kind === "social") n.platform = deriveSocialPlatform(n);
      if (n.kind === "section" && Array.isArray(n.items)) {
        n.items = (n.items as unknown[]).map((it) => {
          const item = it as Record<string, unknown>;
          if (item.kind === "social") item.platform = deriveSocialPlatform(item);
          return item;
        });
      }
      for (const k of ["value", "label", "street", "city", "zip", "country", "note", "title", "body", "platform", "url"]) {
        if (typeof n[k] === "string") n[k] = (n[k] as string).trim();
      }
      return n;
    }).filter((e) => {
      if (!sectionItemSchema.safeParse(e).success) return false;
      const n = e as unknown as VcardLayoutEntry;
      if (n.kind === "section") {
        return (n as unknown as { items: unknown[] }).items.length > 0;
      }
      switch (n.kind) {
        case "text": return !!n.body.trim();
        case "divider": return true;
        case "address": return !!(n.street ?? "").trim() || !!(n.city ?? "").trim();
        case "social": return socialEntryHasContent(n);
        default: return !!(n as { value?: string }).value?.trim();
      }
    }) as VCardExtra["layout"]),
  };
  return JSON.stringify(extra);
}

/**
 * Normalize the settings form's `vcardExtra` JSON payload (untrusted
 * client strings) into the encode input shape — same defensive contract
 * as the link config payload. Malformed input degrades to null (= clear).
 */
export function parseVCardExtraPayload(
  raw: string | null | undefined,
): { layout: VcardLayoutEntry[] } | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  if (!Array.isArray(o.layout)) return null;
  return { layout: o.layout as VcardLayoutEntry[] };
}
