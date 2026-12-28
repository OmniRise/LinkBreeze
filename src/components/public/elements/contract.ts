/**
 * Page element contract — the shared shape every public page element renders
 * through (wave-1 "page element interface"; roadmap "Now").
 *
 * Purpose: the wave-2 block migration (`blocks` table: type, content JSON,
 * orderIndex, isActive, schedule) must be able to re-shelf every element
 * without rewriting its renderer. This module declares that one contract:
 *
 *   - ELEMENT_TYPES  the closed set of element type ids (= future block types)
 *   - ElementConfig  the per-type config payload, discriminated on `type`
 *   - ElementSchedule / ElementPosition  the shared scheduling + flow fields
 *   - ElementRenderer  the render contract (element + context → ReactNode)
 *
 * Today the adapters (registry.tsx) lift the EXISTING storage rows (links,
 * forms, link_sections) into elements, so the public page renders through one
 * code path with zero user-facing change. Wave 2 swaps the row-backed
 * adapters for block rows — the renderers do not change.
 *
 * Runtime note: config payloads marked `row` carry a live DB row and are NOT
 * JSON-serializable; the JSON-able scalars beside them (url, title, ids,
 * kind) are the fields wave 2 stores in `blocks.content_json`.
 */
import type { links, linkSections, forms, formFields, pages } from "@/db/schema";
import type { ThemeInput } from "@/lib/theme-tokens";
import type { ReactNode } from "react";

export type LinkRow = typeof links.$inferSelect;
export type PageRow = typeof pages.$inferSelect;
export type SectionRow = typeof linkSections.$inferSelect;
export type FormRow = typeof forms.$inferSelect;
export type FormFieldRow = typeof formFields.$inferSelect;
export type FormWithFields = { form: FormRow; fields: FormFieldRow[] };

/** The closed element-type set. Wave-2 `blocks.type` values. */
export const ELEMENT_TYPES = [
  "link",
  "section_header",
  "divider",
  "embed",
  "calendar",
  "flow",
  "intake_form",
  "subscribe_form",
  "email_capture",
] as const;
export type ElementTypeId = (typeof ELEMENT_TYPES)[number];

/** Where in the page frame the element renders. */
export const ELEMENT_ZONES = ["flow", "footer"] as const;
export type ElementZone = (typeof ELEMENT_ZONES)[number];

/** Link `type` values that lift to their own element type (not plain links). */
export const LIFTED_LINK_TYPES = ["embed", "divider", "calendar", "flow"] as const;
export type LiftedLinkType = (typeof LIFTED_LINK_TYPES)[number];

/** Link `type` values that render as a LinkCard. */
export const LINK_KINDS = [
  "url",
  "email",
  "phone",
  "whatsapp",
  "sms",
  "vcard",
  "file",
  "text",
  "location",
  "custom",
] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** Shared schedule fields — every element carries them; NULL = always live. */
export interface ElementSchedule {
  /** ISO-ish datetime string (as stored) — element hidden before this. */
  startAt: string | null;
  /** ISO-ish datetime string (as stored) — element hidden after this. */
  endAt: string | null;
}

/** Where the element sits in the page flow (links' (section, order) scheme). */
export interface ElementPosition {
  /** NULL = uncategorized area. */
  sectionId: number | null;
  /** Sort key inside the section/zone. */
  orderIndex: number;
  /** Page-frame zone. */
  zone: ElementZone;
}

/**
 * Per-type config payload, discriminated on `type`.
 * `row` fields hold the live storage row the current renderer consumes
 * (runtime-only, not serialized). The scalar fields next to them are the
 * JSON-able surface wave 2 persists as `blocks.content_json`.
 */
export type ElementConfig =
  | {
      type: "link";
      kind: LinkKind;
      url: string;
      title: string;
      row: LinkRow;
    }
  | {
      type: "embed";
      url: string;
      title: string;
      row: LinkRow;
    }
  | {
      type: "calendar";
      title: string;
      row: LinkRow;
    }
  | {
      /** Guided visitor flows (#19): screens live in flowConfig; the row
       *  carries title + the parsed-by-renderer config. */
      type: "flow";
      title: string;
      row: LinkRow;
    }
  | {
      type: "divider";
      row: LinkRow;
    }
  | {
      type: "intake_form";
      formId: number;
      title: string;
      row: FormWithFields;
    }
  | {
      /** Email capture V2: a forms row with kind='subscribe' — renders with
       *  the legacy EmailCapture look (single email input + consent line). */
      type: "subscribe_form";
      formId: number;
      title: string;
      row: FormWithFields;
    }
  | {
      type: "section_header";
      row: SectionRow;
    }
  | {
      type: "email_capture";
      /** Setting value; NULL/empty → the component's default consent text. */
      consentText: string | null;
    };

/** One page element, storage-agnostic. */
export interface PageElement {
  /** Stable React key + identity (e.g. `link:42`, `form:7`). */
  key: string;
  type: ElementTypeId;
  position: ElementPosition;
  schedule: ElementSchedule;
  config: ElementConfig;
}

/** Everything a renderer needs besides the element itself. */
export interface ElementRenderContext {
  /** Resolved theme input for the page. */
  theme: ThemeInput;
  /** `theme.animationType || "lift"` — resolved once by the page. */
  animationType: string;
  /** Whether the theme animates at all. */
  animate: boolean;
  /** Visitor-visible host (Twitch embed parent); undefined = not resolvable. */
  requestHost?: string;
  /** Public slug of the page being rendered. */
  pageSlug: string;
  /** Page row + origin — build the vCard contact-card modal (link cards). */
  page?: PageRow | null;
  origin?: string;
  /** Page footerText — source for 'page' popup footers (link cards). */
  pageFooterText?: string | null;
  /** Social-proof badge policy for cards. */
  socialProof: { showLinks: boolean; min: number };
  /** `?fs=` form id (string) whose bar should auto-open, if any. */
  autoOpenFormId: string | null;
  /** Guided visitor flows (#19): the `?f=&s=&o=` cursor — which flow block,
   *  screen, and picked option the visitor advanced through. null = step 0. */
  flowCursor: { ref: number; step: number; option: number } | null;
  /** Stagger delay (ms) for this element, resolved by the page's flow. */
  delayFor(element: PageElement): number;
}

/** The render contract: element + context → ReactNode. */
export type ElementRenderer = (element: PageElement, context: ElementRenderContext) => ReactNode;

/**
 * Schedule gate shared by all elements. Links are filtered by their query
 * today; this helper is the single definition the wave-2 block resolver and
 * any new schedulable element must use, so "live" never drifts between
 * element kinds.
 */
export function isElementLive(schedule: ElementSchedule, now: Date = new Date()): boolean {
  if (schedule.startAt !== null && now.getTime() < Date.parse(schedule.startAt)) return false;
  if (schedule.endAt !== null && now.getTime() > Date.parse(schedule.endAt)) return false;
  return true;
}
