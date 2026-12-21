import { z } from "zod";
import type { LinkRow, PageRow } from "@/server/queries";
import { buildVCard, pageToVCardInput, type VCardInput, type VCardVersion } from "@/lib/wallet/vcard";
import {
  VCARD_BLOCK_LIMITS,
  phoneEntrySchema,
  emailEntrySchema,
  addressEntrySchema,
  urlEntrySchema,
  socialEntrySchema,
  customSectionSchema,
  vcardLayoutSchema,
  sectionItemSchema,
  deriveSocialPlatform,
  socialEntryHasContent,
  type VcardLayoutEntry,
} from "@/lib/vcard-fields";

/**
 * Per-link custom vCard config (native "Save Contact" links).
 *
 * A vCard link can serve the page's own contact card (the default —
 * vcard_config is NULL) or a custom card defined on the link itself.
 * Custom cards are FULL REPLACE (user-decided): the downloaded card
 * contains only what the operator typed on the link, plus the page's
 * avatar (PHOTO) and — unless overridden — social profiles. A blank
 * field stays blank, it does not fall back to Settings -> Contact card
 * or page auto-fill.
 *
 * v2 supports N phones / emails / addresses / urls / socials, each with
 * a free label ("Praxis", "WhatsApp", ...) and a phone TYPE. v1 configs
 * (single scalar fields) are migrated on read: each set scalar becomes
 * one unlabeled entry — byte-identical card output to the v1 builder.
 *
 * Stored as JSON in the links table (same pattern as #81's ab_config):
 * versioned, parsed defensively — malformed/tampered JSON degrades to
 * NULL (default card), never a crash on serve.
 */


/**
 * v3 (vCard 2.1): v2 + optional per-row icons + modal-only structure
 * blocks (dividers / text fields, see customSectionSchema in
 * vcard-fields). Arrays stay ordered — the admin dialog sorts rows with
 * move up/down and the modal renders them in that order.
 */
/**
 * v4 (vCard 2.2): ONE ordered layout list drives the modal — fields,
 * dividers, texts and custom sections (titled containers mixing field
 * kinds) are freely arrangeable via drag & drop (editor rule: a section
 * is never dropped inside a same-kind run). The VCF keeps its canonical
 * kind order: layout is projected onto the arrays below on read.
 */
export const vcardLinkConfigSchema = z.object({
  v: z.literal(4),
  photoUrl: z.string().max(500).nullable().optional(),
  organization: z.string().max(120).nullable(),
  jobTitle: z.string().max(120).nullable(),
  /** ISO date (YYYY-MM-DD) — emitted as BDAY. */
  birthday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  note: z.string().max(500).nullable(),
  layout: vcardLayoutSchema,
});

export type VCardLinkConfig = z.infer<typeof vcardLinkConfigSchema>;

/** Project a layout onto the canonical kind arrays (VCF projection). */
export function layoutToArrays(layout: VcardLayoutEntry[]): {
  phones: Array<{ label?: string | null; value: string; type?: "cell" | "home" | "work" | "fax" | "other"; icon?: string | null; iconUrl?: string | null }>;
  emails: Array<{ label?: string | null; value: string; icon?: string | null; iconUrl?: string | null }>;
  addresses: Array<{ label?: string | null; street?: string | null; city?: string | null; zip?: string | null; country?: string | null; note?: string | null; icon?: string | null; iconUrl?: string | null }>;
  urls: Array<{ label?: string | null; value: string; icon?: string | null; iconUrl?: string | null }>;
  socials: Array<{ platform: string; url: string; icon?: string | null; iconUrl?: string | null }>;
} {
  const phones: Array<{ label?: string | null; value: string; type?: "cell" | "home" | "work" | "fax" | "other"; icon?: string | null; iconUrl?: string | null }> = [];
  const emails: Array<{ label?: string | null; value: string; icon?: string | null; iconUrl?: string | null }> = [];
  const addresses: Array<{ label?: string | null; street?: string | null; city?: string | null; zip?: string | null; country?: string | null; note?: string | null; icon?: string | null; iconUrl?: string | null }> = [];
  const urls: Array<{ label?: string | null; value: string; icon?: string | null; iconUrl?: string | null }> = [];
  const socials: Array<{ platform: string; url: string; icon?: string | null; iconUrl?: string | null }> = [];
  const project = (entry: VcardLayoutEntry): void => {
    const { kind, ...rest } = entry;
    switch (kind) {
      case "phone": phones.push(rest as typeof phones[number]); break;
      case "email": emails.push(rest as typeof emails[number]); break;
      case "address": addresses.push(rest as typeof addresses[number]); break;
      case "url": urls.push(rest as typeof urls[number]); break;
      case "social": socials.push(rest as typeof socials[number]); break;
      case "section":
        // section FIELDS are real contact data — they project into the VCF
        entry.items.forEach(project);
        break;
      default: break; // divider/text are popup-only
    }
  };
  layout.forEach(project);
  return { phones, emails, addresses, urls, socials };
}

// Re-exported for existing importers (entry schemas live in vcard-fields
// now — see the cycle note there).
export {
  phoneEntrySchema,
  emailEntrySchema,
  addressEntrySchema,
  urlEntrySchema,
  socialEntrySchema,
};

/** v2 shape (2.0): v3 minus structure blocks — migrated on read. */
const vcardLinkConfigV2Schema = z.object({
  v: z.literal(2),
  organization: z.string().max(120).nullable(),
  jobTitle: z.string().max(120).nullable(),
  birthday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  note: z.string().max(500).nullable(),
  phones: z.array(phoneEntrySchema).max(VCARD_BLOCK_LIMITS.phone),
  emails: z.array(emailEntrySchema).max(VCARD_BLOCK_LIMITS.email),
  addresses: z.array(addressEntrySchema).max(VCARD_BLOCK_LIMITS.address),
  urls: z.array(urlEntrySchema).max(VCARD_BLOCK_LIMITS.url),
  socials: z.array(socialEntrySchema).max(VCARD_BLOCK_LIMITS.social),
});

/** v1 shape (v1.6.x): single scalar per contact field, no labels. */
const vcardLinkConfigV1Schema = z.object({
  v: z.literal(1),
  organization: z.string().max(120).nullable(),
  jobTitle: z.string().max(120).nullable(),
  email: z.string().max(200).nullable(),
  phone: z.string().max(60).nullable(),
  address: z.string().max(300).nullable(),
});

/** v3 shape (2.1): kind-grouped arrays + custom structure blocks. */
const vcardLinkConfigV3Schema = z.object({
  v: z.literal(3),
  organization: z.string().max(120).nullable(),
  jobTitle: z.string().max(120).nullable(),
  birthday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  note: z.string().max(500).nullable(),
  phones: z.array(phoneEntrySchema).max(VCARD_BLOCK_LIMITS.phone),
  emails: z.array(emailEntrySchema).max(VCARD_BLOCK_LIMITS.email),
  addresses: z.array(addressEntrySchema).max(VCARD_BLOCK_LIMITS.address),
  urls: z.array(urlEntrySchema).max(VCARD_BLOCK_LIMITS.url),
  socials: z.array(socialEntrySchema).max(VCARD_BLOCK_LIMITS.social),
  custom: z.array(customSectionSchema).max(12),
});

/**
 * Per-entry sanitize for untrusted layout payloads: keep only entries the
 * v4 schema accepts (empty text bodies, unknown kinds and malformed
 * sections drop individually — never throw, never lose the whole card).
 */
function sanitizeLayout(layout: VcardLayoutEntry[]): VcardLayoutEntry[] {
  const hasContent = (e: VcardLayoutEntry): boolean => {
    switch (e.kind) {
      case "text": return !!e.body.trim();
      case "divider": return true; // a bare hairline is valid
      case "address":
        return !!(e.street ?? "").trim() || !!(e.city ?? "").trim();
      case "social":
        // socials carry a URL, not a value (a value check dropped every
        // well-formed social row — #149 follow-up)
        return socialEntryHasContent(e);
      default:
        return !!(e as { value?: string }).value?.trim();
    }
  };
  // A social row may arrive with an empty platform (the editor creates it
  // before a URL is typed) — derive one from the URL BEFORE the schema
  // check, or the min(1) platform rule silently deletes the row. Generic
  // so section items keep their narrowed section-item type.
  const fillPlatform = <T extends VcardLayoutEntry>(e: T): T =>
    e.kind === "social" ? ({ ...e, platform: deriveSocialPlatform(e) } as T) : e;
  const out: VcardLayoutEntry[] = [];
  for (const entry of layout.slice(0, 40)) {
    if (entry.kind === "section") {
      const items = entry.items
        .map(fillPlatform)
        .filter((it) => sectionItemSchema.safeParse(it).success && hasContent(it));
      if (items.length > 0) {
        out.push({ kind: "section", title: entry.title ?? null, items });
      }
      continue;
    }
    const candidate = fillPlatform(entry);
    if (sectionItemSchema.safeParse(candidate).success && hasContent(candidate)) {
      const e = candidate as Record<string, unknown>;
      for (const k of ["value", "label", "street", "city", "zip", "country", "note", "title", "body", "platform", "url"]) {
        if (typeof e[k] === "string") e[k] = (e[k] as string).trim();
      }
      out.push(candidate);
    }
  }
  return out;
}

/** v1 -> v4: scalars become unlabeled layout entries. */
function migrateV1(c: z.infer<typeof vcardLinkConfigV1Schema>): VCardLinkConfig {
  const layout: VcardLayoutEntry[] = [];
  if (c.phone) layout.push({ kind: "phone", label: null, value: c.phone, type: "cell" });
  if (c.email) layout.push({ kind: "email", label: null, value: c.email });
  if (c.address)
    layout.push({ kind: "address", label: null, street: c.address, city: null, zip: null, country: null, note: null });
  return {
    v: 4,
    organization: c.organization,
    jobTitle: c.jobTitle,
    birthday: null,
    note: null,
    layout,
  };
}

/** v3 -> v4: kind-grouped arrays + custom blocks fold into ONE layout list. */
function migrateV3Arrays(
  c: Omit<z.infer<typeof vcardLinkConfigV3Schema>, "v">,
): VCardLinkConfig {
  const layout: VcardLayoutEntry[] = [
    ...c.phones.map((p) => ({ ...p, kind: "phone" as const })),
    ...c.emails.map((e) => ({ ...e, kind: "email" as const })),
    ...c.addresses.map((a) => ({ ...a, kind: "address" as const })),
    ...c.urls.map((u) => ({ ...u, kind: "url" as const })),
    ...c.socials.map((s) => ({ ...s, kind: "social" as const })),
    ...c.custom.map((x) =>
      x.kind === "divider"
        ? { kind: "divider" as const, label: x.label ?? null }
        : { kind: "text" as const, title: x.title ?? null, body: x.body },
    ),
  ];
  return {
    v: 4,
    organization: c.organization,
    jobTitle: c.jobTitle,
    birthday: c.birthday,
    note: c.note,
    layout,
  };
}

/** v2 -> v4 (via the v3 arrays shape): structure blocks didn't exist yet. */
function migrateV2(c: z.infer<typeof vcardLinkConfigV2Schema>): VCardLinkConfig {
  return migrateV3Arrays({
    organization: c.organization,
    jobTitle: c.jobTitle,
    birthday: c.birthday,
    note: c.note,
    phones: c.phones,
    emails: c.emails,
    addresses: c.addresses,
    urls: c.urls,
    socials: c.socials,
    custom: [],
  });
}

/**
 * Parse a stored vcard_config string. v2 validates directly, v1 migrates.
 * Malformed/tampered JSON -> NULL (the link serves the page's default
 * card). Mirrors parseAbConfig.
 */
export function parseVCardLinkConfig(raw: string | null): VCardLinkConfig | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const v4 = vcardLinkConfigSchema.safeParse(parsed);
    if (v4.success) return v4.data;
    // Older shapes migrate: v3 (arrays + custom), v2 (arrays), v1 (scalars).
    const v3 = vcardLinkConfigV3Schema.safeParse(parsed);
    if (v3.success) return migrateV3Arrays(v3.data);
    const v2 = vcardLinkConfigV2Schema.safeParse(parsed);
    if (v2.success) return migrateV2(v2.data);
    const v1 = vcardLinkConfigV1Schema.safeParse(parsed);
    return v1.success ? migrateV1(v1.data) : null;
  } catch {
    return null;
  }
}

const clean = (v: string | null | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

/** Build the canonical stored JSON from raw (untrusted) field values. */
export function encodeVCardLinkConfig(fields: {
  organization?: string | null;
  jobTitle?: string | null;
  birthday?: string | null;
  note?: string | null;
  photoUrl?: string | null;
  layout?: VcardLayoutEntry[] | null;
}): string {
  const config: VCardLinkConfig = {
    v: 4,
    organization: clean(fields.organization),
    jobTitle: clean(fields.jobTitle),
    birthday: clean(fields.birthday),
    note: clean(fields.note),
    layout: sanitizeLayout(fields.layout ?? []),
  };
  const photoUrl = clean(fields.photoUrl);
  if (photoUrl) config.photoUrl = photoUrl;
  return JSON.stringify(config);
}

/**
 * Normalize the admin dialog's `vcardData` JSON payload (untrusted client
 * strings) into the encode input shape. Clamps string lengths, whitelists
 * phone types, drops non-arrays — anything malformed degrades to null and
 * the action falls back to the legacy scalar fields. Server-side encode
 * (encodeVCardLinkConfig) stays the single write boundary.
 */
export function parseVCardDataPayload(
  raw: string | null | undefined,
): Parameters<typeof encodeVCardLinkConfig>[0] | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  const str = (v: unknown, max: number): string | null => {
    if (typeof v !== "string") return null;
    return v.slice(0, max).trim() || null;
  };

  // v4: one ordered layout (untrusted) — per-entry sanitize happens in
  // encode's sanitizeLayout; here we only accept the raw array.
  // accept legacy v3 arrays too (older drafts/tabs still send them)
  const hasV3Arrays =
    ["phones", "emails", "addresses", "urls", "socials"].some((k) => Array.isArray(o[k])) ||
    Array.isArray(o.custom);
  if (!hasV3Arrays && !Array.isArray(o.layout)) {
    return { organization: str(o.organization, 120), jobTitle: str(o.jobTitle, 120), birthday: str(o.birthday, 10), note: str(o.note, 500), photoUrl: str(o.photoUrl, 500), layout: [] };
  }

  if (Array.isArray(o.layout)) {
    return {
      organization: str(o.organization, 120),
      jobTitle: str(o.jobTitle, 120),
      birthday: str(o.birthday, 10),
      note: str(o.note, 500),
      photoUrl: str(o.photoUrl, 500),
      layout: o.layout as VcardLayoutEntry[],
    };
  }

  // legacy v3 arrays -> layout (reuses the v3 migrator semantics)
  const arr = (k: string): unknown[] => (Array.isArray(o[k]) ? (o[k] as unknown[]).slice(0, 12) : []);
  const rowO = (v: unknown): Record<string, unknown> | null =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const layout: VcardLayoutEntry[] = [
    ...arr("phones").map(rowO).filter((r): r is Record<string, unknown> => !!r && typeof r.value === "string" && !!r.value)
      .map((r) => ({ kind: "phone" as const, label: typeof r.label === "string" ? r.label : null, value: r.value as string, type: (typeof r.type === "string" && ["cell","home","work","fax","other"].includes(r.type) ? r.type : "cell") as "cell" | "home" | "work" | "fax" | "other", icon: typeof r.icon === "string" ? r.icon : undefined, iconUrl: typeof r.iconUrl === "string" ? r.iconUrl : undefined })),
    ...arr("emails").map(rowO).filter((r): r is Record<string, unknown> => !!r && typeof r.value === "string" && !!r.value)
      .map((r) => ({ kind: "email" as const, label: typeof r.label === "string" ? r.label : null, value: r.value as string, icon: typeof r.icon === "string" ? r.icon : undefined, iconUrl: typeof r.iconUrl === "string" ? r.iconUrl : undefined })),
    ...arr("addresses").map(rowO).filter((r): r is Record<string, unknown> => !!r && (typeof r.street === "string" || typeof r.city === "string"))
      .map((r) => ({ kind: "address" as const, label: typeof r.label === "string" ? r.label : null, street: typeof r.street === "string" ? r.street : null, city: typeof r.city === "string" ? r.city : null, zip: typeof r.zip === "string" ? r.zip : null, country: typeof r.country === "string" ? r.country : null, note: typeof r.note === "string" ? r.note : null, icon: typeof r.icon === "string" ? r.icon : undefined, iconUrl: typeof r.iconUrl === "string" ? r.iconUrl : undefined })),
    ...arr("urls").map(rowO).filter((r): r is Record<string, unknown> => !!r && typeof r.value === "string" && !!r.value)
      .map((r) => ({ kind: "url" as const, label: typeof r.label === "string" ? r.label : null, value: r.value as string, icon: typeof r.icon === "string" ? r.icon : undefined, iconUrl: typeof r.iconUrl === "string" ? r.iconUrl : undefined })),
    ...arr("socials").map(rowO).filter((r): r is Record<string, unknown> => !!r && typeof r.url === "string" && !!r.url)
      .map((r) => ({ kind: "social" as const, platform: typeof r.platform === "string" && r.platform.trim() ? r.platform : deriveSocialPlatform(r), url: r.url as string, icon: typeof r.icon === "string" ? r.icon : undefined, iconUrl: typeof r.iconUrl === "string" ? r.iconUrl : undefined })),
    ...arr("custom").map(rowO).filter((r): r is Record<string, unknown> => !!r)
      .map((r) =>
        r.kind === "divider"
          ? ({ kind: "divider" as const, label: typeof r.label === "string" ? r.label : null } as VcardLayoutEntry)
          : ({ kind: "text" as const, title: typeof r.title === "string" ? r.title : null, body: typeof r.body === "string" ? r.body : "" } as VcardLayoutEntry),
      )
      .filter((e) => e.kind !== "text" || e.body.trim().length > 0),
  ];

  return {
    organization: str(o.organization, 120),
    jobTitle: str(o.jobTitle, 120),
    birthday: str(o.birthday, 10),
    note: str(o.note, 500),
    photoUrl: str(o.photoUrl, 500),
    layout,
  };
}

/**
 * Build a custom vCard directly from the link's config (full replace).
 *
 * FN/N come from the link title (the card is "the WhatsApp orders card",
 * not the page identity). Only typed fields are emitted — no NOTE unless
 * the config sets one. PHOTO still comes from the page per the storage
 * contract (photoOverride rides on the config in a later step); social
 * profiles come from the page unless the config overrides them. URL
 * stays the page address so the card keeps pointing at its home.
 *
 * `fields` optionally restricts the emitted blocks (block-selectable
 * download); null/undefined = full card.
 */
export function buildCustomVCard(
  link: Pick<LinkRow, "title">,
  config: VCardLinkConfig,
  page: Pick<PageRow, "slug" | "avatarUrl" | "socialLinks">,
  origin: string,
  fields?: ReadonlySet<string> | null,
  version: VCardVersion = 3,
): string {
  // Reuse the page mapper ONLY for avatar absolute-URL resolution +
  // social-JSON parsing — strip everything it auto-fills from the result.
  const pageScoped = pageToVCardInput(page as PageRow, origin);
  const arrays = layoutToArrays(config.layout);
  const input: VCardInput = {
    title: link.title,
    slug: page.slug,
    origin,
    organization: config.organization,
    jobTitle: config.jobTitle,
    birthday: config.birthday,
    note: config.note,
    phones: arrays.phones,
    emails: arrays.emails,
    addresses: arrays.addresses,
    urls: arrays.urls,
    socials: arrays.socials.length > 0 ? arrays.socials : pageScoped.socials,
    // Per-card avatar (config.photoUrl) wins over the page avatar; relative
    // upload paths get absolutized like the page avatar above.
    photoUrl: config.photoUrl?.trim()
      ? config.photoUrl.startsWith("http://") || config.photoUrl.startsWith("https://")
        ? config.photoUrl
        : `${origin}${config.photoUrl.startsWith("/") ? "" : "/"}${config.photoUrl}`
      : pageScoped.photoUrl,
    // Full replace: no bio NOTE and no NICKNAME (page identity beyond
    // avatar + socials stays off the custom card).
    bio: null,
    nickname: null,
    fields,
  };
  return buildVCard(input, version);
}
