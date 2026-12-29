import type { LinkRow } from "@/server/queries";
import type { ThemeInput } from "@/lib/theme-tokens";
import { parseFaqConfig } from "@/lib/faq-config";
import { renderMarkdownLiteString } from "@/lib/markdown-lite-string";
import { POPUP_BACKDROP_CLOSE, POPUP_CLOSE } from "@/components/public/build-popup-card";

/**
 * FAQ links — expandable question/answer list in a dialog.
 *
 * The card is rendered by buildLinkCardHtml (full parity: featured badges,
 * thumbnails, pixel/gel skins) with the <a> swapped for a <button>, exactly
 * like the popup/container cards. This module owns the <dialog>: each item
 * renders as a native <details> element — the browser owns expand/collapse,
 * so the dialog stays zero-JS like every other public surface. Answers ride
 * the same markdown-lite renderer as popup bodies (escape-first, http(s)
 * links only — same trust model, operator-authored content). Styling reuses
 * the popup dialog classes (.lb-popup-dialog / .lb-popup-panel / .lb-popup-
 * body); the theme tokens and skin rules in globals.css apply unchanged.
 */

/** Escape attribute/HTML text for safe inline-HTML injection (output encoding). */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Default lucide icon for FAQ cards (operator can override via #91). */
export const DEFAULT_FAQ_ICON = "circle-help";

/**
 * Inline onclick for the FAQ card button: show the modal and beacon the
 * open event (same semantics as popup cards — every open counts).
 */
export function faqOpenHandler(link: LinkRow): string {
  const parts = [
    `var d=document.getElementById('lb-faq-${link.id}')`,
    "if(!d)return false",
    `navigator.sendBeacon('/api/track',JSON.stringify({type:'open',linkId:${link.id}}))`,
    "d.showModal()",
  ];
  return esc(parts.join(";"));
}

/**
 * The Q&A list. One <details> per item, all closed by default (multiple can
 * be open at once — native behavior, no JS to change it). Answers render as
 * markdown-lite inside an .lb-popup-body (bold/italic/code, lists, links);
 * empty answers collapse to a question-only row. Questions stay plain text.
 */
function buildFaqItemsHtml(link: LinkRow): string {
  const items = parseFaqConfig(link.faqConfig);
  if (!items.length) return "";
  const rows = items.map(
    (item) =>
      `<details class="lb-faq-item"><summary>${esc(item.q)}<span aria-hidden="true" class="lb-faq-chevron">&#8250;</span></summary>${
        item.a
          ? `<div class="lb-faq-answer lb-popup-body">${renderMarkdownLiteString(item.a)}</div>`
          : ""
      }</details>`,
  );
  return `<div class="lb-faq-list">${rows.join("")}</div>`;
}

/**
 * Build the <dialog> for a FAQ card. Rendered once per card inside the page
 * tree (native dialogs are hidden until showModal()). Same structure as the
 * container dialog: content head (close / title) plus the item list; an
 * optional description renders muted under the title.
 */
export function buildFaqDialogHtml(
  link: LinkRow,
  theme?: ThemeInput,
): string {
  const description = (link.description ?? "").trim();
  const descHtml = description
    ? `<p class="lb-container-desc" style="font-size:var(--lb-font-size);color:var(--lb-text-muted);margin:6px 0 0">${esc(description)}</p>`
    : "";
  const itemsHtml = buildFaqItemsHtml(link);
  const skin = theme?.linkStyle ? ` data-lb-skin="${esc(theme.linkStyle)}"` : "";

  return `<dialog id="lb-faq-${link.id}" class="lb-popup-dialog lb-faq-dialog"${skin} onclick="${POPUP_BACKDROP_CLOSE}">
  <div class="lb-popup-panel">
    <div class="lb-popup-content">
      <button type="button" class="lb-popup-close" onclick="${POPUP_CLOSE}" aria-label="Close">&#215;</button>
      <p class="lb-popup-title">${esc(link.title)}</p>
      ${descHtml}
    </div>
    ${itemsHtml}
  </div>
</dialog>`;
}
