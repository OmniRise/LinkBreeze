/**
 * Link form schema (#4 extraction) — THE single validation boundary for link
 * writes. Originally defined inside src/server/actions/links.ts; extracted so
 * the public REST API validates through exactly the same rules (isAllowedLinkUrl
 * scheme allowlist, per-type refinements) as the admin UI actions. Pure module:
 * no db imports, safe for client bundles and fixture tests.
 */
import { z } from "zod";
import { truthy } from "@/lib/utils";
import { isAllowedLinkUrl, buildMapsUrl } from "@/lib/link-url";
import { safeMediaUrl } from "@/lib/theme-schema";
import { normalizeScheduleValue } from "@/lib/schedule";
import { ctaConfigInputSchema, normalizeCtaButtons } from "@/lib/cta-config";
import {
  containerConfigInputSchema,
  normalizeContainerItems,
} from "@/lib/container-config";
import {
  faqConfigInputSchema,
  normalizeFaqItems,
} from "@/lib/faq-config";

/** Canonicalize a submitted window bound; undefined stays undefined (no write). */
const scheduleBound = z
  .string()
  .optional()
  .nullable()
  .transform((v) => (v === undefined ? undefined : normalizeScheduleValue(v)));

export const linkSchema = z
  .object({
    id: z.string().optional(),
    pageId: z.coerce.number().optional(),
    title: z.string().min(1, "Title is required").max(120),
    // Empty allowed for text popups with no CTA (refine below enforces the rest).
    url: z.string().max(2048),
    description: z.string().max(300).optional().nullable(),
    // safeMediaUrl: scheme allowlist (http(s)/site-relative) — the thumbnail
    // URL is rendered in <img src> on the public page (write-boundary defense,
    // same choke point as pages/theme media URLs).
    imageUrl: safeMediaUrl.optional().nullable(),
    type: z.enum(["url", "email", "phone", "whatsapp", "sms", "vcard", "file", "embed", "text", "location", "container", "faq", "custom", "divider"]).default("url"),
    // #93 popup cards: long body + optional CTA label (target = url column).
    popupText: z.string().max(5000).optional().nullable(),
    ctaLabel: z.string().max(80).optional().nullable(),
    // Protected popup footer: source NULL/off ('page' | 'custom') + the
    // custom text. Coherence (custom needs text) is normalized in
    // parsePopupFooterInput, not rejected here -- older clients may send
    // partial pairs and the stored state must stay valid.
    popupFooterSource: z.enum(["page", "custom"]).optional().nullable(),
    popupFooterText: z.string().max(300).optional().nullable(),
    // CTA time window: optional pair, independent of the link's own
    // schedule. The button renders only inside it; text/card are unaffected.
    ctaScheduleStart: scheduleBound,
    ctaScheduleEnd: scheduleBound,
    // Multi-CTA buttons: JSON string (admin form) or array (REST). Canonical
    // list out; cross-field URL/row checks run in validateCtaButtons.
    ctaConfig: ctaConfigInputSchema.optional().transform((v) =>
      v === undefined ? undefined : normalizeCtaButtons(v),
    ),
    // Container items: JSON string (admin form) or array (REST). Canonical
    // list out; cross-field URL/slug checks run in validateContainerItems.
    containerConfig: containerConfigInputSchema.optional().transform((v) =>
      v === undefined ? undefined : normalizeContainerItems(v),
    ),
    // FAQ items: JSON string (admin form) or array (REST). Canonical list
    // out; the normalizer drops anything invalid (same philosophy as
    // container/cta configs). Items carry no urls, so no cross-field checks.
    faqConfig: faqConfigInputSchema.optional().transform((v) =>
      v === undefined ? undefined : normalizeFaqItems(v),
    ),
    // File links with inline preview (checkbox). Absent = classic download.
    filePreview: z
      .union([z.string(), z.boolean()])
      .transform(truthy)
      .default(false),
    // Link-Lock gate (src/lib/lock.ts). lockSecret is the PLAIN secret —
    // write-only input, hashed by the action/API layer, never stored raw and
    // never echoed back. Empty mode = no gate.
    lockMode: z.string().max(10).optional(),
    lockSecret: z.string().max(200).optional(),
    lockPrompt: z.string().max(300).optional(),
    // Age gate: optional minimum age (birthdate proof). Empty string (the
    // form always sends it) = no minimum, plain confirmation button.
    lockTtlMin: z.preprocess(
      (v) => (v === "" || v === null || v === undefined ? null : v),
      z.coerce.number().int().min(0).max(5256000).nullable().optional(),
    ),
    lockMinAge: z.preprocess(
      (v) => (v === "" || v === null || v === undefined ? null : v),
      z.coerce.number().int().min(1).max(99).nullable().optional(),
    ),
    // Custom vCard: raw per-link contact fields. The action layer encodes
    // them canonically (encodeVCardLinkConfig) — only vcard links store any.
    // vCard 2.0: the dialog submits the full block rows as one JSON string
    // (vcardData). The action layer parses it defensively
    // (parseVCardDataPayload) and encodes canonically — the legacy scalar
    // fields below stay the fallback for older clients / REST partials.
    vcardData: z.string().max(20000).optional().nullable(),
    vcardOrganization: z.string().max(120).optional().nullable(),
    vcardJobTitle: z.string().max(120).optional().nullable(),
    vcardEmail: z.string().max(200).optional().nullable(),
    vcardPhone: z.string().max(60).optional().nullable(),
    vcardAddress: z.string().max(300).optional().nullable(),
    isHighlighted: z
      .union([z.string(), z.boolean()])
      .transform(truthy)
      .default(false),
    isActive: z
      .union([z.string(), z.boolean()])
      .transform(truthy)
      .default(true),
    scheduleStart: scheduleBound,
    scheduleEnd: scheduleBound,
    autoIcon: z
      .union([z.string(), z.boolean()])
      .transform(truthy)
      .default(true),
    // Icon system (#91): auto = favicon fetch, lucide = picked icon name,
    // custom = uploaded image (file arrives as "iconFile" in FormData).
    iconMode: z.enum(["auto", "lucide", "custom"]).default("auto"),
    icon: z.string().max(64).optional().nullable(),
    cardStyle: z.enum(["compact", "rich"]).default("compact"),
    // Form data sends an empty string when "No section" is selected; coerce
    // that to null before numeric parsing, otherwise Number("") === 0 and the
    // insert fails on the section_id foreign key (issue #86).
    sectionId: z.preprocess(
      (v) => (v === "" || v === null || v === undefined ? null : v),
      z.coerce.number().nullable().optional()
    ),
    // #96 custom /go/ slug — raw input here; normalization + validation +
    // availability run in resolveRedirectSlug after parse (the update path
    // needs the link id to exclude itself from the uniqueness check).
    redirectSlug: z.string().max(200).optional(),
  })
  // #93 popup cards: every non-text type needs a URL (text may leave it
  // empty when there is no CTA button). Runs before the scheme check so an
  // empty classic URL reports "URL is required", not a scheme error.
  // #87 dividers carry no URL at all — the title doubles as an accessible
  // name only when the operator provides one.
  // Native vCard links point at the page's own /api/vcard/<slug> route —
  // no URL input, the href is resolved at render time.
  .refine((link) => link.type === "text" || link.type === "divider" || link.type === "vcard" || link.type === "container" || link.type === "faq" || !!link.url.trim(), {
    path: ["url"],
    message: "URL is required",
  })
  .refine((link) => isAllowedLinkUrl(link.type, link.type === "location" ? buildMapsUrl(link.url) : link.url), {
    path: ["url"],
    message: "URL scheme is not allowed for this link type",
  })
  .refine((link) => link.type !== "divider" || isAllowedLinkUrl("divider", link.url), {
    path: ["url"],
    message: "URL scheme is not allowed for this link type",
  })
  .refine((link) => link.type !== "text" || !!(link.popupText ?? "").trim(), {
    path: ["popupText"],
    message: "Popup text is required",
  })
  // A CTA label without a target URL would render a dead button.
  .refine((link) => !link.ctaLabel?.trim() || link.type !== "text" || !!link.url.trim(), {
    path: ["url"],
    message: "CTA URL is required when a CTA label is set",
  });
