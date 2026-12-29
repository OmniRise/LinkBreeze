"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { getSession } from "@/lib/auth";
import { encodeCtaConfigForStorage, validateCtaButtons, type CtaButton } from "@/lib/cta-config";
import {
  encodeContainerConfigForStorage,
  validateContainerItems,
  type ContainerItem,
} from "@/lib/container-config";
import { encodeFaqConfigForStorage, type FaqItem } from "@/lib/faq-config";
import { containerSlugError, ctaSlugError } from "@/server/cta-slugs";
import { isLockMode, normalizeLockInput, decryptLockSecret } from "@/lib/lock";
import { requireInstanceAdmin } from "@/server/access";
import { demoGuard } from "@/lib/demo-guard";
import { isAllowedLinkUrl, buildMapsUrl, isMapsShortLink } from "@/lib/link-url";
import { z } from "zod";
import { linkSchema } from "@/lib/validation/link";
import { parsePopupFooterInput } from "@/lib/popup-footer";
import { encodeCtaConfigForStorage, validateCtaButtons, type CtaButton } from "@/lib/cta-config";
import { ctaSlugError } from "@/server/cta-slugs";
import { LOCALE_COOKIE } from "@/i18n/config";
import { fetchAndCacheFavicon, extractDomain } from "@/lib/favicon";
import { saveIconUpload, isLucideName, type IconMode } from "@/lib/link-icons";
import { fetchOgData } from "@/lib/og-fetcher";
import { recordAudit } from "@/server/audit";
import {
  encodeVCardLinkConfig,
  parseVCardDataPayload,
} from "@/lib/vcard-link";
import {
  createLink as createLinkQuery,
  updateLink as updateLinkQuery,
  deleteLink as deleteLinkQuery,
  getAllLinks,
  getPageById,
  getLink,
  getLinksByIds,
  reorderLinks as reorderLinksQuery,
  isSlugTaken,
  getCapabilitiesForUser,
  updateSetting,
} from "@/server/queries";
import { canEditPage } from "@/lib/ownership";
import {
  abConfigSchema,
  parseAbConfig,
  serializeAbConfig,
  AB_AUTO_PROMOTE_SETTING,
  type AbConfig,
  type AbStatus,
} from "@/lib/ab-test";
import {
  normalizeSlug,
  slugError,
  SLUG_ERRORS,
} from "@/lib/link-slug";
import {
  type ActionResult,
  validationError,
  unauthorizedError,
  notFoundError,
  forbiddenError,
  ErrorCode,
  logError,
} from "@/lib/errors";

async function requireAuth(): Promise<boolean> {
  const session = await getSession();
  return !!session;
}

/**
 * #124 page-ownership gate for link mutations. Resolves the target page
 * (explicit pageId, else the link's own page via getLink) and asserts the
 * session may EDIT it — capabilities from the role ROW. Admins and manage_all
 * roles pass for any page; owners only for their own. Pass linkId when the
 * mutation targets an existing link so the page is derived from that link
 * rather than a client-supplied pageId.
 */
async function assertLinkPageAccess(
  session: { userId: number; role?: string },
  opts: { pageId?: number; linkId?: number },
): Promise<ActionResult | null> {
  let pageId = opts.pageId;
  if (pageId == null && opts.linkId != null) {
    const link = await getLink(opts.linkId);
    if (!link) return notFoundError("Link not found");
    pageId = link.pageId;
  }
  if (pageId == null) {
    // No page specified — fall back to the default page (matches query-layer
    // defaulting for createLink with no pageId).
    const { getDefaultPage } = await import("@/server/queries");
    pageId = (await getDefaultPage()).id;
  }
  const page = await getPageById(pageId);
  if (!page) return notFoundError("Page not found");
  const { caps } = await getCapabilitiesForUser(session.userId);
  if (!canEditPage(caps, session, page)) {
    return forbiddenError("You do not have access to this page");
  }
  return null;
}

/**
 * Resolve the icon fields for a link save (#91).
 *
 * auto   → favicon fetch (existing behavior, unchanged)
 * lucide → validate the picked name, store it in links.icon
 * custom → persist the uploaded file, store its URL
 *
 * Returns null on validation failure so callers can return a typed error
 * without duplicating messages.
 */
async function resolveIconFields(
  formData: FormData,
  d: { iconMode: IconMode; icon?: string | null; type: string; url: string; autoIcon: boolean },
): Promise<
  | {
      ok: true;
      icon: string | null;
      iconUrl: string | null;
      customIconUrl: string | null;
      iconMode: IconMode;
    }
  | { ok: false; error: string }
> {
  // #87 dividers have no icon — force auto (which is a no-op for them since
  // the favicon fetch below is type-gated to "url" links anyway).
  if (d.type === "divider") {
    return { ok: true, icon: null, iconUrl: null, customIconUrl: null, iconMode: "auto" };
  }
  if (d.iconMode === "lucide") {
    const name = (d.icon ?? "").trim();
    if (!isLucideName(name)) return { ok: false, error: "Unknown icon selected" };
    return { ok: true, icon: name, iconUrl: null, customIconUrl: null, iconMode: "lucide" };
  }

  if (d.iconMode === "custom") {
    const file = formData.get("iconFile");
    if (file instanceof File && file.size > 0) {
      const saved = await saveIconUpload(file);
      if (!saved.ok) {
        return {
          ok: false,
          error:
            saved.error === "too-large"
              ? "Icon exceeds 512 KB"
              : saved.error === "bad-svg"
                ? "Icon SVG could not be sanitized"
                : "Unsupported icon format",
        };
      }
      return { ok: true, icon: null, iconUrl: null, customIconUrl: saved.url, iconMode: "custom" };
    }
    // No new file: keep any existing custom icon (edit dialog sends the
    // current URL back via iconCustomUrl).
    const existing = String(formData.get("iconCustomUrl") || "");
    if (existing.startsWith("/api/uploads/") && !existing.includes("..")) {
      return { ok: true, icon: null, iconUrl: null, customIconUrl: existing, iconMode: "custom" };
    }
    return { ok: false, error: "Upload an icon image or pick another mode" };
  }

  // auto (default): existing favicon behavior, unchanged.
  let iconUrl: string | null = null;
  if (d.autoIcon && d.type === "url" && extractDomain(d.url)) {
    iconUrl = await fetchAndCacheFavicon(d.url);
  }
  return { ok: true, icon: null, iconUrl, customIconUrl: null, iconMode: "auto" };
}

/**
 * #93 popup cards: normalize per-type fields before insert/update.
 * - location: raw place input → canonical Google Maps URL (pasted maps
 *   links pass through unchanged).
 * - text: URL is only the CTA target — empty means "no CTA button".
 * - ctaLabel: blank on location cards bakes the admin-locale default
 *   ("Ouvrir dans Google Maps"…) at save time, so the public page stays
 *   pure data with no locale lookup at render.
 * Returns the values to spread into the row write.
 */

/**
 * Follow a Google Maps short link (maps.app.goo.gl & friends) to its final
 * Maps URL at save time, so the stored URL — and with it the embedded map,
 * which short links can't serve — always points at a real maps page.
 * Bounded: 4s timeout, redirects followed, HTML never read. Failures keep
 * the short link (the /go/:id redirect still works; only the embed degrades).
 */
async function expandMapsShortLink(url: string): Promise<string> {
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      headers: { "user-agent": "Mozilla/5.0 (compatible; LinkBreeze/1.3)" },
      signal: AbortSignal.timeout(4000),
    });
    // Body is never used; release the connection immediately.
    try {
      await res.body?.cancel();
    } catch {
      /* already released */
    }
    return res.url || url;
  } catch {
    return url;
  }
}

async function resolvePopupFields(
  d: { type: string; url: string; ctaLabel?: string | null },
): Promise<{ url: string; ctaLabel: string | null }> {
  if (d.type === "embed" && isMapsShortLink(d.url)) {
    // Embed links with Maps short links expand exactly like location cards:
    // the stored URL becomes the resolved google.com/maps page, which the
    // embed registry renders keylessly (mapEmbedSrc). Failures keep the
    // short link — the widget degrades to the plain card, never a dead link.
    return { url: await expandMapsShortLink(d.url), ctaLabel: d.ctaLabel?.trim() || null };
  }
  if (d.type === "location") {
    // Bake the admin-locale default label at save time so the public page
    // renders pure data (no locale lookup at request time).
    let locale = "en";
    try {
      const jar = await cookies();
      locale = jar.get(LOCALE_COOKIE)?.value ?? "en";
    } catch {
      // cookie access can throw in some contexts — English fallback is fine
    }
    const raw = isMapsShortLink(d.url) ? await expandMapsShortLink(d.url) : d.url;
    return {
      url: buildMapsUrl(raw),
      ctaLabel: d.ctaLabel?.trim() || DEFAULT_MAPS_CTA_LABELS[locale] || DEFAULT_MAPS_CTA_LABELS.en,
    };
  }
  if (d.type === "text") {
    return { url: d.url, ctaLabel: d.ctaLabel?.trim() || null };
  }
  // #87 divider elements carry no URL or CTA — normalize to inert values.
  if (d.type === "divider") {
    return { url: "", ctaLabel: null };
  }
  // Container cards carry no URL of their own — the buttons live in the
  // container_config JSON, the url column stays empty (like divider).
  if (d.type === "container") {
    return { url: "", ctaLabel: null };
  }
  // FAQ cards carry no URL of their own — the Q&A list lives in the
  // faq_config JSON, the url column stays empty (like divider/container).
  if (d.type === "faq") {
    return { url: "", ctaLabel: null };
  }
  // Classic link types never carry popup fields.
  return { url: d.url, ctaLabel: null };
}

/** Fallback CTA label for location cards (#93), keyed by admin locale. */
const DEFAULT_MAPS_CTA_LABELS: Record<string, string> = {
  en: "Open in Google Maps",
  fr: "Ouvrir dans Google Maps",
  es: "Abrir en Google Maps",
};

/**
 * #96 — normalize + validate a submitted slug and check availability.
 * Empty input resolves to null (no slug — the column is optional).
 */
async function resolveRedirectSlug(
  raw: string | undefined,
  excludeLinkId?: number,
): Promise<{ ok: true; slug: string | null } | { ok: false; error: string }> {
  const normalized = normalizeSlug(raw ?? "");
  if (!normalized) return { ok: true, slug: null };
  const reason = slugError(normalized);
  if (reason) return { ok: false, error: SLUG_ERRORS[reason] };
  if (await isSlugTaken(normalized, excludeLinkId)) {
    return { ok: false, error: "This slug is already in use" };
  }
  return { ok: true, slug: normalized };
}

/**
 * Validate + encode the multi-CTA list. Fewer than two buttons collapse back
 * to the legacy single CTA columns (cta_config = NULL), so one-button links
 * keep the exact pre-feature storage shape. undefined = field absent (update
 * leaves the column untouched).
 */
async function resolveCtaConfig(
  buttons: CtaButton[] | undefined,
  linkUrl: string,
  linkId?: number,
): Promise<{ ok: true; value: string | null | undefined } | { ok: false; error: string }> {
  if (buttons === undefined) return { ok: true, value: undefined };
  if (!buttons.length) return { ok: true, value: null };
  const error = validateCtaButtons(buttons, linkUrl);
  if (error) return { ok: false, error };
  const slugError = await ctaSlugError(buttons, linkId !== undefined ? { linkId } : undefined);
  if (slugError) return { ok: false, error: slugError };
  return { ok: true, value: encodeCtaConfigForStorage(buttons) };
}

/**
 * Validate + encode the container item list. The column only ever carries
 * data for type="container" rows (encodeContainerConfigForStorage collapses
 * everything else to NULL), so converting a link away from container clears
 * its stale items. undefined = field absent (update leaves the column).
 */
async function resolveContainerConfig(
  items: ContainerItem[] | undefined,
  type: string,
  linkId?: number,
): Promise<{ ok: true; value: string | null | undefined } | { ok: false; error: string }> {
  if (items === undefined) return { ok: true, value: undefined };
  if (!items.length || type !== "container") return { ok: true, value: null };
  const error = validateContainerItems(items);
  if (error) return { ok: false, error };
  const itemSlugError = await containerSlugError(items, linkId !== undefined ? { linkId } : undefined);
  if (itemSlugError) return { ok: false, error: itemSlugError };
  return { ok: true, value: encodeContainerConfigForStorage(items, type) };
}

/**
 * Encode the FAQ item list. The column only ever carries data for
 * type="faq" rows (encodeFaqConfigForStorage collapses everything else to
 * NULL), so converting a link away from faq clears its stale items.
 * undefined = field absent (update leaves the column). Items carry no
 * urls/slugs, so there is no cross-field validation — the normalizer
 * drops anything invalid.
 */
function resolveFaqConfig(
  items: FaqItem[] | undefined,
  type: string,
): { ok: true; value: string | null | undefined } {
  if (items === undefined) return { ok: true, value: undefined };
  return { ok: true, value: encodeFaqConfigForStorage(items, type) };
}


export async function createLink(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  const parsed = linkSchema.safeParse({
    title: formData.get("title"),
    url: formData.get("url"),
    pageId: formData.get("pageId") || undefined,
    description: formData.get("description") || undefined,
    imageUrl: formData.get("imageUrl") || undefined,
    type: formData.get("type") || "url",
    isHighlighted: formData.get("isHighlighted"),
    isActive: formData.get("isActive"),
    scheduleStart: formData.get("scheduleStart") || undefined,
    scheduleEnd: formData.get("scheduleEnd") || undefined,
    autoIcon: formData.get("autoIcon") || undefined,
    cardStyle: formData.get("cardStyle") || undefined,
    iconMode: formData.get("iconMode") || undefined,
    icon: formData.get("icon") || undefined,
    popupText: formData.get("popupText") || undefined,
    ctaLabel: formData.get("ctaLabel") || undefined,
    ctaScheduleStart: formData.get("ctaScheduleStart") || undefined,
    ctaScheduleEnd: formData.get("ctaScheduleEnd") || undefined,
    // Multi-CTA list (JSON) — tri-state on update: absent keeps the column.
    ctaConfig: formData.has("ctaConfig") ? String(formData.get("ctaConfig")) : undefined,
    // Container items (JSON) — tri-state on update: absent keeps the column.
    containerConfig: formData.has("containerConfig") ? String(formData.get("containerConfig")) : undefined,
    // FAQ items (JSON) — tri-state on update: absent keeps the column.
    faqConfig: formData.has("faqConfig") ? String(formData.get("faqConfig")) : undefined,
    // File preview toggle (checkbox; unchecked boxes are not submitted).
    filePreview: formData.has("filePreview") ? String(formData.get("filePreview")) : false,
    // Link-Lock gate: the dialog submits lockMode on every save ('' = off).
    lockMode: formData.has("lockMode") ? String(formData.get("lockMode")) : undefined,
    lockSecret: formData.get("lockSecret") || undefined,
    lockPrompt: formData.has("lockPrompt") ? String(formData.get("lockPrompt")) : undefined,
    lockMinAge: formData.has("lockMinAge") ? String(formData.get("lockMinAge")) : undefined,
    lockTtlMin: formData.has("lockTtlMin") ? String(formData.get("lockTtlMin")) : undefined,
    // Custom vCard raw fields — encoded canonically below (create path).
    vcardOrganization: formData.get("vcardOrganization") || undefined,
    vcardJobTitle: formData.get("vcardJobTitle") || undefined,
    vcardEmail: formData.get("vcardEmail") || undefined,
    vcardPhone: formData.get("vcardPhone") || undefined,
    vcardAddress: formData.get("vcardAddress") || undefined,
    redirectSlug: formData.has("redirectSlug") ? String(formData.get("redirectSlug")) : undefined,
    sectionId: formData.get("sectionId") !== null ? formData.get("sectionId") : undefined,
  });
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? "Invalid input");
  }

  const session = await getSession();
  if (!session) return unauthorizedError();
  // #124: page-ownership gate — an owner may only add links to their own page.
  const access = await assertLinkPageAccess(session, { pageId: parsed.data.pageId });
  if (access) return access;

  const d = parsed.data;

  // #96 custom /go/ slug: validate + availability before any write.
  const slug = await resolveRedirectSlug(d.redirectSlug);
  if (!slug.ok) return validationError(slug.error);

  try {
    // Resolve the icon fields (favicon fetch / lucide pick / upload).
    const icons = await resolveIconFields(formData, d);
    if (!icons.ok) return validationError(icons.error);

    // For rich cards, auto-fetch OG data to pre-fill description and image
    // if the operator hasn't provided them manually.
    let description = d.description || null;
    let imageUrl = d.imageUrl || null;
    if (d.cardStyle === "rich" && d.type === "url" && extractDomain(d.url)) {
      const og = await fetchOgData(d.url);
      if (!description && og.description) description = og.description;
      if (!imageUrl && og.imageUrl) imageUrl = og.imageUrl;
    }

    // #93 popup cards: per-type URL + CTA label normalization.
    const popup = await resolvePopupFields(d);
    const ctaConfig = await resolveCtaConfig(d.ctaConfig, popup.url);
    if (!ctaConfig.ok) return validationError(ctaConfig.error);
    const containerConfig = await resolveContainerConfig(d.containerConfig, d.type);
    if (!containerConfig.ok) return validationError(containerConfig.error);
    const faqConfig = resolveFaqConfig(d.faqConfig, d.type);

    // Link-Lock: hash the secret before any write; a secret-mode gate without
    // a secret would be an unrecoverable lock, so reject it.
    if (isLockMode(d.lockMode) && d.lockMode !== "age" && !(d.lockSecret ?? "").trim()) {
      return validationError("A password or code is required for this gate type");
    }
    const lock = await normalizeLockInput({ mode: d.lockMode, secret: d.lockSecret });

    // Custom vCard: the dialog always submits vcardMode on vcard links.
    // Default mode (or a non-vcard type) stores NULL = page contact card.
    // vcardData (block rows JSON) wins over the legacy scalar fields.
    const vcardPayload =
      d.type === "vcard" && formData.get("vcardMode") === "custom"
        ? (parseVCardDataPayload(d.vcardData ?? null) ?? {
            organization: d.vcardOrganization ?? null,
            jobTitle: d.vcardJobTitle ?? null,
            phones: d.vcardPhone ? [{ value: d.vcardPhone, type: "cell" as const }] : [],
            emails: d.vcardEmail ? [{ value: d.vcardEmail }] : [],
            addresses: d.vcardAddress ? [{ street: d.vcardAddress }] : [],
          })
        : null;
    const vcardConfig = vcardPayload ? encodeVCardLinkConfig(vcardPayload) : null;

    await createLinkQuery({
      title: d.title,
      url: popup.url,
      pageId: d.pageId,
      description,
      imageUrl,
      type: d.type,
      isHighlighted: d.isHighlighted,
      isActive: d.isActive,
      autoIcon: d.autoIcon,
      icon: icons.icon,
      iconUrl: icons.iconUrl,
      customIconUrl: icons.customIconUrl,
      iconMode: icons.iconMode,
      cardStyle: d.cardStyle,
      sectionId: d.sectionId ?? null,
      scheduleStart: d.scheduleStart || null,
      scheduleEnd: d.scheduleEnd || null,
      // CTA time window: popup-only, null for classic link types.
      ctaScheduleStart: d.type === "text" || d.type === "location" ? (d.ctaScheduleStart || null) : null,
      ctaScheduleEnd: d.type === "text" || d.type === "location" ? (d.ctaScheduleEnd || null) : null,
      // #93 popup fields (null for classic link types).
      popupText: d.type === "text" || d.type === "location" ? (d.popupText || null) : null,
      ctaLabel: popup.ctaLabel,
      ctaConfig: ctaConfig.value ?? null,
      containerConfig: containerConfig.value ?? null,
      faqConfig: faqConfig.value ?? null,
      filePreview: d.filePreview,
      lockMode: lock.lockMode,
      lockSecretHash: lock.lockSecretHash,
      lockSecretEnc: lock.lockSecretEnc,
      lockMinAge: lock.lockMode === "age" ? (d.lockMinAge ?? null) : null,
      lockTtlMin: d.lockTtlMin ?? null,
      lockPrompt: (d.lockPrompt ?? "").trim() || null,
      // Protected popup footer (off by default; null pair for classic types).
      ...parsePopupFooterInput(
        {
          popupFooterEnabled: formData.get("popupFooterEnabled"),
          popupFooterSource: formData.get("popupFooterSource"),
          popupFooterText: formData.get("popupFooterText"),
        },
        d.type,
      ),
      ctaConfig: ctaConfig.value ?? null,
      redirectSlug: slug.slug,
      vcardConfig,
    });
    await recordAudit("link.created", d.title, { type: d.type });

    revalidatePath("/links");
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("createLink", err, { title: d.title, type: d.type });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

/**
 * Link-Lock admin reveal: decrypt the stored gate secret (AES-GCM with
 * SECRET_KEY) so the operator can look the PIN/password up. Owner-gated;
 * returns null when there is nothing stored or the blob cannot be decoded
 * (e.g. SECRET_KEY rotated) — never an error leak.
 */
export async function revealLockSecret(
  linkId: number,
): Promise<{ success: boolean; secret?: string | null }> {
  const session = await getSession();
  if (!session) return { success: false };
  const access = await assertLinkPageAccess(session, { linkId });
  if (access) return { success: false };
  const existing = await getLink(linkId);
  if (!existing?.lockSecretEnc) return { success: true, secret: null };
  return { success: true, secret: decryptLockSecret(existing.lockSecretEnc) };
}

export async function updateLink(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  const parsed = linkSchema.safeParse({
    id: formData.get("id") || undefined,
    title: formData.get("title"),
    url: formData.get("url"),
    description: formData.get("description") || undefined,
    imageUrl: formData.get("imageUrl") || undefined,
    type: formData.get("type") || "url",
    isHighlighted: formData.get("isHighlighted"),
    isActive: formData.get("isActive"),
    scheduleStart: formData.get("scheduleStart") || undefined,
    scheduleEnd: formData.get("scheduleEnd") || undefined,
    autoIcon: formData.get("autoIcon") || undefined,
    cardStyle: formData.get("cardStyle") || undefined,
    iconMode: formData.get("iconMode") || undefined,
    icon: formData.get("icon") || undefined,
    popupText: formData.get("popupText") || undefined,
    ctaLabel: formData.get("ctaLabel") || undefined,
    ctaScheduleStart: formData.get("ctaScheduleStart") || undefined,
    ctaScheduleEnd: formData.get("ctaScheduleEnd") || undefined,
    // Multi-CTA list (JSON) — tri-state on update: absent keeps the column.
    ctaConfig: formData.has("ctaConfig") ? String(formData.get("ctaConfig")) : undefined,
    // Container items (JSON) — tri-state on update: absent keeps the column.
    containerConfig: formData.has("containerConfig") ? String(formData.get("containerConfig")) : undefined,
    // FAQ items (JSON) — tri-state on update: absent keeps the column.
    faqConfig: formData.has("faqConfig") ? String(formData.get("faqConfig")) : undefined,
    // File preview toggle (checkbox; unchecked boxes are not submitted).
    filePreview: formData.has("filePreview") ? String(formData.get("filePreview")) : false,
    // Link-Lock gate: the dialog submits lockMode on every save ('' = off).
    lockMode: formData.has("lockMode") ? String(formData.get("lockMode")) : undefined,
    lockSecret: formData.get("lockSecret") || undefined,
    lockPrompt: formData.has("lockPrompt") ? String(formData.get("lockPrompt")) : undefined,
    lockMinAge: formData.has("lockMinAge") ? String(formData.get("lockMinAge")) : undefined,
    lockTtlMin: formData.has("lockTtlMin") ? String(formData.get("lockTtlMin")) : undefined,
    // Custom vCard raw fields (update path — encoded canonically below).
    vcardData: formData.has("vcardData") ? String(formData.get("vcardData")) : undefined,
    vcardOrganization: formData.get("vcardOrganization") || undefined,
    vcardJobTitle: formData.get("vcardJobTitle") || undefined,
    vcardEmail: formData.get("vcardEmail") || undefined,
    vcardPhone: formData.get("vcardPhone") || undefined,
    vcardAddress: formData.get("vcardAddress") || undefined,
    // #96 TRI-STATE: field present = write the slug (empty string clears it —
    // a deleted slug is a legitimate save); absent from the form = unchanged.
    redirectSlug: formData.has("redirectSlug") ? String(formData.get("redirectSlug")) : undefined,
    sectionId: formData.get("sectionId") !== null ? formData.get("sectionId") : undefined,
  });
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? "Invalid input");
  }
  if (!parsed.data.id) {
    return validationError("Missing link id");
  }

  const session = await getSession();
  if (!session) return unauthorizedError();
  // #124: page-ownership gate — an owner may only edit links on their own page.
  const access = await assertLinkPageAccess(session, { linkId: Number(parsed.data.id) });
  if (access) return access;

  const d = parsed.data;

  // #96 custom /go/ slug: validate + availability (excluding this link's own
  // row) when the field was submitted.
  let redirectSlug: string | null | undefined;
  if (formData.has("redirectSlug")) {
    const slug = await resolveRedirectSlug(d.redirectSlug, Number(d.id));
    if (!slug.ok) return validationError(slug.error);
    redirectSlug = slug.slug;
  }

  try {
    // Resolve the icon fields (favicon fetch / lucide pick / upload).
    const icons = await resolveIconFields(formData, d);
    if (!icons.ok) return validationError(icons.error);

    // For rich cards, auto-fetch OG data to pre-fill description and image
    // if the operator hasn't provided them manually.
    let description = d.description || null;
    let imageUrl = d.imageUrl || null;
    if (d.cardStyle === "rich" && d.type === "url" && extractDomain(d.url)) {
      const og = await fetchOgData(d.url);
      if (!description && og.description) description = og.description;
      if (!imageUrl && og.imageUrl) imageUrl = og.imageUrl;
    }

    // #93 popup cards: per-type URL + CTA label normalization.
    const popup = await resolvePopupFields(d);
    const ctaConfig = await resolveCtaConfig(d.ctaConfig, popup.url, Number(d.id));
    if (!ctaConfig.ok) return validationError(ctaConfig.error);
    const containerConfig = await resolveContainerConfig(d.containerConfig, d.type, Number(d.id));
    if (!containerConfig.ok) return validationError(containerConfig.error);
    const faqConfig = resolveFaqConfig(d.faqConfig, d.type);

    // Link-Lock: present lockMode = write the gate; absent = unchanged.
    // Secret modes still require a secret here only when creating the gate
    // (empty secret + existing hash keeps the stored one).
    let lock: import("@/lib/lock").NormalizedLock | undefined;
    if (formData.has("lockMode")) {
      const existing = await getLink(Number(d.id));
      if (isLockMode(d.lockMode) && d.lockMode !== "age" && !(d.lockSecret ?? "").trim() && !existing?.lockSecretHash) {
        return validationError("A password or code is required for this gate type");
      }
      lock = await normalizeLockInput({
        mode: d.lockMode,
        secret: d.lockSecret,
        existingHash: existing?.lockSecretHash ?? null,
        existingEnc: existing?.lockSecretEnc ?? null,
      });
    }

    // Custom vCard, TRI-STATE like the slug: the dialog submits vcardMode on
    // every vcard save, so present = write (custom → canonical JSON; default
    // → NULL = page contact card); absent (older clients, REST API partial
    // forms) = unchanged.
    const vcardModePresent = formData.has("vcardMode");
    const vcardPayload =
      vcardModePresent && d.type === "vcard" && formData.get("vcardMode") === "custom"
        ? (parseVCardDataPayload(d.vcardData ?? null) ?? {
            organization: d.vcardOrganization ?? null,
            jobTitle: d.vcardJobTitle ?? null,
            phones: d.vcardPhone ? [{ value: d.vcardPhone, type: "cell" as const }] : [],
            emails: d.vcardEmail ? [{ value: d.vcardEmail }] : [],
            addresses: d.vcardAddress ? [{ street: d.vcardAddress }] : [],
          })
        : null;
    const vcardConfig = vcardModePresent
      ? (vcardPayload ? encodeVCardLinkConfig(vcardPayload) : null)
      : undefined;

    await updateLinkQuery(Number(d.id), {
      title: d.title,
      url: popup.url,
      description,
      imageUrl,
      type: d.type,
      isHighlighted: d.isHighlighted,
      isActive: d.isActive,
      autoIcon: d.autoIcon,
      icon: icons.icon,
      iconUrl: icons.iconUrl,
      customIconUrl: icons.customIconUrl,
      iconMode: icons.iconMode,
      cardStyle: d.cardStyle,
      sectionId: d.sectionId ?? null,
      scheduleStart: d.scheduleStart || null,
      scheduleEnd: d.scheduleEnd || null,
      // CTA time window: popup-only, null for classic link types.
      ctaScheduleStart: d.type === "text" || d.type === "location" ? (d.ctaScheduleStart || null) : null,
      ctaScheduleEnd: d.type === "text" || d.type === "location" ? (d.ctaScheduleEnd || null) : null,
      // #93 popup fields (null for classic link types).
      popupText: d.type === "text" || d.type === "location" ? (d.popupText || null) : null,
      ctaLabel: popup.ctaLabel,
      ...(ctaConfig.value !== undefined ? { ctaConfig: ctaConfig.value } : {}),
      ...(containerConfig.value !== undefined
        ? { containerConfig: containerConfig.value }
        : {}),
      // FAQ items: tri-state like the container list. filePreview is ALWAYS
      // written — the dialog submits the checkbox state on every save, so
      // unchecking persists false like any other boolean.
      ...(faqConfig.value !== undefined ? { faqConfig: faqConfig.value } : {}),
      filePreview: d.filePreview,
      ...(lock
        ? {
            lockMode: lock.lockMode,
            lockSecretHash: lock.lockSecretHash,
            lockSecretEnc: lock.lockSecretEnc,
            lockMinAge: lock.lockMode === "age" ? (d.lockMinAge ?? null) : null,
            lockTtlMin: d.lockTtlMin ?? null,
            lockPrompt: (d.lockPrompt ?? "").trim() || null,
          }
        : {}),
      // Protected popup footer (off by default; null pair for classic types).
      // Always written — the dialog submits the checkbox on every popup save,
      // so unchecking persists the OFF pair like any other boolean.
      ...parsePopupFooterInput(
        {
          popupFooterEnabled: formData.get("popupFooterEnabled"),
          popupFooterSource: formData.get("popupFooterSource"),
          popupFooterText: formData.get("popupFooterText"),
        },
        d.type,
      ),
      ...(ctaConfig.value !== undefined ? { ctaConfig: ctaConfig.value } : {}),
      // #96: only included when the form carried the field (tri-state).
      ...(redirectSlug !== undefined ? { redirectSlug } : {}),
      ...(vcardConfig !== undefined ? { vcardConfig } : {}),
    });
    await recordAudit("link.updated", d.title, { id: Number(d.id) });

    revalidatePath("/links");
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("updateLink", err, { id: d.id, title: d.title });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

export async function deleteLink(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  const idStr = formData.get("id");
  if (!idStr) return validationError("Missing link id");
  const id = Number(idStr);
  if (Number.isNaN(id)) return validationError("Invalid link id");

  const session = await getSession();
  if (!session) return unauthorizedError();
  const access = await assertLinkPageAccess(session, { linkId: id });
  if (access) return access;

  try {
    await deleteLinkQuery(id);
    await recordAudit("link.deleted", String(id));
    revalidatePath("/links");
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("deleteLink", err, { id });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

export async function toggleLink(id: number): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  const all = await getAllLinks();
  const link = all.find((l) => l.id === id);
  if (!link) return notFoundError("Link not found");

  const session = await getSession();
  if (!session) return unauthorizedError();
  const access = await assertLinkPageAccess(session, { pageId: link.pageId });
  if (access) return access;

  try {
    await updateLinkQuery(id, { isActive: !link.isActive });
    revalidatePath("/links");
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("toggleLink", err, { id });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

export async function reorderLinks(orderedIds: number[]): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  if (!Array.isArray(orderedIds) || orderedIds.some((n) => typeof n !== "number")) {
    return validationError("Invalid order payload");
  }

  const session = await getSession();
  if (!session) return unauthorizedError();
  if (orderedIds.length > 0) {
    // #124 + security-audit CT-2: reorder is a bulk write — the first-id gate
    // left every other id unscoped. All ids in one reorder gesture belong to
    // ONE page's list in the UI, so resolve the batch, refuse anything that is
    // not exactly that shape (unknown id, mixed pages), then gate once.
    const rows = await getLinksByIds(orderedIds);
    const uniqueIds = new Set(orderedIds);
    const pageIds = new Set(rows.map((r) => r.pageId));
    if (rows.length !== uniqueIds.size || pageIds.size !== 1 || pageIds.has(null)) {
      return validationError("Invalid order payload");
    }
    const access = await assertLinkPageAccess(session, { pageId: rows[0].pageId as number });
    if (access) return access;
  }

  try {
    await reorderLinksQuery(orderedIds);
    revalidatePath("/links");
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("reorderLinks", err, { count: orderedIds.length });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

/**
 * #87: one-click divider element. Appends a type="divider" row (no URL, no
 * icon — just a thematic break the operator can then drag into place). The
 * title is a short label, not rendered visually on the public page.
 */
export async function createDivider(pageId?: number): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  const session = await getSession();
  if (!session) return unauthorizedError();
  const access = await assertLinkPageAccess(session, { pageId });
  if (access) return access;

  try {
    await createLinkQuery({
      title: "—",
      url: "",
      pageId,
      type: "divider",
      isActive: true,
      iconMode: "auto",
      autoIcon: false,
      cardStyle: "compact",
    });
    revalidatePath("/links");
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("createDivider", err, { pageId });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

/**
 * #96 — live slug availability check for the link dialog (debounced
 * client-side). Read-only: no demoGuard (nothing is mutated), but auth is
 * required so the endpoint can't be used to enumerate slugs anonymously.
 */
export async function checkSlugAvailability(
  raw: string,
  excludeLinkId?: number,
): Promise<{ success: boolean; error?: string; available?: boolean }> {
  if (!(await requireAuth())) return unauthorizedError();

  const normalized = normalizeSlug(raw);
  if (!normalized) return { success: true, available: false };
  const reason = slugError(normalized);
  if (reason) {
    return { success: true, available: false, error: SLUG_ERRORS[reason] };
  }
  const taken = await isSlugTaken(normalized, excludeLinkId);
  return taken
    ? { success: true, available: false, error: "This slug is already in use" }
    : { success: true, available: true };
}

// ─── #81 A/B testing ─────────────────────────────────────────────────────────

const abWeightsSchema = z.object({
  weightA: z.coerce.number().int().min(1).max(99),
});

/**
 * #81 — enable or update the A/B test on a URL-type link.
 *
 * Variant A is the link's own url (untouched); this action stores variant
 * B's destination, labels and integer weight (B = 100 - A). Re-saving an
 * existing test keeps its lifecycle status and winner — only pause/resume
 * and promote change those. Editing an ARCHIVED test reopens it as paused
 * (never silently restarts a finished test's split).
 */
export async function setAbTest(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  const id = Number(formData.get("id"));
  if (!Number.isFinite(id)) return validationError("Invalid link id");

  const link = await getLink(id);
  if (!link) return notFoundError("Link not found");
  const session = await getSession();
  if (!session) return unauthorizedError();
  // #124: page-ownership gate — an owner may only A/B-test links on their own page.
  const access = await assertLinkPageAccess(session, { pageId: link.pageId });
  if (access) return access;
  if (link.type !== "url") {
    return validationError("A/B tests are only available for URL links");
  }

  const rawWeightA = formData.get("weightA");
  const w = abWeightsSchema.safeParse({ weightA: rawWeightA ?? 50 });
  if (!w.success) {
    return validationError("Weight A must be a whole number between 1 and 99");
  }
  const weightA = w.data.weightA;
  const weightB = 100 - weightA;

  const urlB = String(formData.get("urlB") ?? "").trim();
  if (!urlB) return validationError("Variant B needs a destination URL");
  // SAME validator as the primary add-link path (repo security rule).
  if (!isAllowedLinkUrl("url", urlB)) {
    return validationError("Variant B must be an http(s) URL");
  }

  const labelA = String(formData.get("labelA") ?? "").trim() || null;
  const labelB = String(formData.get("labelB") ?? "").trim() || null;
  // Negative parity with abConfigSchema's .max(60) (#81 E.82): the editor
  // caps both inputs, but without this a direct action call could store a
  // config the schema refuses to parse — the test would then silently
  // degrade to NULL (hidden until re-saved).
  if (labelA && labelA.length > 60) {
    return validationError("Label A must be 60 characters or fewer");
  }
  if (labelB && labelB.length > 60) {
    return validationError("Label B must be 60 characters or fewer");
  }

  // E.2 time box: datetime-local values stored as-is (local wall-clock,
  // no TZ conversion — matches the schema comment). Empty = unbounded side.
  // The schema refines reject unparseable bounds and end-before-start.
  const startsAt = String(formData.get("startsAt") ?? "").trim() || null;
  const endsAt = String(formData.get("endsAt") ?? "").trim() || null;

  const existing = parseAbConfig(link.abConfig ?? null);
  const status: AbStatus = existing
    ? existing.status === "archived"
      ? "paused"
      : existing.status
    : "running";

  const config: AbConfig = {
    v: 1,
    status,
    labelA,
    labelB,
    urlB,
    weightA,
    weightB,
    winner: existing?.winner ?? null,
    startsAt,
    endsAt,
  };
  const validated = abConfigSchema.safeParse(config);
  if (!validated.success) {
    return validationError("Invalid A/B configuration");
  }

  try {
    await updateLinkQuery(id, { abConfig: serializeAbConfig(validated.data) });
    revalidatePath("/links");
    revalidatePath(`/links/${id}`);
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("setAbTest", err, { id });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

/** #81 — pause (revert to A, keep data) or resume a running test. */
export async function setAbTestStatus(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  const id = Number(formData.get("id"));
  if (!Number.isFinite(id)) return validationError("Invalid link id");
  const status = String(formData.get("status") ?? "");
  if (status !== "running" && status !== "paused") {
    return validationError("Invalid status");
  }

  const link = await getLink(id);
  if (!link) return notFoundError("Link not found");
  const session = await getSession();
  if (!session) return unauthorizedError();
  // #124: page-ownership gate — an owner may only manage tests on their own page.
  const access = await assertLinkPageAccess(session, { pageId: link.pageId });
  if (access) return access;
  const existing = parseAbConfig(link.abConfig ?? null);
  if (!existing) return validationError("This link has no A/B test");
  if (existing.status === "archived") {
    return validationError("An archived test cannot be restarted — set a new test instead");
  }

  try {
    await updateLinkQuery(id, {
      abConfig: serializeAbConfig({ ...existing, status }),
    });
    revalidatePath("/links");
    revalidatePath(`/links/${id}`);
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("setAbTestStatus", err, { id, status });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

/**
 * #81 — promote a variant to the permanent destination and archive the
 * test. Promoting A pins the current url; promoting B copies urlB into
 * links.url (the short URL/QR keep working — they point at /go/:id).
 * Labels, weights, urlB and all variant-labeled click rows stay as history.
 */
export async function promoteAbVariant(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  const id = Number(formData.get("id"));
  if (!Number.isFinite(id)) return validationError("Invalid link id");
  const winner = String(formData.get("winner") ?? "");
  if (winner !== "A" && winner !== "B") {
    return validationError("Winner must be A or B");
  }

  const link = await getLink(id);
  if (!link) return notFoundError("Link not found");
  const session = await getSession();
  if (!session) return unauthorizedError();
  // #124: page-ownership gate — an owner may only promote tests on their own page.
  const access = await assertLinkPageAccess(session, { pageId: link.pageId });
  if (access) return access;
  const existing = parseAbConfig(link.abConfig ?? null);
  if (!existing) return validationError("This link has no A/B test");

  try {
    if (winner === "B") {
      // Re-check the allowlist at promote time too — the config may predate
      // a validator tightening or come from a restored backup.
      if (!isAllowedLinkUrl("url", existing.urlB)) {
        return validationError("Variant B is no longer an allowed destination");
      }
      await updateLinkQuery(id, {
        url: existing.urlB,
        abConfig: serializeAbConfig({ ...existing, status: "archived", winner }),
      });
    } else {
      await updateLinkQuery(id, {
        abConfig: serializeAbConfig({ ...existing, status: "archived", winner }),
      });
    }
    revalidatePath("/links");
    revalidatePath(`/links/${id}`);
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("promoteAbVariant", err, { id, winner });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

/** #81 — remove the test entirely (config -> NULL). Click history keeps its
 *  variant labels; they just no longer render as an active/archived test. */
export async function removeAbTest(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  if (!(await requireAuth())) return unauthorizedError();

  const id = Number(formData.get("id"));
  if (!Number.isFinite(id)) return validationError("Invalid link id");

  const link = await getLink(id);
  if (!link) return notFoundError("Link not found");
  const session = await getSession();
  if (!session) return unauthorizedError();
  // #124: page-ownership gate — an owner may only remove tests on their own page.
  const access = await assertLinkPageAccess(session, { pageId: link.pageId });
  if (access) return access;
  if (!parseAbConfig(link.abConfig ?? null)) {
    return validationError("This link has no A/B test");
  }

  try {
    await updateLinkQuery(id, { abConfig: null });
    revalidatePath("/links");
    revalidatePath(`/links/${id}`);
    revalidatePath("/");
    return { success: true };
  } catch (err) {
    logError("removeAbTest", err, { id });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

/**
 * #81 E.1 — global auto-promotion toggle (settings KV `abAutoPromote`).
 *
 * DEFAULT OFF: an operator who set up a manual test never gets it promoted
 * out from under them without opting in. When on, the throttled scanner in
 * src/server/ab-auto-promote.ts promotes any running test whose variant
 * clicks clear the minimum sample with a significant margin.
 */
export async function setAbAutoPromote(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  // Instance-wide setting (Settings → Data), not a per-link action —
  // admin-only like every other settings toggle (#124).
  const denied = await requireInstanceAdmin();
  if (denied) return denied;
  if (!(await getSession())) return unauthorizedError();

  const enabled = formData.get(AB_AUTO_PROMOTE_SETTING) === "on";
  try {
    await updateSetting(AB_AUTO_PROMOTE_SETTING, enabled ? "on" : "off");
    revalidatePath("/settings");
    return { success: true };
  } catch (err) {
    logError("setAbAutoPromote", err, { enabled });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}
