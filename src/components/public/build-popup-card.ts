import type { LinkRow } from "@/server/queries";
import { isAllowedLinkUrl, mapEmbedSrc } from "@/lib/link-url";
import { renderMarkdownLiteString } from "@/lib/markdown-lite-string";
import { resolvePopupFooter } from "@/lib/popup-footer";
import { isWithinScheduleWindow } from "@/lib/schedule";
import { ctaButtonHref, ctaButtonTarget, parseCtaConfig, type CtaButton } from "@/lib/cta-config";
import type { ThemeInput } from "@/lib/theme-tokens";

/**
 * #93 popup cards — text + location types.
 *
 * The card itself is rendered by buildLinkCardHtml (full parity: featured
 * badges, thumbnails, pixel/gel skins) with the <a> swapped for a <button>.
 * This module owns the <dialog> and its inline handlers.
 *
 * Zero client JS preserved: opening is one inline onclick that calls
 * showModal(), attaches the lazy map iframe src, and fires the open beacon —
 * the same inline-handler pattern as the sendBeacon click tracking on
 * classic cards. The dialog inherits the active theme through --lb-* tokens
 * and the skin rules in globals.css (glass/neon/pixel/gel).
 */

/** Escape attribute/HTML text for safe inline-HTML injection (output encoding). */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Default lucide icon per popup type (operator can override via #91 picker). */
export const DEFAULT_POPUP_ICON: Record<string, string> = {
  text: "align-left",
  location: "map-pin",
};

export function isPopupType(type: string): boolean {
  return type === "text" || type === "location";
}

/**
 * Inline onclick for the popup card button: show the modal, lazily attach
 * the map iframe src, and beacon the open event exactly once per page load
 * (data-opened guard mirrors how /go/:id + rate limits dedupe noise).
 */
export function popupOpenHandler(link: LinkRow): string {
  const embed = link.type === "location" && mapEmbedSrc(link.url);
  const parts = [
    `var d=document.getElementById('lb-popup-${link.id}')`,
    "if(!d)return false",
    // Every open beacons — same semantics as link-card clicks.
    `navigator.sendBeacon('/api/track',JSON.stringify({type:'open',linkId:${link.id}}))`,
  ];
  if (embed) {
    parts.push(
      "var f=d.querySelector('iframe[data-src]')",
      "if(f&&!f.src)f.src=f.getAttribute('data-src')",
    );
  }
  parts.push("d.showModal()");
  return esc(parts.join(";"));
}

/** Backdrop-tap close: only clicks on the dialog element itself, not content. */
export const POPUP_BACKDROP_CLOSE = esc("var t=event.target;if(t===this)this.close('x')");

/** Inline onclick for the × close button. */
export const POPUP_CLOSE = esc("this.closest('dialog').close('x')");

/**
 * Multi-CTA buttons: the stored list (cta_config) wins; NULL falls back to
 * the legacy single CTA (cta_label + url + cta_schedule_*). Expired buttons
 * and buttons without an allowed http(s) target are dropped at render time;
 * consecutive entries sharing a row value are grouped into one visual row.
 * Indexes refer to the STORED list, so /go?b=<index> stays stable even when
 * earlier buttons are filtered out.
 */
function buildPopupCtasHtml(link: LinkRow): string {
  const ref = link.redirectSlug || link.id;
  const config = parseCtaConfig(link.ctaConfig);
  const items: Array<{ label: string; target: string; index: number; row: number; button: CtaButton | null }> = [];

  if (config.length) {
    config.forEach((button, index) => {
      if (!isWithinScheduleWindow(button.scheduleStart, button.scheduleEnd)) return;
      const target = ctaButtonTarget(link.url, button, index);
      if (!target || !isAllowedLinkUrl("url", target)) return;
      items.push({ label: button.label, target, index, row: button.row, button });
    });
  } else {
    const label = (link.ctaLabel ?? "").trim();
    const target = link.url.trim();
    // CTA time window (separate from the link's own schedule): the button
    // only renders inside it. The card and the popup text stay visible
    // before and after, so an expired action never hides the information.
    if (label && target && isWithinScheduleWindow(link.ctaScheduleStart, link.ctaScheduleEnd)) {
      items.push({ label, target, index: -1, row: 0, button: null });
    }
  }
  if (!items.length) return "";

  // Group by row VALUE in first-appearance order. The editor allows a row
  // number to be re-used after another row; grouping only consecutive
  // entries would silently split such a row into two visual rows.
  const rows: typeof items[] = [];
  const rowByValue = new Map<number, typeof items>();
  for (const item of items) {
    let row = rowByValue.get(item.row);
    if (!row) {
      row = [];
      rowByValue.set(item.row, row);
      rows.push(row);
    }
    row.push(item);
  }

  const style =
    "background:var(--lb-accent);color:var(--lb-btn-text);border:var(--lb-border-width) solid var(--lb-card-border);border-radius:var(--lb-card-radius)";
  const rowsHtml = rows
    .map(
      (row) =>
        `<div class="lb-popup-cta-row">${row
          .map((item) => {
            // Stable button refs: vanity slug when set, else ?b=<id>.
            const href = item.button ? ctaButtonHref(ref, item.button) : `/go/${ref}`;
            return `<a class="lb-popup-cta lb-gel-btn lb-pixel-clip lb-pixel-shadow" href="${href}" target="_blank" rel="noopener noreferrer nofollow" style="${style}">${esc(item.label)}</a>`;
          })
          .join("")}</div>`,
    )
    .join("");
  const auto = rows.length === 1 ? " lb-popup-ctas-auto" : "";
  return `<div class="lb-popup-ctas${auto}">${rowsHtml}</div>`;
}

/**
 * Build the <dialog> for a popup card. Rendered once per card inside the
 * page tree (native dialogs are hidden until showModal()). Styling lives in
 * globals.css under .lb-popup-dialog / .lb-popup-panel. data-lb-skin carries
 * the theme's linkStyle so skin rules reach the dialog even where the
 * page-level mode classes (lb-gel-mode / lb-pixel-mode) don't apply.
 */
export function buildPopupDialogHtml(
  link: LinkRow,
  theme?: ThemeInput,
  pageFooterText?: string | null,
): string {
  const isLocation = link.type === "location";
  const mapSrc = isLocation ? mapEmbedSrc(link.url) : null;

  const body = (link.popupText ?? "").trim();
  const bodyHtml = body
    ? `<div class="lb-popup-body">${renderMarkdownLiteString(body)}</div>`
    : "";

  // Protected footer: muted block at the bottom, SEPARATE from the editable
  // body (source: the page's footerText or a per-link custom string). Same
  // markdown-lite subset as the body so a notice can carry a link.
  const footer = resolvePopupFooter(link, pageFooterText);
  const footerHtml = footer
    ? `<div class="lb-popup-footer">${renderMarkdownLiteString(footer)}</div>`
    : "";

  // CTA(s) — visually the email-capture subscribe button, verbatim recipe:
  // the same class stack (lb-gel-btn + lb-pixel-clip lb-pixel-shadow carry
  // the gel/pixel skins) and the same inline token styles the React form
  // uses, so the buttons can't drift apart across the 4 skins. Rides
  // /go/:ref?b=<index> so the click counts like any outbound link.
  const ctaHtml = buildPopupCtasHtml(link);

  // Location map: full-bleed at the top, src attached lazily on open so no
  // third-party contact happens until the visitor asks for it.
  const mapHtml = mapSrc
    ? `<div class="lb-popup-map-wrap"><iframe class="lb-popup-map" data-src="${esc(mapSrc)}" title="${esc(link.title)}" loading="lazy" allowfullscreen></iframe></div>`
    : "";

  const skin = theme?.linkStyle ? ` data-lb-skin="${esc(theme.linkStyle)}"` : "";

  return `<dialog id="lb-popup-${link.id}" class="lb-popup-dialog"${skin} onclick="${POPUP_BACKDROP_CLOSE}">
  <div class="lb-popup-panel">
    ${mapHtml}
    <div class="lb-popup-content">
      <button type="button" class="lb-popup-close" onclick="${POPUP_CLOSE}" aria-label="Close">&#215;</button>
      <p class="lb-popup-title">${esc(link.title)}</p>
      ${bodyHtml}
      ${footerHtml}
    </div>
    ${ctaHtml}
  </div>
</dialog>`;
}
