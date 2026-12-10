/**
 * Pure tokenizer behind the markdown editor's live "mirror" overlay: it splits
 * text into styled segments WITHOUT changing any characters. Concatenating all
 * segment texts reproduces the input byte-for-byte, so the overlay rendered
 * from these segments lines up 1:1 with the textarea underneath.
 *
 * Recognition mirrors the MarkdownLite renderer (src/components/public/
 * MarkdownLite.tsx) exactly — same split regex, same precedence, same
 * fallbacks — because the mirror may only dim a marker when the public page
 * would actually consume it. A `**` still waiting for its closing pair renders
 * as ordinary text here and on the page, so the editor never suggests
 * formatting that would silently show up as literal asterisks.
 */

export type MirrorKind =
  | "text" // plain content
  | "marker" // markdown punctuation the renderer consumes (dimmed)
  | "bold" // **bold** content
  | "italic" // *italic* content
  | "code" // `code` content
  | "link" // [link text]
  | "url"; // the (https://...) target — hidden on the page, dimmed here

export interface MirrorSegment {
  text: string;
  kind: MirrorKind;
}

/** Only http(s) hrefs render as links — twin of MarkdownLite's isSafeHref. */
function isSafeHref(url: string): boolean {
  return /^https?:\/\/\S+$/i.test(url);
}

/**
 * Single-pass recursive inline tokenizer, the twin of MarkdownLite's
 * renderInline: link-first so `[text](url)` wins over the plain markers inside
 * it, and bold/italic re-parse their inner content so emphasis wrapping (or
 * containing) a link composes the same way. `plainKind` decides how plain runs
 * inside the current context render — heading lines hint at their larger page
 * rendering by passing "bold".
 */
function tokenizeInline(text: string, plainKind: MirrorKind, out: MirrorSegment[]): void {
  const regex = /(\[[^\]]+\]\([^)\s]+\)|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  const parts = text.split(regex).filter(Boolean);
  for (const part of parts) {
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link && isSafeHref(link[2])) {
      out.push({ text: "[", kind: "marker" });
      tokenizeInline(link[1], "link", out);
      out.push({ text: "](", kind: "marker" });
      out.push({ text: link[2], kind: "url" });
      out.push({ text: ")", kind: "marker" });
    } else if (part.startsWith("**") && part.endsWith("**")) {
      out.push({ text: "**", kind: "marker" });
      tokenizeInline(part.slice(2, -2), "bold", out);
      out.push({ text: "**", kind: "marker" });
    } else if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      out.push({ text: "*", kind: "marker" });
      tokenizeInline(part.slice(1, -1), "italic", out);
      out.push({ text: "*", kind: "marker" });
    } else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      out.push({ text: "`", kind: "marker" });
      out.push({ text: part.slice(1, -1), kind: "code" });
      out.push({ text: "`", kind: "marker" });
    } else {
      out.push({ text: part, kind: plainKind });
    }
  }
}

function decorateLine(line: string, out: MirrorSegment[]): void {
  // MarkdownLite only trimEnd()s the line, so every prefix rule still has to
  // match at the literal start — checking the raw line is equivalent, and any
  // trailing whitespace stays plain text exactly like on the page.
  const trimmed = line.trimEnd();
  if (trimmed.startsWith("# ")) {
    out.push({ text: "# ", kind: "marker" });
    tokenizeInline(line.slice(2), "bold", out);
    return;
  }
  if (trimmed.startsWith("## ")) {
    out.push({ text: "## ", kind: "marker" });
    tokenizeInline(line.slice(3), "bold", out);
    return;
  }
  if (/^\d+\. /.test(trimmed)) {
    // MarkdownLite consumes everything up to ". " (the <ol> renumbers), so the
    // whole prefix — not just the matched digits — dims as consumed.
    const prefixLength = trimmed.indexOf(". ") + 2;
    out.push({ text: line.slice(0, prefixLength), kind: "marker" });
    tokenizeInline(line.slice(prefixLength), "text", out);
    return;
  }
  if (trimmed === "---") {
    out.push({ text: "---", kind: "marker" });
    out.push({ text: line.slice(3), kind: "text" });
    return;
  }
  if (trimmed.startsWith("- ")) {
    out.push({ text: "- ", kind: "marker" });
    tokenizeInline(line.slice(2), "text", out);
    return;
  }
  tokenizeInline(line, "text", out);
}

/**
 * Split text into line-level and inline segments. Newlines are emitted as
 * plain segments so the join invariant holds across lines.
 */
export function decorateMarkdown(text: string): MirrorSegment[] {
  const out: MirrorSegment[] = [];
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    if (index > 0) out.push({ text: "\n", kind: "text" });
    decorateLine(line, out);
  });
  return out;
}
