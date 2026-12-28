/**
 * Element registry — the renderer map that turns a `PageElement` (see
 * ./contract.ts) into its component tree. Row→element lifts live in
 * ./adapters.ts.
 *
 * Byte-identical rule: the renderers below produce EXACTLY the JSX the public
 * page produced before the element interface — same components, same props,
 * same defaults (index={0} everywhere; stagger arrives through
 * `context.delayFor`). Any change here is user-facing and must be justified.
 */
import type { ReactNode } from "react";
import {
  type ElementConfig,
  type ElementRenderer,
  type ElementRenderContext,
  type ElementTypeId,
  type PageElement,
} from "./contract";
import { LinkCard } from "@/components/public/LinkCard";
import { DividerElement } from "@/components/public/DividerElement";
import { EmbedWidget } from "@/components/public/EmbedWidget";
import { EmailCapture } from "@/components/public/EmailCapture";
import { FormBar } from "@/components/public/FormBar";
import { FormBlock } from "@/components/public/FormBlock";
import { SubscribeCapture } from "@/components/public/SubscribeCapture";
import { SectionHeader } from "@/components/public/SectionHeader";
import { CalendarElement } from "@/components/public/CalendarElement";
import { FlowElement } from "@/components/public/FlowElement";

const renderLinkElement: ElementRenderer = (element, context) => {
  const config = element.config as Extract<ElementConfig, { type: "link" }>;
  return (
    <LinkCard
      link={config.row}
      index={0}
      baseDelayMs={context.delayFor(element)}
      theme={context.theme}
      pageSlug={context.pageSlug}
      page={context.page}
      origin={context.origin}
      pageFooterText={context.pageFooterText}
      socialProof={context.socialProof}
    />
  );
};

const renderEmbedElement: ElementRenderer = (element, context) => {
  const config = element.config as Extract<ElementConfig, { type: "embed" }>;
  return (
    <EmbedWidget
      url={config.url}
      title={config.title}
      linkId={config.row.id}
      index={0}
      baseDelayMs={context.delayFor(element)}
      animationType={context.animationType}
      theme={context.theme}
      requestHost={context.requestHost}
    />
  );
};

const renderDividerElement: ElementRenderer = (element, context) => {
  const config = element.config as Extract<ElementConfig, { type: "divider" }>;
  return (
    <DividerElement
      link={config.row}
      index={0}
      baseDelayMs={context.delayFor(element)}
      theme={context.theme}
    />
  );
};

/**
 * Calendar element (v1.7): the themed card or calendar-icon style per the
 * owner's display toggle; delay/stagger ride context.delayFor and the
 * theme rides context.theme, exactly like every other element.
 */
const renderCalendarElement: ElementRenderer = (element, context) => {
  const config = element.config as Extract<ElementConfig, { type: "calendar" }>;
  return (
    <CalendarElement
      link={config.row}
      baseDelayMs={context.delayFor(element)}
      theme={context.theme}
      pageSlug={context.pageSlug}
      animationType={context.animationType}
    />
  );
};

/**
 * Guided visitor flow (#19): the multi-step "choose your path" element.
 * Pure server component — the visitor's screen lives in the URL cursor
 * (context.flowCursor), every option is a plain anchor, zero client JS.
 */
const renderFlowElement: ElementRenderer = (element, context) => {
  const config = element.config as Extract<ElementConfig, { type: "flow" }>;
  return (
    <FlowElement
      link={config.row}
      flowCursor={context.flowCursor}
      pageSlug={context.pageSlug}
      theme={context.theme}
      baseDelayMs={context.delayFor(element)}
      animationType={context.animationType}
    />
  );
};

/**
 * Intake form. Flow placement = popup bar (auto-opens on ?fs=<id>).
 * Footer placement follows the owner's displayMode: inline renders the
 * static block (success state via ?fs=), otherwise the popup bar.
 */
const renderIntakeFormElement: ElementRenderer = (element, context) => {
  const config = element.config as Extract<ElementConfig, { type: "intake_form" }>;
  const { form, fields } = config.row;
  const autoOpen = context.autoOpenFormId === String(config.formId);
  if (element.position.zone === "footer" && form.displayMode === "inline") {
    return <FormBlock form={form} fields={fields} success={autoOpen} />;
  }
  return <FormBar form={form} fields={fields} autoOpen={autoOpen} />;
};

const renderSectionHeaderElement: ElementRenderer = (element, context) => {
  const config = element.config as Extract<ElementConfig, { type: "section_header" }>;
  return (
    <SectionHeader
      section={config.row}
      delayMs={context.delayFor(element)}
      animationType={context.animate ? context.animationType : "none"}
      alignment={context.theme.alignment as "left" | "center" | "right" | undefined}
    />
  );
};

/**
 * Email capture V2: a forms row with kind='subscribe' keeps the legacy
 * EmailCapture look (inline single email input + consent line) while running
 * on the standard intake-form engine — it renders inline in whatever zone the
 * owner placed it (footer default; moving it in the builder moves the block).
 */
const renderSubscribeFormElement: ElementRenderer = (element, context) => {
  const config = element.config as Extract<ElementConfig, { type: "subscribe_form" }>;
  const { form, fields } = config.row;
  const success = context.autoOpenFormId === String(config.formId);
  return <SubscribeCapture form={form} fields={fields} success={success} />;
};

const renderEmailCaptureElement: ElementRenderer = (element) => {
  const config = element.config as Extract<ElementConfig, { type: "email_capture" }>;
  return <EmailCapture consentText={config.consentText} />;
};

/** The closed renderer map — one renderer per element type, no fallback. */
export const elementRenderers: Record<ElementTypeId, ElementRenderer> = {
  link: renderLinkElement,
  embed: renderEmbedElement,
  divider: renderDividerElement,
  calendar: renderCalendarElement,
  flow: renderFlowElement,
  intake_form: renderIntakeFormElement,
  subscribe_form: renderSubscribeFormElement,
  section_header: renderSectionHeaderElement,
  email_capture: renderEmailCaptureElement,
};

/** Render any element through the registry (exhaustive — new types fail tsc). */
export function buildElementNode(element: PageElement, context: ElementRenderContext): ReactNode {
  const renderer = elementRenderers[element.type];
  return renderer(element, context);
}

// Compile-time completeness guard: the renderer map's keys are exactly the
// declared element types — a new ELEMENT_TYPES member without a renderer
// fails tsc here.
type _RendererKeys = keyof typeof elementRenderers;
const _assertRendererCoverage: Record<ElementTypeId, true> & Record<_RendererKeys, true> = {
  link: true,
  embed: true,
  divider: true,
  calendar: true,
  flow: true,
  intake_form: true,
  subscribe_form: true,
  section_header: true,
  email_capture: true,
};
void _assertRendererCoverage;
