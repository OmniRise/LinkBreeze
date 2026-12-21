/**
 * Block selection for vCard downloads ("speichern was ich will").
 *
 * A `fields` value is a comma-separated list of block tokens, 1-based:
 *   phone.1, phone.2, email.1, address.2, url.1, social.3, birthday, note
 *
 * Semantics (shared by the public modal, the QR builder and tests):
 * - null / "" / missing param  -> null = full card, no filtering
 * - any INVALID token          -> null = full card (never a partial leak
 *                                 from a malformed query string)
 * - valid tokens only          -> Set of tokens; the builder keeps only the
 *                                 selected blocks (identity fields like FN,
 *                                 ORG, PHOTO and the page URL always stay)
 *
 * Pure module — no DB, no request objects.
 */

export type VCardBlockKind =
  | "phone"
  | "email"
  | "address"
  | "url"
  | "social"
  | "birthday"
  | "note";

const TOKEN_RE = /^(phone|email|address|url|social)\.([1-9][0-9]?)$|^(birthday|note)$/;

/**
 * Shared zod entry schemas + limits (v2 config AND page extras).
 *
 * These live here — the ONE module nothing else imports — because
 * vcard-link / vcard-extra / wallet-vcard all need them and a circular
 * import between those three breaks Turbopack's module evaluation (TDZ
 * on the first access). Pure leaves only.
 */
export const VCARD_BLOCK_LIMITS = {
  phone: 10,
  email: 10,
  address: 10,
  url: 10,
  social: 20,
} as const;

import { z } from "zod";
import { detectPlatform, getPlatformLabel } from "@/lib/social-icons";

const labelSchema = z.string().max(60).nullable();

const iconUrlSchema = z.string().max(500).nullable().optional();



/**
 * Optional per-row icon override: dashed lucide name ("phone") picked in
 * the admin icon picker, or null/undefined = the kind's default (phone/
 * mail/map-pin/link; socials default to their BRAND icon). Custom uploads
 * are not part of this — rows reuse the lucide namespace only.
 */
const iconSchema = z.string().max(64).nullable().optional();

export const phoneEntrySchema = z.object({
  iconUrl: iconUrlSchema,
  label: labelSchema,
  value: z.string().min(1).max(60),
  type: z.enum(["cell", "home", "work", "fax", "other"]),
  icon: iconSchema,
});

export const emailEntrySchema = z.object({
  iconUrl: iconUrlSchema,
  label: labelSchema,
  value: z.string().min(1).max(200),
  icon: iconSchema,
});

export const addressEntrySchema = z.object({
  iconUrl: iconUrlSchema,
  label: labelSchema,
  street: z.string().max(300).nullable(),
  city: z.string().max(120).nullable(),
  zip: z.string().max(30).nullable(),
  country: z.string().max(120).nullable(),
  note: z.string().max(300).nullable(),
  icon: iconSchema,
});

export const urlEntrySchema = z.object({
  iconUrl: iconUrlSchema,
  label: labelSchema,
  value: z.string().min(1).max(500),
  icon: iconSchema,
});

export const socialEntrySchema = z.object({
  iconUrl: iconUrlSchema,
  platform: z.string().min(1).max(40),
  url: z.string().min(1).max(500),
  icon: iconSchema,
});

/**
 * Derive a social row's platform label from its URL. An empty/missing
 * platform is a valid editor state (the row is created before a URL is
 * typed) — the row must survive the save with a usable label, not be
 * silently dropped by the min(1) schema. Known hosts get their display
 * name ("Instagram"), anything else degrades to the generic "social".
 * Returns the EXISTING platform untouched when one is already set.
 */
export function deriveSocialPlatform(
  entry: { platform?: unknown; url?: unknown },
): string {
  if (typeof entry.platform === "string" && entry.platform.trim()) {
    return entry.platform.trim().slice(0, 40);
  }
  const url = typeof entry.url === "string" ? entry.url.trim() : "";
  const detected = url ? detectPlatform(url) : null;
  return detected ? getPlatformLabel(detected) : "social";
}

/** True when a social layout entry carries content (its URL). */
export function socialEntryHasContent(entry: { url?: unknown }): boolean {
  return typeof entry.url === "string" && !!entry.url.trim();
}

/**
 * Modal-only structure blocks (vCard 2.1): NEVER emitted into the VCF
 * and never part of the save-selection — they exist purely to visually
 * structure the contact card and carry the operator's personal touch.
 *   divider — hairline + optional small caption ("Erreichbarkeit")
 *   text    — optional title + markdown-lite body ("Hallo, ich bin der CEO…")
 */
export const customSectionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("divider"),
    label: z.string().max(60).nullable().optional(),
  }),
  z.object({
    kind: z.literal("text"),
    title: z.string().max(80).nullable().optional(),
    body: z.string().min(1).max(600),
  }),
]);

export type CustomSection = z.infer<typeof customSectionSchema>;

/**
 * Layout model (vCard 2.2, config v4): ONE ordered list drives the modal.
 * Consecutive same-kind field entries form the implicit "areas" (all
 * top-level phones = the phone block). dividers/texts may sit anywhere —
 * between areas AND inside them. A custom section is a titled container
 * mixing field kinds; it renders as a headed box and (editor rule) must
 * not be dropped inside a same-kind run.
 */
export const layoutFieldSchemas = {
  phone: phoneEntrySchema.extend({ kind: z.literal("phone") }),
  email: emailEntrySchema.extend({ kind: z.literal("email") }),
  address: addressEntrySchema.extend({ kind: z.literal("address") }),
  url: urlEntrySchema.extend({ kind: z.literal("url") }),
  social: socialEntrySchema.extend({ kind: z.literal("social") }),
};

/** Entries allowed INSIDE a custom section: fields + divider/text (no nesting). */
export const sectionItemSchema = z.discriminatedUnion("kind", [
  layoutFieldSchemas.phone,
  layoutFieldSchemas.email,
  layoutFieldSchemas.address,
  layoutFieldSchemas.url,
  layoutFieldSchemas.social,
  z.object({
    kind: z.literal("divider"),
    label: z.string().max(60).nullable().optional(),
    icon: iconSchema,
    iconUrl: iconUrlSchema,
  }),
  z.object({
    kind: z.literal("text"),
    title: z.string().max(80).nullable().optional(),
    body: z.string().min(1).max(600),
  }),
]);

const layoutEntrySchema = z.discriminatedUnion("kind", [
  layoutFieldSchemas.phone,
  layoutFieldSchemas.email,
  layoutFieldSchemas.address,
  layoutFieldSchemas.url,
  layoutFieldSchemas.social,
  z.object({
    kind: z.literal("divider"),
    label: z.string().max(60).nullable().optional(),
    icon: iconSchema,
    iconUrl: iconUrlSchema,
  }),
  z.object({
    kind: z.literal("text"),
    title: z.string().max(80).nullable().optional(),
    body: z.string().min(1).max(600),
  }),
  z.object({
    kind: z.literal("section"),
    title: z.string().max(60).nullable().optional(),
    items: z.array(sectionItemSchema).max(20),
  }),
]);

export const vcardLayoutSchema = z.array(layoutEntrySchema).max(40);
export type VcardLayoutEntry = z.infer<typeof layoutEntrySchema>;
export type VcardSectionEntry = Extract<VcardLayoutEntry, { kind: "section" }>;
export type VcardSectionItem = z.infer<typeof sectionItemSchema>;

/** Parse the raw `?fields=` value. See module doc for semantics. */
export function parseVCardFieldsParam(
  raw: string | null | undefined,
): Set<string> | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const tokens = new Set<string>();
  for (const part of trimmed.split(",")) {
    const token = part.trim().toLowerCase();
    const match = TOKEN_RE.exec(token);
    // One bad token => whole param is malformed (full card, no leak).
    if (!match) return null;
    // Index beyond the schema limits is equally invalid — a selector that
    // can never match must not silently pass.
    if (match[2] && Number(match[2]) > VCARD_BLOCK_LIMITS[match[1] as "phone" | "email" | "address" | "url" | "social"]) {
      return null;
    }
    tokens.add(token);
  }
  return tokens;
}

/** True when `index` (0-based) survives the given selection. */
export function blockSelected(
  fields: ReadonlySet<string> | null | undefined,
  kind: VCardBlockKind,
  index: number,
): boolean {
  if (!fields) return true;
  return fields.has(`${kind}.${index + 1}`);
}

/** True when a scalar block (birthday / note) survives the selection. */
export function scalarSelected(
  fields: ReadonlySet<string> | null | undefined,
  kind: "birthday" | "note",
): boolean {
  if (!fields) return true;
  return fields.has(kind);
}

/**
 * Human label for a block — used by the admin QR editor and the public
 * modal checkboxes. Falls back to the raw value so the UI never shows an
 * unnamed checkbox.
 */
export function blockDisplayLabel(
  kind: VCardBlockKind,
  index: number,
  label: string | null | undefined,
  value: string,
): string {
  const clean = label?.trim();
  if (clean) return clean;
  const fallback = value.trim();
  return fallback || `${kind}.${index + 1}`;
}
