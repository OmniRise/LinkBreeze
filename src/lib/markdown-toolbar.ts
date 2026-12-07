/**
 * Pure edit algebra for the shared markdown editor (#popup text cards and the
 * privacy policy). No React, no DOM: every function takes the current text and
 * selection, and returns the region to replace plus the selection to restore.
 *
 * The dialect is the MarkdownLite subset: **bold**, *italic*, `code`,
 * [text](url), # h1, ## h2, - lists, 1. ordered lists, --- dividers.
 */

export interface MarkdownEdit {
  /** Region of the ORIGINAL text to replace. */
  replaceStart: number;
  replaceEnd: number;
  /** Text that replaces the region. */
  replacement: string;
  /** Selection to restore AFTER the replacement lands. */
  selStart: number;
  selEnd: number;
}

const LINK_TEXT_PLACEHOLDER = "link text";
const LINK_URL_PLACEHOLDER = "https://";

/**
 * Wrap or unwrap the selection with a symmetric marker (**, *, `).
 * Empty selection inserts marker+placeholder+marker with the placeholder
 * selected. If the selection is already exactly wrapped in the marker, the
 * markers are removed (toggle) instead of doubled.
 */
export function toggleWrap(
  text: string,
  start: number,
  end: number,
  marker: string,
  placeholder: string
): MarkdownEdit {
  if (start === end) {
    const replacement = marker + placeholder + marker;
    const selStart = start + marker.length;
    return {
      replaceStart: start,
      replaceEnd: end,
      replacement,
      selStart,
      selEnd: selStart + placeholder.length
    };
  }
  const before = text.slice(start - marker.length, start);
  const after = text.slice(end, end + marker.length);
  if (before === marker && after === marker) {
    const inner = text.slice(start, end);
    return {
      replaceStart: start - marker.length,
      replaceEnd: end + marker.length,
      replacement: inner,
      selStart: start - marker.length,
      selEnd: start - marker.length + inner.length
    };
  }
  const inner = text.slice(start, end);
  return {
    replaceStart: start,
    replaceEnd: end,
    replacement: marker + inner + marker,
    selStart: start + marker.length,
    selEnd: end + marker.length
  };
}

/**
 * Turn the selection (or an empty spot) into a [text](https://) link.
 * The URL placeholder is selected afterwards so the user can type over it.
 * Non-http links never render (MarkdownLite drops them), so https:// is the
 * honest default.
 */
export function insertLink(text: string, start: number, end: number): MarkdownEdit {
  const sel = text.slice(start, end);
  const linkText = sel.length > 0 && !sel.includes("\n") ? sel : LINK_TEXT_PLACEHOLDER;
  const replacement = `[${linkText}](${LINK_URL_PLACEHOLDER})`;
  const urlStart = start + linkText.length + 3; // "[" + text + "]("
  return {
    replaceStart: start,
    replaceEnd: end,
    replacement,
    selStart: urlStart,
    selEnd: urlStart + LINK_URL_PLACEHOLDER.length
  };
}

/**
 * Line-level transforms: h1, h2, bullet list, ordered list, divider.
 * Applies to every line touched by the selection. Non-empty lines get the
 * prefix; already-prefixed sets toggle OFF instead of doubling.
 * Ordered lists renumber sequentially (1., 2., 3. …).
 */
export function toggleLinePrefix(
  text: string,
  start: number,
  end: number,
  kind: "h1" | "h2" | "ul" | "ol" | "hr"
): MarkdownEdit {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  let lineEnd = text.indexOf("\n", end);
  if (lineEnd === -1) lineEnd = text.length;
  const region = text.slice(lineStart, lineEnd);
  const lines = region.split("\n");

  if (kind === "hr") {
    if (lines.length === 1 && lines[0].trim() === "---") {
      return { replaceStart: lineStart, replaceEnd: lineEnd, replacement: "", selStart: lineStart, selEnd: lineStart };
    }
    return {
      replaceStart: lineStart,
      replaceEnd: lineEnd,
      replacement: "---",
      selStart: lineStart,
      selEnd: lineStart + 3
    };
  }

  const prefixes: Record<"h1" | "h2" | "ul", string> = { h1: "# ", h2: "## ", ul: "- " };
  if (kind === "ol") {
    const allNumbered = lines.every((l) => l.trim() === "" || /^\d+\. /.test(l));
    let n = 1;
    const next = lines.map((l) => {
      if (l.trim() === "") return l;
      if (allNumbered) return l.replace(/^\d+\. /, "");
      return `${n++}. ${l}`;
    });
    const replacement = next.join("\n");
    return {
      replaceStart: lineStart,
      replaceEnd: lineEnd,
      replacement,
      selStart: lineStart,
      selEnd: lineStart + replacement.length
    };
  }

  const prefix = prefixes[kind];
  const nonEmpty = lines.filter((l) => l.trim() !== "");
  const allPrefixed = nonEmpty.length > 0 && nonEmpty.every((l) => l.startsWith(prefix));
  const next = lines.map((l) => {
    if (l.trim() === "") return l;
    if (allPrefixed) return l.slice(prefix.length);
    return prefix + l;
  });
  const replacement = next.join("\n");
  return {
    replaceStart: lineStart,
    replaceEnd: lineEnd,
    replacement,
    selStart: lineStart,
    selEnd: lineStart + replacement.length
  };
}
