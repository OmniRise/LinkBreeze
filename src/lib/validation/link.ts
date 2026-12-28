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
    type: z.enum(["url", "email", "phone", "whatsapp", "sms", "vcard", "file", "embed", "text", "location", "custom", "calendar", "flow", "divider"]).default("url"),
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
    // Calendar links (v1.7): raw event fields, encoded canonically by the
    // action layer (encodeCalendarLinkConfig) — only calendar links store any.
    calendarStart: z.string().max(40).optional().nullable(),
    calendarEnd: z.string().max(40).optional().nullable(),
    calendarTimezone: z.string().max(80).optional().nullable(),
    calendarLocation: z.string().max(300).optional().nullable(),
    calendarDisplay: z.enum(["card", "icon"]).optional(),
    calendarClick: z.enum(["download", "page"]).optional(),
    // Guided visitor flows (#19): the dialog submits the screens draft as
    // one JSON string; REST bodies may send the object directly. The action
    // layer canonicalizes it (encodeFlowConfig) — only flow links store any.
    flowConfig: z
      .union([z.string().max(20000), z.record(z.string(), z.unknown())])
      .optional()
      .nullable(),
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
  // Calendar links carry no URL either — the href resolves to the generated
  // .ics (or the calendar page) at render time.
  // Guided visitor flows (#19) carry no URL either — screen navigation
  // anchors to the page itself; terminal options carry their own URLs.
  .refine((link) => link.type === "text" || link.type === "divider" || link.type === "vcard" || link.type === "calendar" || link.type === "flow" || !!link.url.trim(), {
    path: ["url"],
    message: "URL is required",
  })
  // Calendar links need their event payload: start wall time + FIXED timezone
  // (encoded canonically by the action layer — validated for shape here).
  .refine((link) => link.type !== "calendar" || (!!link.calendarStart?.trim() && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(link.calendarStart)), {
    path: ["calendarStart"],
    message: "Event start is required",
  })
  .refine((link) => link.type !== "calendar" || !!link.calendarTimezone?.trim(), {
    path: ["calendarTimezone"],
    message: "Event timezone is required",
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
