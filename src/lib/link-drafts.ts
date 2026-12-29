"use client";

/**
 * Add/Edit-link draft persistence (#Rene follow-up).
 *
 * Keeps half-typed link-dialog entries alive across close/reopen of the
 * sheet within a browser session. Storage contract (user-decided):
 * `sessionStorage` — the browser clears it on tab close automatically and
 * logout clears it explicitly (see the sign-out forms), so a draft never
 * outlives "the session" in either sense. Per-tab by design: a second tab
 * does not see the first tab's draft.
 *
 * Known limitation: uploaded icon FILES cannot persist (File objects are not
 * serializable) — only the stored custom-icon URL round-trips.
 *
 * Pure client module: guards `sessionStorage` access so SSR import is safe,
 * and never throws on quota/privacy-mode failures — a lost draft is an
 * acceptable degradation, never an error surface.
 */

export const LINK_DRAFT_PREFIX = "lb-link-draft:";

export interface LinkDraft {
  v: 1;
  type: string;
  highlighted: boolean;
  active: boolean;
  scheduled: boolean;
  iconMode: string;
  lucidePick: string;
  customIconUrl: string;
  cardStyle: string;
  advancedOpen: boolean;
  titleValue: string;
  urlValue: string;
  descValue: string;
  imageValue: string;
  showUTM: boolean;
  popupText: string;
  ctaLabel: string;
  ctaExtra?: unknown[];
  // Container items (ContainerItemDraft shape): buttons inside a container.
  containerItems?: unknown[];
  // FAQ items ({q, a} drafts) + the file-preview toggle.
  faqItems?: unknown[];
  filePreview?: boolean;
  ctaFirstSlug?: string;
  ctaFirstRow?: number;
  popupFooterEnabled: boolean;
  popupFooterSource: string;
  popupFooterText: string;
  // Link-Lock: mode + prompt are drafted; the plain secret never is.
  lockMode?: string;
  lockPrompt?: string;
  lockMinAge?: string;
  lockTtlMin?: string;
  sectionValue: string;
  slug: string;
  vcardMode: string;
  vcardOrg: string;
  vcardJob: string;
  vcardLayout: unknown[];
  vcardPhoto: string;
  // vCard 2.0: block rows ride as one JSON string (VcardDataState shape),
  // scalars as plain strings. Draft shape v stays 1 — additive fields only.
  vcardBirthday?: string;
  vcardNote?: string;
  vcardLayoutJson?: string;
}

/** Draft key: one per dialog target — create (per page) or edit (per link). */
export function linkDraftKey(pageId?: number, editingId?: number): string {
  return editingId
    ? `${LINK_DRAFT_PREFIX}edit:${editingId}`
    : `${LINK_DRAFT_PREFIX}new:${pageId ?? 0}`;
}

export function loadLinkDraft(
  pageId?: number,
  editingId?: number,
): Partial<LinkDraft> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(linkDraftKey(pageId, editingId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { v?: unknown }).v === 1
    ) {
      return parsed as Partial<LinkDraft>;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveLinkDraft(
  pageId: number | undefined,
  editingId: number | undefined,
  draft: LinkDraft,
): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(linkDraftKey(pageId, editingId), JSON.stringify(draft));
  } catch {
    // Quota / privacy mode: drop the draft silently.
  }
}

export function clearLinkDraft(pageId?: number, editingId?: number): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(linkDraftKey(pageId, editingId));
  } catch {
    // Ignore — same degradation as save.
  }
}

/** Sign-out hook: remove every draft this tab is holding. */
export function clearAllLinkDrafts(): void {
  if (typeof window === "undefined") return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i);
      if (key && key.startsWith(LINK_DRAFT_PREFIX)) doomed.push(key);
    }
    for (const key of doomed) window.sessionStorage.removeItem(key);
  } catch {
    // Ignore.
  }
}

/** A stored (uid-less) v4 layout entry for drafts. */
export type VcardDraftLayoutEntry = Record<string, unknown>;

/**
 * Parse the draft's vcardLayoutJson (written by the dialog) back into a
 * layout array. THE sanctioned reader — the admin link surfaces pin
 * against hand-rolled JSON.parse (E.107), so the dialog hands the raw
 * string here. Malformed/half-written drafts degrade to null.
 */
export function parseVcardDraftLayout(json: string | undefined): VcardDraftLayoutEntry[] | null {
  if (!json) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: VcardDraftLayoutEntry[] = [];
  for (const e of parsed) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    if (typeof r.kind !== "string") continue;
    if (r.kind === "section") {
      const items = Array.isArray(r.items) ? r.items.filter((it) => it && typeof it === "object") : [];
      out.push({ kind: "section", title: typeof r.title === "string" ? r.title : "", items });
      continue;
    }
    out.push(r);
  }
  return out;
}

/** True when any layout entry carries a typed value (drives save-vs-clear). */
function vcardLayoutHasContent(json?: string): boolean {
  const rows = parseVcardDraftLayout(json);
  if (!rows) return false;
  const hasValue = (r: Record<string, unknown>): boolean =>
    (typeof r.value === "string" && !!r.value.trim()) ||
    (typeof r.street === "string" && !!r.street.trim()) ||
    (typeof r.city === "string" && !!r.city.trim()) ||
    (typeof r.zip === "string" && !!r.zip.trim()) ||
    (typeof r.country === "string" && !!r.country.trim()) ||
    (typeof r.url === "string" && !!r.url.trim()) ||
    (typeof r.body === "string" && !!r.body.trim());
  return rows.some((r) =>
    r.kind === "section"
      ? ((r.items as VcardDraftLayoutEntry[]) ?? []).some(hasValue)
      : hasValue(r),
  );
}

/** True when a draft carries any real content (drives save-vs-clear). */
export function linkDraftHasContent(d: {
  titleValue?: string;
  urlValue?: string;
  descValue?: string;
  imageValue?: string;
  popupText?: string;
  ctaLabel?: string;
  ctaExtra?: unknown[];
  containerItems?: unknown[];
  faqItems?: unknown[];
  ctaFirstSlug?: string;
  popupFooterEnabled?: boolean;
  popupFooterText?: string;
  lockMode?: string;
  slug?: string;
  vcardMode?: string;
  vcardOrg?: string;
  vcardJob?: string;
  vcardLayout?: unknown[];
  vcardPhoto?: string;
  vcardBirthday?: string;
  vcardNote?: string;
  vcardLayoutJson?: string;
}): boolean {
  return !!(
    d.titleValue?.trim() ||
    d.urlValue?.trim() ||
    d.descValue?.trim() ||
    d.imageValue?.trim() ||
    d.popupText?.trim() ||
    d.ctaLabel?.trim() ||
    (Array.isArray(d.ctaExtra) &&
      d.ctaExtra.some((e) => !!e && typeof e === "object" && typeof (e as { label?: unknown }).label === "string" && ((e as { label: string }).label).trim())) ||
    (Array.isArray(d.containerItems) &&
      d.containerItems.some((e) => !!e && typeof e === "object" && typeof (e as { label?: unknown }).label === "string" && ((e as { label: string }).label).trim())) ||
    (Array.isArray(d.faqItems) &&
      d.faqItems.some((e) => !!e && typeof e === "object" && typeof (e as { q?: unknown }).q === "string" && ((e as { q: string }).q).trim())) ||
    // Popup footer: the enabled flag alone is content (re-enabling with a
    // blank custom text still changes what the popup renders once saved).
    d.popupFooterEnabled ||
    d.popupFooterText?.trim() ||
    // Link-Lock: a chosen gate mode counts as content (the secret never
    // rides in drafts).
    !!d.lockMode?.trim() ||
    // Link-Lock: a chosen gate mode counts as content (the secret never rides
    // in drafts).
    !!d.lockMode?.trim() ||
    d.slug?.trim() ||
    // Custom vCard: the mode choice itself is content (a "custom" pick with
    // blank fields still produces a different downloaded card).
    d.vcardMode === "custom" ||
    d.vcardOrg?.trim() ||
    d.vcardJob?.trim() ||
    (Array.isArray(d.vcardLayout) && d.vcardLayout.length > 0) ||
    d.vcardPhoto?.trim() ||
    (Array.isArray(d.vcardLayout) && d.vcardLayout.length > 0) ||
    d.vcardPhoto?.trim() ||
    d.vcardBirthday?.trim() ||
    d.vcardNote?.trim() ||
    vcardLayoutHasContent(d.vcardLayoutJson)
  );
}
