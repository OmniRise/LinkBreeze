import type { LinkRow } from "@/server/queries";
import type { ThemeInput } from "@/lib/theme-tokens";
import { POPUP_BACKDROP_CLOSE, POPUP_CLOSE } from "@/components/public/build-popup-card";

/**
 * File links with inline PDF preview.
 *
 * The card is rendered by buildLinkCardHtml (full parity: featured badges,
 * thumbnails, pixel/gel skins) with the <a> swapped for a <button>. This
 * module owns the <dialog>: the PDF embeds via <object type="application/pdf">
 * — browsers with a PDF viewer render it inline; devices without one
 * (Android Chrome in embedded contexts) render the object's FALLBACK
 * content, so the dialog degrades gracefully without any runtime sniffing.
 * A persistent "Open" action below the stage covers every device either way.
 *
 * Preview is same-origin ONLY (site-relative path = an uploaded PDF served
 * by /api/uploads): cross-origin documents can refuse framing and the page
 * CSP deliberately keeps frame-src/object-src scoped, so external http(s)
 * file targets keep the classic download behavior.
 */

/** Escape attribute/HTML text for safe inline-HTML injection (output encoding). */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * A file link renders as a preview-dialog button only when the operator
 * enabled the inline preview AND the target is a site-relative path.
 * `//host/...` protocol-relative URLs are NOT same-origin — excluded.
 */
export function isFilePreviewLink(link: LinkRow): boolean {
  return (
    link.type === "file" &&
    link.filePreview === true &&
    typeof link.url === "string" &&
    link.url.startsWith("/") &&
    !link.url.startsWith("//")
  );
}

/**
 * Inline onclick for the preview card button: show the modal and beacon the
 * open event (same semantics as popup cards — every open counts).
 */
export function filePreviewOpenHandler(link: LinkRow): string {
  const parts = [
    `var d=document.getElementById('lb-file-${link.id}')`,
    "if(!d)return false",
    `navigator.sendBeacon('/api/track',JSON.stringify({type:'open',linkId:${link.id}}))`,
    "d.showModal()",
  ];
  return esc(parts.join(";"));
}

/**
 * Build the <dialog> for a file-preview card. Same structure as the
 * container dialog (content head + body), with the PDF stage and the
 * persistent Open action. The object's inner fallback renders only where
 * no inline PDF viewer exists.
 */
export function buildFilePreviewDialogHtml(
  link: LinkRow,
  theme?: ThemeInput,
): string {
  const description = (link.description ?? "").trim();
  const descHtml = description
    ? `<p class="lb-container-desc" style="font-size:var(--lb-font-size);color:var(--lb-text-muted);margin:6px 0 0">${esc(description)}</p>`
    : "";
  const src = esc(link.url);
  const skin = theme?.linkStyle ? ` data-lb-skin="${esc(theme.linkStyle)}"` : "";
  const actionStyle =
    "background:var(--lb-accent);color:var(--lb-btn-text);border:var(--lb-border-width) solid var(--lb-card-border);border-radius:var(--lb-card-radius)";

  return `<dialog id="lb-file-${link.id}" class="lb-popup-dialog lb-file-dialog"${skin} onclick="${POPUP_BACKDROP_CLOSE}">
  <div class="lb-popup-panel">
    <div class="lb-popup-content">
      <button type="button" class="lb-popup-close" onclick="${POPUP_CLOSE}" aria-label="Close">&#215;</button>
      <p class="lb-popup-title">${esc(link.title)}</p>
      ${descHtml}
    </div>
    <div class="lb-file-stage">
      <object class="lb-file-frame" data="${src}" type="application/pdf" aria-label="${esc(link.title)}">
        <div class="lb-file-fallback">
          <p>Inline preview is not available on this device.</p>
          <p class="lb-file-fallback-hint">Use the button below to open or download the PDF.</p>
        </div>
      </object>
    </div>
    <div class="lb-file-actions">
      <a class="lb-popup-cta lb-gel-btn lb-pixel-clip lb-pixel-shadow" href="${src}" target="_blank" rel="noopener noreferrer" style="${actionStyle}">Open PDF &#8599;</a>
    </div>
  </div>
</dialog>`;
}
