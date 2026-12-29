import type { LinkRow } from "@/server/queries";
import { isAllowedLinkUrl } from "@/lib/link-url";
import { isWithinScheduleWindow } from "@/lib/schedule";
import { containerItemHref, parseContainerConfig } from "@/lib/container-config";
import type { ThemeInput } from "@/lib/theme-tokens";
import { POPUP_BACKDROP_CLOSE, POPUP_CLOSE } from "@/components/public/build-popup-card";

/**
 * Container links — "buttons inside a button".
 *
 * The card itself is rendered by buildLinkCardHtml (full parity: featured
 * badges, thumbnails, pixel/gel skins) with the <a> swapped for a <button>,
 * exactly like the #93 popup cards. This module owns the <dialog>: the
 * container's items render as full-width buttons riding /go (click tracking
 * + per-item time windows are enforced server-side), so the dialog stays
 * zero-JS like every other public surface. Styling reuses the popup dialog
 * classes (.lb-popup-dialog / .lb-popup-panel / .lb-popup-cta) — the theme
 * tokens and the skin rules in globals.css apply unchanged.
 */

/** Escape attribute/HTML text for safe inline-HTML injection (output encoding). */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Default lucide icon for container cards (operator can override via #91). */
export const DEFAULT_CONTAINER_ICON = "folder";

/**
 * Inline onclick for the container card button: show the modal and beacon
 * the open event (same semantics as popup cards — every open counts).
 */
export function containerOpenHandler(link: LinkRow): string {
  const parts = [
    `var d=document.getElementById('lb-container-${link.id}')`,
    "if(!d)return false",
    `navigator.sendBeacon('/api/track',JSON.stringify({type:'open',linkId:${link.id}}))`,
    "d.showModal()",
  ];
  return esc(parts.join(";"));
}

/**
 * The container's buttons. Expired items and items without an allowed
 * http(s) target are dropped at render time (same rules as the popup CTAs);
 * /go re-verifies both, so a stale page can never redirect through a dead
 * or offline item.
 */
function buildContainerItemsHtml(link: LinkRow): string {
  const ref = link.redirectSlug || link.id;
  const items = parseContainerConfig(link.containerConfig).filter(
    (item) =>
      isWithinScheduleWindow(item.scheduleStart, item.scheduleEnd) &&
      !!item.url &&
      isAllowedLinkUrl("url", item.url),
  );
  if (!items.length) return "";

  const style =
    "background:var(--lb-accent);color:var(--lb-btn-text);border:var(--lb-border-width) solid var(--lb-card-border);border-radius:var(--lb-card-radius)";
  const rowsHtml = items
    .map(
      (item) =>
        `<div class="lb-popup-cta-row"><a class="lb-popup-cta lb-gel-btn lb-pixel-clip lb-pixel-shadow" href="${containerItemHref(ref, item)}" target="_blank" rel="noopener noreferrer nofollow" style="${style}">${esc(item.label)}</a></div>`,
    )
    .join("");
  return `<div class="lb-popup-ctas lb-popup-ctas-auto lb-container-list">${rowsHtml}</div>`;
}

/**
 * Build the <dialog> for a container card. Rendered once per card inside
 * the page tree (native dialogs are hidden until showModal()). Same
 * structure as the popup dialog: content head (close / title) plus the
 * item buttons; an optional description renders muted under the title.
 */
export function buildContainerDialogHtml(
  link: LinkRow,
  theme?: ThemeInput,
): string {
  const description = (link.description ?? "").trim();
  const descHtml = description
    ? `<p class="lb-container-desc" style="font-size:var(--lb-font-size);color:var(--lb-text-muted);margin:6px 0 0">${esc(description)}</p>`
    : "";
  const itemsHtml = buildContainerItemsHtml(link);
  const skin = theme?.linkStyle ? ` data-lb-skin="${esc(theme.linkStyle)}"` : "";

  return `<dialog id="lb-container-${link.id}" class="lb-popup-dialog lb-container-dialog"${skin} onclick="${POPUP_BACKDROP_CLOSE}">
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
