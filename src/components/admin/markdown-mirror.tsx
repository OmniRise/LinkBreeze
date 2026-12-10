"use client";

/**
 * The live "mirror" that sits on top of a markdown editor's textarea: an
 * aria-hidden overlay rendering the exact same characters, but styled —
 * bold/italic/code/link text formatted, markdown punctuation dimmed — so the
 * field shows the formatting while it is being typed. The textarea's own
 * glyphs are transparent; the mirror carries the visible ones.
 *
 * Alignment is metric-safe by construction: segment text is byte-identical to
 * the textarea value (see markdown-decorate.ts), and every segment style
 * preserves text metrics — boldness is drawn with a text-stroke instead of a
 * heavier face (advance widths unchanged), code gets a pill background instead
 * of a font swap — so both layers wrap at the same points even inside long
 * wrapped paragraphs.
 *
 * The textarea's computed typography, padding, border and client box are
 * copied at runtime (the mirror never assumes caller classes), scroll is
 * synced on the textarea's scroll event, and a ResizeObserver re-syncs on
 * layout changes (dialog animations, responsive font sizes).
 */

import * as React from "react";

import { decorateMarkdown, type MirrorKind } from "@/lib/markdown-decorate";

/**
 * Metrics-preserving styles per segment kind. Nothing here may change glyph
 * advance widths (that would desynchronize the overlay from the textarea).
 * The code pill skips horizontal padding — inline padding would widen the
 * line and shift the wrap point.
 */
const SEGMENT_STYLES: Record<MirrorKind, React.CSSProperties> = {
  text: {},
  marker: { opacity: 0.4 },
  bold: { WebkitTextStroke: "0.55px currentColor", textShadow: "0 0 0.5px currentColor" },
  italic: { fontStyle: "italic" },
  code: {
    background: "color-mix(in srgb, var(--ring) 12%, transparent)",
    borderRadius: 3,
    boxDecorationBreak: "clone",
  },
  link: { color: "var(--ring)", textDecoration: "underline", textUnderlineOffset: "2px" },
  url: { opacity: 0.45 },
};

const TYPOGRAPHY_FIELDS = [
  // Base ink: the textarea declares this via its classes (text-muted-
  // foreground, defaults) — its glyphs are hidden with -webkit-text-fill-
  // color, which leaves `color` honest for exactly this copy.
  "color",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "letterSpacing",
  "lineHeight",
  "tabSize",
  "whiteSpace",
  "overflowWrap",
  "wordBreak",
  "wordSpacing",
  "textAlign",
  "textTransform",
] as const;

const PADDING_FIELDS = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;

const TRANSPARENT_INK = /^(transparent|rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0\s*\))$/;

interface MarkdownMirrorProps {
  /** The exact textarea value this mirror renders. */
  text: string;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
}

export function MarkdownMirror({ text, textareaRef, disabled }: MarkdownMirrorProps) {
  const mirrorRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);

  const sync = React.useCallback(() => {
    const ta = textareaRef.current;
    const mirror = mirrorRef.current;
    const content = contentRef.current;
    if (!ta || !mirror || !content) return;
    const cs = window.getComputedStyle(ta);
    for (const field of TYPOGRAPHY_FIELDS) {
      content.style[field] = cs[field];
    }
    // Guard against a transparent inherited ink (our own overrides or an
    // embedding that hides the field): walk up to the nearest painted color,
    // otherwise every plain segment would render invisible.
    if (TRANSPARENT_INK.test(cs.color)) {
      let node: HTMLElement | null = ta.parentElement;
      while (node) {
        const color = window.getComputedStyle(node).color;
        if (!TRANSPARENT_INK.test(color)) {
          content.style.color = color;
          break;
        }
        node = node.parentElement;
      }
    }
    for (const field of PADDING_FIELDS) {
      content.style[field] = cs[field];
    }
    // The mirror covers exactly the textarea's client box (border box minus
    // borders and scrollbar — clientWidth/clientHeight), so both layers wrap
    // at the same width even when a classic scrollbar takes its pixels.
    mirror.style.left = cs.borderLeftWidth;
    mirror.style.top = cs.borderTopWidth;
    mirror.style.width = `${ta.clientWidth}px`;
    mirror.style.height = `${ta.clientHeight}px`;
    mirror.style.borderRadius = cs.borderRadius;
    mirror.scrollTop = ta.scrollTop;
    mirror.scrollLeft = ta.scrollLeft;
  }, [textareaRef]);

  React.useLayoutEffect(() => {
    sync();
    const ta = textareaRef.current;
    if (!ta) return;
    const observer = new ResizeObserver(sync);
    observer.observe(ta);
    ta.addEventListener("scroll", sync, { passive: true });
    ta.addEventListener("focus", sync);
    window.addEventListener("resize", sync);
    return () => {
      observer.disconnect();
      ta.removeEventListener("scroll", sync);
      ta.removeEventListener("focus", sync);
      window.removeEventListener("resize", sync);
    };
  }, [sync, textareaRef]);

  // Value swaps (dialog reopened, form reset, undo) can move the textarea's
  // scroll position without a scroll event — re-align after every text change.
  React.useEffect(() => {
    const ta = textareaRef.current;
    const mirror = mirrorRef.current;
    if (ta && mirror) {
      mirror.scrollTop = ta.scrollTop;
      mirror.scrollLeft = ta.scrollLeft;
    }
  }, [text, textareaRef]);

  const segments = React.useMemo(() => decorateMarkdown(text), [text]);

  return (
    <div
      ref={mirrorRef}
      aria-hidden="true"
      className="pointer-events-none absolute select-none overflow-hidden"
      style={disabled ? { opacity: 0.5 } : undefined}
    >
      <div ref={contentRef} style={{ boxSizing: "border-box", width: "100%" }}>
        {segments.map((segment, i) =>
          segment.kind === "text" ? (
            <React.Fragment key={i}>{segment.text}</React.Fragment>
          ) : (
            <span key={i} style={SEGMENT_STYLES[segment.kind]}>
              {segment.text}
            </span>
          )
        )}
        {/* Zero-width space: keeps the final line box present when the text
            ends with a newline, exactly like the textarea's caret line. */}
        {"\u200B"}
      </div>
    </div>
  );
}
