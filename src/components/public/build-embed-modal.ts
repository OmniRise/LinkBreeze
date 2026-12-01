import type { EmbedFrame} from "@/lib/embed-providers";
import { lucideIconSvg} from "@/components/public/build-link-card";
import { POPUP_BACKDROP_CLOSE, POPUP_CLOSE} from "@/components/public/build-popup-card";

/**
 * Embed modal tiles (#13 follow-up — click-to-open embeds).
 *
 * For modal-mode providers (TikTok 9:16 portrait, Cal.com bookings, Google
 * Forms, Tally — tall interactive documents) the public page renders a
 * themed preview tile; tapping opens a native <dialog> whose iframe src is
 * attached lazily, so no third-party contact happens until the visitor asks
 * for it — the same click-to-load contract as the #93 location popups.
 *
 * Zero client JS preserved: one inline onclick per tile (showModal + lazy
 * src attach + open beacon) and the shared backdrop/close handlers from the
 * popup-card module. The dialog reuses the .lb-popup-dialog/.lb-popup-panel
 * classes verbatim, so every theme (glass/gel/pixel + tokens) reaches it
 * without per-provider styling.
 */

/** Escape attribute/HTML text for safe inline-HTML injection (output encoding). */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Inline onclick for the preview tile: beacon, lazy-attach, open. */
function openHandler(dialogId: string, linkId: number): string {
  const parts = [
    `var d=document.getElementById('${dialogId}')`,
    "if(!d)return false",
    // Every open beacons — same semantics as the #93 popups and link clicks.
    `navigator.sendBeacon('/api/track',JSON.stringify({type:'open',linkId:${linkId}}))`,
    "var f=d.querySelector('iframe[data-src]')",
    "if(f&&!f.src)f.src=f.getAttribute('data-src')",
    "d.showModal()",
    "return false",
  ];
  return esc(parts.join(";"));
}

/**
/** Iframe sizing inside the dialog:
 * - portrait (TikTok 9:16): height capped to the viewport, width follows
  *   the ratio — never taller than 85vh, never wider than the screen.
 * - tall documents (Forms/Tally/Cal.com): fill the padded body (100%/100%)
  *   — an explicit width here would overflow the body's padding and pin the
 *   iframe to the dialog edges (bit 2026-11-24 with Cal.com); the DIALOG
 *   carries the size, the iframe fills whatever room the padding leaves.
 */
function frameStyle(embed: EmbedFrame): string {
  if (embed.aspect === "9 / 16") {
    return "height:min(80vh,640px);aspect-ratio:9/16;width:auto;max-width:100%;border:0;display:block;margin:0 auto";
  }
  return "width:100%;height:100%;border:0;display:block";
}

/**
 * Build the preview tile + hidden <dialog> for a modal-mode embed, as TWO
 * separate strings. The tile renders inside EmbedWidget's themed frame
 * (glass/gel/pixel wrapper) while the <dialog> MUST render OUTSIDE it:
 * the frame's backdrop-filter creates a containing block that traps
 * position:fixed, so a dialog nested there would center in the frame
 * instead of the viewport and overflow the screen (bit 2026-11-24).
 * `dialogId` must be unique per link (lb-embed-<id>).
 */
export function buildEmbedModalHtml(
  embed: EmbedFrame,
  title: string,
  linkId: number,
): { tile: string; dialog: string } {
  const dialogId = `lb-embed-${linkId}`;
  const icon = embed.icon ? lucideIconSvg(embed.icon, 22) : lucideIconSvg("play", 22);
  const label = embed.label ?? "Open";
  const skinStyle =
    embed.aspect === "9 / 16" ? "width:auto" : "width:min(92vw,720px);height:min(80vh,860px)";

  const tile = `<button type="button" class="lb-embed-open" onclick="${openHandler(dialogId, linkId)}" aria-haspopup="dialog" aria-controls="${dialogId}" aria-label="${esc(label)}: ${esc(title)}">
  <span class="lb-embed-open-icon">${icon ?? ""}</span>
  <span class="lb-embed-open-text">
    <span class="lb-embed-open-title">${esc(title)}</span>
    <span class="lb-embed-open-label">${esc(label)}</span>
  </span>
</button>`;

  const dialog = `<dialog id="${dialogId}" class="lb-popup-dialog lb-embed-dialog" style="${skinStyle}" onclick="${POPUP_BACKDROP_CLOSE}">
  <div class="lb-popup-panel">
    <button type="button" class="lb-popup-close" onclick="${POPUP_CLOSE}" aria-label="Close">&#215;</button>
    <div class="lb-embed-dialog-body">
      <iframe
        data-src="${esc(embed.src)}"
        title="${esc(title)}"
        class="lb-embed-frame"
        style="${frameStyle(embed)}"
        loading="lazy"
        sandbox="allow-scripts allow-same-origin allow-presentation"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowfullscreen
      ></iframe>
    </div>
  </div>
</dialog>`;

  return { tile, dialog };
}
