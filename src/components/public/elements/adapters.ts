/**
 * Element adapters — lift the existing storage rows (links, forms,
 * link_sections) into `PageElement`s (see ./contract.ts). Pure data, no JSX:
 * the wave-2 block migration and backup/restore reuse these lifts, and the
 * tests import this module without dragging the component tree in.
 */
import {
  type ElementConfig,
  type FormWithFields,
  type LinkKind,
  type LinkRow,
  type PageElement,
  type SectionRow,
  LIFTED_LINK_TYPES,
} from "./contract";

/** Lift a link row: `embed`/`divider`/`calendar` become their own element types. */
export function linkToElement(row: LinkRow): PageElement {
  const position = {
    sectionId: row.sectionId ?? null,
    orderIndex: row.orderIndex ?? 0,
    zone: "flow" as const,
  };
  const schedule = { startAt: row.scheduleStart ?? null, endAt: row.scheduleEnd ?? null };
  if ((LIFTED_LINK_TYPES as readonly string[]).includes(row.type)) {
    const type =
      row.type === "embed" ? "embed" : row.type === "calendar" ? "calendar" : "divider";
    const config =
      type === "embed"
        ? ({ type: "embed", url: row.url, title: row.title, row } satisfies ElementConfig)
        : type === "calendar"
          ? ({ type: "calendar", title: row.title, row } satisfies ElementConfig)
          : ({ type: "divider", row } satisfies ElementConfig);
    return { key: `link:${row.id}`, type, position, schedule, config };
  }
  return {
    key: `link:${row.id}`,
    type: "link",
    position,
    schedule,
    config: { type: "link", kind: row.type as LinkKind, url: row.url, title: row.title, row },
  };
}

/** Lift a form (+ fields): zone from `placement`, no schedule today.
 *  Email capture V2: kind='subscribe' lifts to its own element type so the
 *  registry renders the EmailCapture-style markup, not FormBar/FormBlock. */
export function formToElement({ form, fields }: FormWithFields): PageElement {
  const position = {
    sectionId: form.sectionId ?? null,
    orderIndex: form.orderIndex ?? 0,
    zone: form.placement === "footer" ? "footer" as const : "flow" as const,
  };
  if (form.kind === "subscribe") {
    return {
      key: `form:${form.id}`,
      type: "subscribe_form",
      position,
      schedule: { startAt: null, endAt: null },
      config: { type: "subscribe_form", formId: form.id, title: form.title, row: { form, fields } },
    };
  }
  return {
    key: `form:${form.id}`,
    type: "intake_form",
    position,
    schedule: { startAt: null, endAt: null },
    config: { type: "intake_form", formId: form.id, title: form.title, row: { form, fields } },
  };
}

/** Lift a section row into its header element (header renders before items). */
export function sectionToHeaderElement(row: SectionRow): PageElement {
  return {
    key: `section_header:${row.id}`,
    type: "section_header",
    position: { sectionId: row.id, orderIndex: -1, zone: "flow" },
    schedule: { startAt: null, endAt: null },
    config: { type: "section_header", row },
  };
}

/** Build the footer-zone email-capture element (consent text is a setting). */
export function emailCaptureToElement(consentText: string | null): PageElement {
  return {
    key: "email_capture",
    type: "email_capture",
    position: { sectionId: null, orderIndex: -1, zone: "footer" },
    schedule: { startAt: null, endAt: null },
    config: { type: "email_capture", consentText },
  };
}

/**
 * Build the footer-zone message-form element (#10, async messaging inbox).
 * orderIndex -2 → renders just above the legacy email capture (-1) when
 * both are on. The toggle is instance-level (settings KV messageFormEnabled).
 */
export function messageFormToElement(params: {
  pageId: number;
  success: boolean;
}): PageElement {
  return {
    key: "message_form",
    type: "message_form",
    position: { sectionId: null, orderIndex: -2, zone: "footer" },
    schedule: { startAt: null, endAt: null },
    config: {
      type: "message_form",
      pageId: params.pageId,
      success: params.success,
    },
  };
}

/** Sort elements the way the flow renders them: (section), then order. */
export function byPosition(a: PageElement, b: PageElement): number {
  return a.position.orderIndex - b.position.orderIndex;
}
