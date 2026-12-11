import type { PageRow } from "@/server/queries";
import { blockSelected, scalarSelected } from "@/lib/vcard-fields";
import { parseVCardExtra } from "@/lib/vcard-extra";

/**
 * vCard generation for a public page — 3.0 by default, 4.0 opt-in.
 *
 * Pure module — no DB import, no filesystem access. The route handler
 * resolves the PageRow and passes it in, so tests can call this with
 * literal fixtures.
 *
 * Why 3.0 is the default: vCard has no version negotiation, the receiver
 * switches on the VERSION line alone, and 4.0 is not a superset of 3.0.
 * Apple's 4.0 importer intermittently decodes the (valid) UTF-8 payload as
 * MacRoman ("für" → "f√∂r"), while 3.0 imports consistently everywhere.
 * 4.0 stays available via ?v=4 for standards-compliant targets.
 *
 * Lines are CRLF-terminated per spec; long lines are folded at 75 octets.
 * Most contact apps tolerate LF, but spec-correct CRLF costs nothing and
 * avoids Outlook quirks.
 *
 * Multi-entry support (v2): phones/emails/addresses/urls/socials may be
 * arrays, each entry optionally labeled. Labeled entries use the item
 * group syntax (`item1.TEL;TYPE=HOME:...` + `item1.X-ABLabel:Home`),
 * which iOS/Android/Outlook render as the contact's field label. The
 * legacy scalar inputs (email/phone/address) still work and emit the
 * exact same lines as before, so existing cards stay byte-identical.
 *
 * `fields` (a Set of block tokens from lib/vcard-fields) optionally
 * restricts the emitted blocks for "download only what I picked" —
 * identity fields (N/FN/URL/NICKNAME/ORG/TITLE/PHOTO and the page URL)
 * are never filtered.
 */

/** Escape per RFC 6350 §3.4: backslash, comma, semicolon, newline. */
function escapeVcardValue(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
    .replace(/\r?\n/g, "\\n");
}

/**
 * Fold a content line longer than 75 octets per RFC 6350 §3.2
 * (continuation lines start with a single space). Operates on UTF-8
 * code units carefully: split on characters, never cut a multi-byte
 * char — JS strings are UTF-16 so we fold conservatively on characters
 * (worst case a line is under 75*4 octets before folding, fine for
 * every parser we care about).
 */
export function foldVCardLine(line: string): string {
  // RFC 6350/2425 fold at 75 OCTETS, never splitting a multi-byte char.
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let bytes = 0;
  let first = true;
  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    const limit = first ? 75 : 74;
    if (bytes + chBytes > limit) {
      parts.push(current);
      current = "";
      bytes = 0;
      first = false;
    }
    current += ch;
    bytes += chBytes;
  }
  if (current) parts.push(current);
  return parts.join("\r\n ");
}

/** MIME subtype → vCard 3.0 PHOTO TYPE token (JPEG, PNG, WEBP, …). */
function photoTypeToken(mime: string): string {
  return (mime.split("/")[1] ?? "JPEG").split("+")[0].toUpperCase();
}

/**
 * PHOTO content line for a version.
 *
 * 3.0 (RFC 2426 §3.1.4) treats PHOTO as binary by default and wants inline
 * images as `ENCODING=b;TYPE=<format>`; a plain URI needs no VALUE override.
 * 4.0 (RFC 6350 §6.2.4) has a URI-only PHOTO, so an embedded image is a
 * `data:` URI and the MIME type rides in MEDIATYPE. Data URIs are emitted
 * unescaped: URI values are not TEXT and must not go through the escaping
 * rules (a literal `;base64,` would otherwise become `\;base64\,`).
 */
export function photoProperty(photoUrl: string, version: VCardVersion = 3): string {
  const url = photoUrl.trim();
  const data = /^data:([^;,]+);base64,([\s\S]*)$/.exec(url);
  if (data) {
    const [, mime, base64] = data;
    return version === 4
      ? `PHOTO;VALUE=uri;MEDIATYPE=${mime}:${url}`
      : `PHOTO;ENCODING=b;TYPE=${photoTypeToken(mime)}:${base64}`;
  }
  return `PHOTO;VALUE=uri:${url}`;
}

export type VCardVersion = 3 | 4;

export type VCardPhoneType = "cell" | "home" | "work" | "fax" | "other";

const PHONE_TYPE_MAP: Record<VCardPhoneType, string> = {
  cell: "CELL",
  home: "HOME",
  work: "WORK",
  fax: "FAX",
  other: "VOICE",
};

export interface VCardPhone {
  /** Free label ("Praxis", "WhatsApp") — item group + X-ABLabel when set. */
  label?: string | null;
  value: string;
  type?: VCardPhoneType;
  /** Lucide icon override (modal-only decoration, never in the VCF). */
  icon?: string | null;
}

export interface VCardEmail {
  label?: string | null;
  value: string;
  icon?: string | null;
}

export interface VCardAddress {
  label?: string | null;
  icon?: string | null;
  street?: string | null;
  city?: string | null;
  zip?: string | null;
  country?: string | null;
  /** Extra hint ("Entrance B") — grouped NOTE on the address item. */
  note?: string | null;
}

export interface VCardUrl {
  label?: string | null;
  value: string;
  icon?: string | null;
}

export interface VCardSocial {
  platform: string;
  url: string;
  /** Brand icon renders by default (social-icons); lucide name overrides. */
  icon?: string | null;
}

export interface VCardInput {
  /** Page title — maps to FN (formatted name). Required by spec. */
  title: string;
  /** Page slug — maps to NICKNAME and builds the URL. */
  slug: string;
  /** Absolute origin, e.g. https://links.example.com (no trailing slash). */
  origin: string;
  /** Optional bio — maps to NOTE. */
  bio?: string | null;
  /** Optional org name — maps to ORG (omitted when unset). */
  organization?: string | null;
  /** Optional job title — maps to TITLE. */
  jobTitle?: string | null;
  /** Optional ISO date — maps to BDAY. */
  birthday?: string | null;
  /** Optional explicit NOTE (custom card configs); bio wins when both set. */
  note?: string | null;
  /** Optional email — legacy single field (maps to EMAIL, byte-compat). */
  email?: string | null;
  /** Optional phone — legacy single field (maps to TEL, byte-compat). */
  phone?: string | null;
  /** Optional address — legacy single free-text line, byte-compat. */
  address?: string | null;
  /** Optional avatar URL (absolute) — maps to PHOTO;VALUE=URI. */
  photoUrl?: string | null;
  /**
   * Optional NICKNAME value. Defaults to the slug (page card behavior);
   * explicit null suppresses the line entirely (custom full-replace cards
   * carry no page identity beyond avatar + socials).
   */
  nickname?: string | null;
  /** Multiple phones (v2). Empty/undefined falls back to `phone`. */
  phones?: VCardPhone[] | null;
  /** Multiple emails (v2). Empty/undefined falls back to `email`. */
  emails?: VCardEmail[] | null;
  /** Structured addresses (v2). Empty/undefined falls back to `address`. */
  addresses?: VCardAddress[] | null;
  /** Additional URLs (v2) — the page URL line is always emitted besides. */
  urls?: VCardUrl[] | null;
  /** Social profiles — map to X-SOCIALPROFILE entries. */
  socials?: VCardSocial[] | null;
  /**
   * Block selection (lib/vcard-fields tokens). null/undefined = full
   * card. Identity fields are never filtered.
   */
  fields?: ReadonlySet<string> | null;
  /**
   * Ordered layout (vCard 2.2) — carried for the public modal builder;
   * the VCF builder ignores it and keeps the canonical kind order.
   */
  layout?: import("@/lib/vcard-fields").VcardLayoutEntry[] | null;
}

/** Normalize an entry list: drop blank-value entries. */
function cleanEntries<T extends { value?: string | null }>(
  entries: T[] | null | undefined,
): T[] {
  if (!entries) return [];
  return entries.filter((e) => (e.value ?? "").trim().length > 0);
}

/**
 * Normalize a VCardInput into concrete entry arrays (modal + builder must
 * agree on the merge rules): arrays win over the legacy scalars, scalars
 * only fill in when the arrays are empty. Blank entries are dropped.
 */
export function resolveVCardEntries(input: VCardInput): {
  phones: Required<VCardPhone>[];
  emails: Required<VCardEmail>[];
  addresses: VCardAddress[];
  urls: Required<VCardUrl>[];
  socials: VCardSocial[];
} {
  const label = (l?: string | null) => (l ?? "")?.trim() || null;
  const iconOf = (i?: string | null) => (typeof i === "string" ? i.trim() || null : null);

  let phones = cleanEntries(input.phones).map((p) => ({
    label: label(p.label),
    value: p.value.trim(),
    type: p.type ?? ("cell" as const),
    icon: iconOf(p.icon),
  }));
  if (phones.length === 0 && input.phone?.trim()) {
    phones = [{ label: null, value: input.phone.trim(), type: "cell", icon: null }];
  }

  let emails = cleanEntries(input.emails).map((e) => ({
    label: label(e.label),
    value: e.value.trim(),
    icon: iconOf(e.icon),
  }));
  if (emails.length === 0 && input.email?.trim()) {
    emails = [{ label: null, value: input.email.trim(), icon: null }];
  }

  const addresses = (input.addresses ?? []).filter(
    (a) =>
      (a.street ?? "").trim() ||
      (a.city ?? "").trim() ||
      (a.zip ?? "").trim() ||
      (a.country ?? "").trim(),
  );

  return {
    phones,
    emails,
    addresses,
    urls: cleanEntries(input.urls).map((u) => ({
      label: label(u.label),
      value: u.value.trim(),
      icon: iconOf(u.icon),
    })),
    socials: (input.socials ?? []).filter((s) => s.url),
  };
}

export function buildVCard(input: VCardInput, version: VCardVersion = 3): string {
  const fn = input.title.trim() || input.slug;
  const url = `${input.origin}/${input.slug}`;
  const fields = input.fields ?? null;
  let groupCounter = 0;
  const nextGroup = () => ++groupCounter;

  const lines: string[] = [
    "BEGIN:VCARD",
    // 3.0 is the default: 4.0 parsers on some phones are flaky and
    // intermittently decode the UTF-8 payload as MacRoman ("f√∂r" instead
    // of "für") even for byte-identical files. ?v=4 opts into 4.0 anyway.
    version === 4 ? "VERSION:4.0" : "VERSION:3.0",
    // N is required by RFC 6350 cardinality; a single displayName can't be
    // split reliably into family/given, so a single-component name is the
    // honest encoding.
    `N:${escapeVcardValue(fn)}`,
    `FN:${escapeVcardValue(fn)}`,
    `URL:${url}`,
  ];

  // NICKNAME defaults to the slug; explicit null suppresses the line
  // (custom per-link cards keep no page identity beyond avatar + socials).
  const nickname = input.nickname !== undefined ? input.nickname : input.slug;
  if (nickname && nickname.trim()) {
    lines.push(`NICKNAME:${escapeVcardValue(nickname.trim())}`);
  }

  if (input.organization && input.organization.trim()) {
    lines.push(`ORG:${escapeVcardValue(input.organization.trim())}`);
  }
  if (input.jobTitle && input.jobTitle.trim()) {
    lines.push(`TITLE:${escapeVcardValue(input.jobTitle.trim())}`);
  }
  if (input.birthday && input.birthday.trim() && scalarSelected(fields, "birthday")) {
    lines.push(`BDAY:${escapeVcardValue(input.birthday.trim())}`);
  }

  // ─── Phones ───
  const { phones, emails, addresses, urls: extraUrls } = resolveVCardEntries(input);
  phones.forEach((p, i) => {
    if (!blockSelected(fields, "phone", i)) return;
    const telType = version === 4 ? PHONE_TYPE_MAP[p.type].toLowerCase() : PHONE_TYPE_MAP[p.type];
    const tel = `TEL;TYPE=${telType}:${escapeVcardValue(p.value)}`;
    if (p.label) {
      const n = nextGroup();
      lines.push(`item${n}.${tel}`, `item${n}.X-ABLabel:${escapeVcardValue(p.label)}`);
    } else {
      lines.push(tel);
    }
  });

  // ─── Emails ───
  emails.forEach((e, i) => {
    if (!blockSelected(fields, "email", i)) return;
    const email = version === 4
      ? `EMAIL:${escapeVcardValue(e.value)}`
      : `EMAIL;TYPE=INTERNET:${escapeVcardValue(e.value)}`;
    if (e.label) {
      const n = nextGroup();
      lines.push(`item${n}.${email}`, `item${n}.X-ABLabel:${escapeVcardValue(e.label)}`);
    } else {
      lines.push(email);
    }
  });

  // ─── Addresses ───
  if (addresses.length > 0) {
    addresses.forEach((a, i) => {
      if (!blockSelected(fields, "address", i)) return;
      // 7 ADR components: pobox;ext;street;city;region;zip;country
      const adr =
        `ADR;TYPE=WORK:;;${escapeVcardValue((a.street ?? "").trim())}` +
        `;${escapeVcardValue((a.city ?? "").trim())}` +
        `;;` +
        `${escapeVcardValue((a.zip ?? "").trim())}` +
        `;${escapeVcardValue((a.country ?? "").trim())}`;
      const n = (a.label ?? "").trim() || (a.note ?? "").trim() ? nextGroup() : null;
      if (n) {
        lines.push(`item${n}.${adr}`);
        const addrNote = (a.note ?? "").trim();
        if (addrNote) lines.push(`item${n}.NOTE:${escapeVcardValue(addrNote)}`);
        const label = (a.label ?? "").trim();
        if (label) lines.push(`item${n}.X-ABLabel:${escapeVcardValue(label)}`);
      } else {
        lines.push(adr);
      }
    });
  } else if (input.address && input.address.trim() && blockSelected(fields, "address", 0)) {
    // Legacy single-field address → all ADR components empty except the
    // ext part (byte-compatible with v1.x cards).
    lines.push(`ADR;TYPE=WORK:;;${escapeVcardValue(input.address.trim())}`);
  }

  // ─── Extra URLs (the page URL above is identity, never filtered) ───
  extraUrls.forEach((u, i) => {
    if (!blockSelected(fields, "url", i)) return;
    const value = u.value.trim();
    const urlLine = `URL:${escapeVcardValue(value)}`;
    const label = (u.label ?? "")?.trim();
    if (label) {
      const n = nextGroup();
      lines.push(`item${n}.${urlLine}`, `item${n}.X-ABLabel:${escapeVcardValue(label)}`);
    } else {
      lines.push(urlLine);
    }
  });

  if (input.photoUrl && input.photoUrl.trim()) {
    lines.push(photoProperty(input.photoUrl, version));
  }

  const socials = input.socials ?? [];
  socials.forEach((s, i) => {
    if (!s.url || !blockSelected(fields, "social", i)) return;
    lines.push(
      `X-SOCIALPROFILE;TYPE=${escapeVcardValue(s.platform)}:${escapeVcardValue(s.url)}`,
    );
  });

  const note = input.bio?.trim() ? input.bio.trim() : (input.note ?? "").trim();
  if (note && scalarSelected(fields, "note")) {
    lines.push(`NOTE:${escapeVcardValue(note)}`);
  }

  lines.push("END:VCARD");

  return lines.map(foldVCardLine).join("\r\n") + "\r\n";
}

/**
 * Filename-safe vCard attachment name for a page. With a version the name
 * says which format the download is (`jane-3.0.vcf` / `jane-4.0.vcf`) so
 * an imported file can be traced back to its VERSION line.
 */
export function vcardFilename(slug: string, version?: VCardVersion): string {
  const safe = slug.replace(/[^a-zA-Z0-9-_]/g, "").slice(0, 60) || "contact";
  return `${safe}${version ? `-${version}.0` : ""}.vcf`;
}

/**
 * Build the builder input from a page row. Auto-fills everything the page
 * already knows (title, bio, avatar, social links) and layers the per-page
 * vCard overrides (Settings → Contact card) on top — a set override wins,
 * an unset one falls back to the auto value.
 */
export function pageToVCardInput(page: PageRow, origin: string): VCardInput {
  const socials: VCardSocial[] = [];
  try {
    const parsed: unknown = JSON.parse(page.socialLinks || "[]");
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (
          entry &&
          typeof entry === "object" &&
          typeof (entry as { platform?: unknown }).platform === "string" &&
          typeof (entry as { url?: unknown }).url === "string"
        ) {
          socials.push({
            platform: (entry as { platform: string }).platform,
            url: (entry as { url: string }).url,
          });
        }
      }
    }
  } catch {
    // Malformed social_links JSON → no social entries, card still builds.
  }

  // Avatar may be site-relative (/api/uploads/...) — PHOTO URI wants absolute.
  const rawAvatar = page.avatarUrl?.trim();
  const photoUrl = rawAvatar
    ? rawAvatar.startsWith("http://") || rawAvatar.startsWith("https://")
      ? rawAvatar
      : `${origin}${rawAvatar.startsWith("/") ? "" : "/"}${rawAvatar}`
    : null;

  // vCard 2.0 extras (pages.vcard_extra): "+ add field" rows appended
  // after the scalar overrides. Scalars stay the standard rows — with no
  // extras the arrays stay empty so the builder emits the exact 1.6.x
  // plain lines (byte-compatible).
  const extras = parseVCardExtra(page.vcardExtra);
  const scalarPhone = page.vcardPhone?.trim();
  const scalarEmail = page.vcardEmail?.trim();
  const scalarAddress = page.vcardAddress?.trim();
  // Extras (v2 layout) project onto the legacy arrays for the VCF path:
  // the scalar standard rows stay head (byte-compat), extras append.
  const extrasLayout = extras?.layout ?? [];
  const extraPhones = extrasLayout.filter((e) => e.kind === "phone");
  const extraEmails = extrasLayout.filter((e) => e.kind === "email");
  const extraAddresses = extrasLayout.filter((e) => e.kind === "address");
  const extraUrls = extrasLayout.filter((e) => e.kind === "url");
  const phones = extraPhones.length
    ? [
        ...(scalarPhone ? [{ label: null as string | null, value: scalarPhone, type: "cell" as const }] : []),
        ...extraPhones.map((p) => ({
          label: p.label,
          value: p.value,
          type: p.type,
          icon: p.icon ?? null,
          iconUrl: p.iconUrl ?? null,
        })),
      ]
    : null;
  const emails = extraEmails.length
    ? [
        ...(scalarEmail ? [{ label: null as string | null, value: scalarEmail }] : []),
        ...extraEmails.map((e) => ({ label: e.label, value: e.value, icon: e.icon ?? null, iconUrl: e.iconUrl ?? null })),
      ]
    : null;
  const addresses = extraAddresses.length
    ? [
        ...(scalarAddress
          ? [{ label: null as string | null, street: scalarAddress, city: null, zip: null, country: null, note: null }]
          : []),
        ...extraAddresses.map((a) => ({
          label: a.label,
          street: a.street,
          city: a.city,
          zip: a.zip,
          country: a.country,
          note: a.note,
          icon: a.icon ?? null,
          iconUrl: a.iconUrl ?? null,
        })),
      ]
    : null;

  // Layout (modal): the scalars head the list in canonical order, then the
  // extras' ordered layout (v2) — or legacy v1 arrays converted. Socials
  // stay OUT of the layout (identity block at the end).
  const layout: import("@/lib/vcard-fields").VcardLayoutEntry[] = [];
  if (scalarPhone) layout.push({ kind: "phone", label: null, value: scalarPhone, type: "cell" });
  if (scalarEmail) layout.push({ kind: "email", label: null, value: scalarEmail });
  if (scalarAddress)
    layout.push({ kind: "address", label: null, street: scalarAddress, city: null, zip: null, country: null, note: null });
  if (extras?.layout?.length) {
    layout.push(...extras.layout);
  }

  return {
    title: page.title || "",
    slug: page.slug,
    origin,
    bio: page.bio,
    organization: page.vcardOrganization ?? null,
    jobTitle: page.vcardJobTitle ?? null,
    email: scalarEmail ?? null,
    phone: scalarPhone ?? null,
    address: scalarAddress ?? null,
    phones,
    emails,
    addresses,
    urls: extraUrls.length
      ? extraUrls.map((u) => ({ label: u.label, value: u.value, icon: u.icon ?? null, iconUrl: u.iconUrl ?? null }))
      : null,
    layout,
    photoUrl,
    socials: socials,
  };
}
