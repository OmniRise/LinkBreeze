import type { CSSProperties } from "react";
import { ArrowUpRight, ChevronRight, Waypoints } from "lucide-react";
import type { LinkRow } from "@/server/queries";
import type { ThemeInput } from "@/lib/theme-tokens";
import { revealAnimationStyle } from "@/lib/theme-tokens";
import {
  parseFlowConfig,
  resolveFlowAdvance,
} from "@/lib/flow-config";
import { PixelFrame } from "@/components/public/EmbedWidget";

interface FlowElementProps {
  link: LinkRow;
  /** `?f=&s=&o=` cursor for THIS page render (null = every flow on step 0). */
  flowCursor: { ref: number; step: number; option: number } | null;
  /** Public slug of the page — advancing options anchor back to it. */
  pageSlug: string;
  theme: ThemeInput;
  /** Stagger delay for this element, resolved by the page's flow. */
  baseDelayMs?: number;
  /** Resolved theme animation type — drives the reveal. */
  animationType?: string;
}

/**
 * Guided visitor flow element (roadmap #19): optional multi-step
 * "choose your path" screens on a public page, fully server-rendered.
 *
 * One screen renders at a time; the visitor's position lives entirely in
 * the URL (`?f=<block id>&s=<screen>&o=<option>`), so every option is a
 * plain server-rendered anchor — zero client JavaScript, back button and
 * deep links just work. Advancing options anchor back to the page with the
 * next cursor; terminal options ride /go (`?s=&o=`) so the outbound click
 * is counted without JS, exactly like classic link cards.
 *
 * A flow with no (or a corrupt) config renders NOTHING — same posture as
 * the feed cards: the page never breaks, the operator sees the state in
 * their own preview.
 */
export function FlowElement({
  link,
  flowCursor,
  pageSlug,
  theme,
  baseDelayMs = 0,
  animationType,
}: FlowElementProps) {
  const config = parseFlowConfig(link.flowConfig ?? null);
  if (!config || config.steps.length === 0) return null;

  // Resolve the screen this render shows: step 0 unless the cursor addresses
  // THIS flow with a valid advancing option. Any invalid cursor degrades to
  // step 0 rather than ever rendering a broken state.
  let stepIdx = 0;
  if (flowCursor && flowCursor.ref === link.id) {
    const advance = resolveFlowAdvance(config, flowCursor.step, flowCursor.option);
    if (advance !== null) stepIdx = advance;
  }
  const step = config.steps[stepIdx] ?? config.steps[0];

  const isPixel = theme.linkStyle === "pixel";
  const isGel = theme.linkStyle === "gel";
  const hoverEffect = theme.hoverEffect || theme.animationType || "lift";
  const revealStyle = revealAnimationStyle(animationType, baseDelayMs);
  const reveal = revealStyle?.animation ?? "";
  const delay = revealStyle ? revealStyle.animationDelay : undefined;

  const header = link.title ? (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "calc(var(--lb-btn-padding-x) / 2)",
        padding: "var(--lb-btn-padding-y) var(--lb-btn-padding-x)",
        borderBottom: "1px solid var(--lb-card-border)",
        color: "var(--lb-text)",
      }}
    >
      <Waypoints size={14} aria-hidden style={{ color: "var(--lb-accent)", flex: "0 0 auto" }} />
      <span style={{ fontWeight: 600 }}>{link.title}</span>
    </div>
  ) : null;

  const optionStyle: CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "calc(var(--lb-btn-padding-x) / 2)",
    width: "100%",
    padding: "var(--lb-btn-padding-y) var(--lb-btn-padding-x)",
    border: "var(--lb-border-width) solid var(--lb-card-border)",
    borderRadius: "var(--lb-card-radius)",
    background: "color-mix(in srgb, var(--lb-accent) 8%, var(--lb-card-bg))",
    color: "var(--lb-text)",
    textDecoration: "none",
    fontSize: "var(--lb-font-size)",
    fontWeight: 600,
    fontFamily: "var(--lb-card-font,inherit)",
    lineHeight: 1.4,
  };

  const list = (
    <div style={{ display: "flex", flexDirection: "column", gap: "calc(var(--lb-btn-padding-y) / 1.5)", padding: "var(--lb-btn-padding-y) var(--lb-btn-padding-x)" }}>
      {step.title ? (
        <p
          style={{
            margin: 0,
            color: "var(--lb-text)",
            fontSize: "var(--lb-font-size)",
            fontWeight: 600,
          }}
        >
          {step.title}
        </p>
      ) : null}
      {step.options.map((option, oi) =>
        option.url ? (
          // Terminal option: the outbound click is counted JS-free by the
          // /go redirect (same contract as classic link cards).
          <a
            key={`${oi}-${option.label}`}
            className="lb-flow-option"
            href={`/go/${link.id}?s=${stepIdx}&o=${oi}`}
            style={optionStyle}
          >
            <span>{option.label}</span>
            <ArrowUpRight size={16} aria-hidden style={{ opacity: 0.65, color: "var(--lb-accent)", flex: "0 0 auto" }} />
          </a>
        ) : (
          // Advancing option: plain anchor to the same page with the next
          // screen cursor — server-rendered navigation, no JS involved.
          <a
            key={`${oi}-${option.label}`}
            className="lb-flow-option"
            href={`/${pageSlug}?f=${link.id}&s=${stepIdx}&o=${oi}`}
            style={optionStyle}
          >
            <span>{option.label}</span>
            <ChevronRight size={16} aria-hidden style={{ opacity: 0.65, color: "var(--lb-accent)", flex: "0 0 auto" }} />
          </a>
        ),
      )}
    </div>
  );

  if (isPixel) {
    return (
      <div style={{ margin: "0 0 var(--lb-spacing)" }}>
        <PixelFrame reveal={reveal} delay={delay}>
          {header}
          {list}
        </PixelFrame>
      </div>
    );
  }

  return (
    <div
      data-hover={hoverEffect}
      aria-label={link.title || undefined}
      className={`overflow-hidden${isGel ? " lb-gel-embed" : ""}`}
      style={{
        animation: reveal || undefined,
        animationDelay: delay,
        background: "var(--lb-card-bg)",
        border: "var(--lb-border-width) solid var(--lb-card-border)",
        borderRadius: "var(--lb-card-radius)",
        backdropFilter: "blur(var(--lb-blur))",
        WebkitBackdropFilter: "blur(var(--lb-blur))",
        fontFamily: "var(--lb-card-font,inherit)",
        margin: "0 0 var(--lb-spacing)",
      }}
    >
      {header}
      {list}
    </div>
  );
}
