import type { LinkRow, PageRow } from "@/server/queries";
import { pageToVCardInput, type VCardInput } from "@/lib/wallet/vcard";
import { parseVCardLinkConfig } from "@/lib/vcard-link";
import type { VcardLayoutEntry } from "@/lib/vcard-fields";
import { blockDisplayLabel } from "@/lib/vcard-fields";
import { estimateStaticVCard } from "@/lib/vcard-static";
import type { ThemeInput } from "@/lib/theme-tokens";
import { POPUP_BACKDROP_CLOSE, POPUP_CLOSE } from "@/components/public/build-popup-card";
import { lucideIconSvg } from "@/components/public/lucide-svg";
import { getSocialIconSvg, detectPlatform } from "@/lib/social-icons";
import { renderMarkdownLiteString } from "@/lib/markdown-lite-string";

/**
 * vCard contact-card modal (2.2) — clicking a vcard link opens a digital
 * contact card instead of triggering a download.
 *
 * Same contract as the text/location popups (build-popup-card): a
 * server-rendered <dialog>, zero framework JS — opening is one inline
 * onclick (showModal + open beacon); the block-selection sync + pick
 * toggle are two tiny idempotent inline helpers. The dialog inherits the
 * active theme through the popup classes (lb-popup-dialog / lb-popup-panel)
 * plus .lb-vcard-* rules in globals.css, so all 4 skins apply unchanged.
 *
 * Rendering is driven by ONE ordered layout (v4): field rows, custom
 * sections (headed boxes mixing field kinds), dividers and texts — in
 * exactly the order the operator arranged. Rows are REAL links the phone
 * understands: tel: dials, mailto: opens the mail app, an address opens
 * Google Maps, URLs/socials open the browser. Socials default to their
 * BRAND icon; every row can override via lucide pick or icon upload.
 *
 * The save section is ONE button. First press: expands the block
 * checkboxes (all selected, info text, no download). Second press:
 * downloads — the full card, or the adjusted subset via ?fields=.
 * The QR section
 * shows both flavors: dynamic (encodes the vCard URL) and static (mini
 * card IN the QR, size-guarded — too big renders a hint, never a broken
 * QR). Structure blocks (divider/text/section) are popup-only: never in
 * the VCF, never in the save selection.
 */

/** Escape attribute/HTML text for safe inline-HTML injection (output encoding). */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** tel: href whitelist — digits and phone punctuation only, never schemes. */
function telHref(value: string): string | null {
  const clean = value.replace(/[^0-9+().\s-]/g, "").trim();
  return clean ? `tel:${clean.replace(/\s+/g, "")}` : null;
}

/** mailto: href — plain single email, no display-name tricks. */
function mailtoHref(value: string): string | null {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
    ? `mailto:${encodeURIComponent(value.trim())}`
    : null;
}

/** http(s) only — anything else renders as plain text, not a link. */
function safeUrl(value: string): string | null {
  return /^https?:\/\//i.test(value.trim()) ? value.trim() : null;
}

/** Google Maps search URL for a structured address. */
function mapsHref(a: {
  street?: string | null;
  city?: string | null;
  zip?: string | null;
  country?: string | null;
}): string {
  const query = [a.street, a.zip, a.city, a.country]
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(", ");
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

const KIND_ICONS: Record<string, string> = {
  phone: "phone",
  email: "mail",
  address: "map-pin",
  url: "link",
  social: "share-2",
  birthday: "cake",
  note: "sticky-note",
};

/** Icon html for a layout row: upload > lucide override > brand > default. */
function rowIcon(
  kind: string,
  override?: string | null,
  iconUrl?: string | null,
  socialPlatform?: string,
): string {
  if (iconUrl) {
    return `<span class="lb-vcard-icon" aria-hidden="true"><img src="${esc(iconUrl)}" alt="" class="lb-vcard-icon-img"></span>`;
  }
  if (override && override.trim()) {
    const svg = lucideIconSvg(override.trim(), 16);
    if (svg) return `<span class="lb-vcard-icon" aria-hidden="true">${svg}</span>`;
  }
  if (kind === "social" && socialPlatform) {
    const detected = detectPlatform(socialPlatform);
    const brand = detected ? getSocialIconSvg(detected) : null;
    if (brand) return `<span class="lb-vcard-icon" aria-hidden="true">${brand}</span>`;
  }
  const svg = lucideIconSvg(KIND_ICONS[kind] ?? "link", 16);
  return `<span class="lb-vcard-icon" aria-hidden="true">${svg ?? ""}</span>`;
}

/** Inline onclick for the vcard card button (same semantics as popups). */
export function vcardOpenHandler(link: LinkRow): string {
  const parts = [
    `var d=document.getElementById('lb-vcard-${link.id}')`,
    "if(!d)return false",
    `navigator.sendBeacon('/api/track',JSON.stringify({type:'open',linkId:${link.id}}))`,
    "d.showModal()",
  ];
  return esc(parts.join(";"));
}

/**
 * Inline helpers — defined once, idempotent (multiple vcard dialogs share
 * them). lbVcardSync rewrites the "save selection" href from the checked
 * block tokens (zero checked disables the link); lbVcardPick toggles the
 * selection list.
 */
const VCARD_SCRIPTS = `<script>(function(){if(window.lbVcardSync)return;window.lbVcardSaveClick=function(a){if(!a.hasAttribute('data-lb-vcard-sel'))return true;var d=a.closest('dialog');if(!d)return true;if(!d.classList.contains('lb-vcard-selecting')){d.classList.add('lb-vcard-selecting');var x=d.querySelector('.lb-vcard-pick');if(x)x.hidden=false;var inputs=d.querySelectorAll('input[data-token]');for(var i=0;i<inputs.length;i++)inputs[i].checked=true;if(window.lbVcardSync)window.lbVcardSync(a);a.setAttribute('aria-expanded','true');return false;}return true;};window.lbVcardClosePick=function(el){var d=el.closest('dialog');if(!d)return;d.classList.remove('lb-vcard-selecting');var x=d.querySelector('.lb-vcard-pick');if(x)x.hidden=true;var a=d.querySelector('a[data-lb-vcard-sel]');if(a)a.setAttribute('aria-expanded','false');var inputs=d.querySelectorAll('input[data-token]');for(var i=0;i<inputs.length;i++)inputs[i].checked=true;if(window.lbVcardSync)window.lbVcardSync(a);};window.lbVcardSync=function(cb){var d=cb.closest('dialog');if(!d)return;var ts=[],n=0,inputs=d.querySelectorAll('input[data-token]');for(var i=0;i<inputs.length;i++){var el=inputs[i];if(el.checked){ts.push(el.getAttribute('data-token'));n++;}}var as=d.querySelectorAll('a[data-lb-vcard-sel]');if(!as.length)return;var base=d.getAttribute('data-lb-base')||(as[0].getAttribute('data-lb-base')||'');for(var j=0;j<as.length;j++){a=as[j];if(n===0){a.removeAttribute('href');a.setAttribute('aria-disabled','true');a.style.opacity='0.4';}else{a.removeAttribute('aria-disabled');a.style.opacity='';a.href=n===inputs.length?base:base+'&fields='+encodeURIComponent(ts.join(','));}var t=a.querySelector('[data-lb-vcard-label]');if(t)t.textContent=n===inputs.length?'Save contact (.vcf)':'Save '+n+' of '+inputs.length+' blocks (.vcf)';}var h=d.querySelector('.lb-vcard-save-hint');if(h)h.textContent=n===0?'Nothing selected — check at least one block.':n===inputs.length?'All '+inputs.length+' blocks are selected — adjust the list and press Save.':n+' of '+inputs.length+' blocks selected — press Save to download them.'};})();</script>`;

interface VcardDialogOptions {
  link: LinkRow;
  page: PageRow;
  origin: string;
  theme?: ThemeInput;
}

/**
 * Build the <dialog> for a vcard link. `link.vcardConfig` selects the
 * custom per-link card; anything else (NULL/malformed) serves the page's
 * own contact card — exactly the fallback chain the /api/vcard route uses,
 * so modal and download can never disagree.
 */
export function buildVcardDialogHtml(options: VcardDialogOptions): string {
  const { link, page, origin, theme } = options;

  const config = parseVCardLinkConfig(link.vcardConfig);
  const pageInput = pageToVCardInput(page, origin);

  let layout: VcardLayoutEntry[];
  let title: string;
  let input: VCardInput;
  if (config) {
    // Full-replace contract: a custom card WITHOUT social entries keeps
    // showing the page's social profiles (appended at the end).
    const hasSocials = config.layout.some((e) => e.kind === "social");
    layout = hasSocials
      ? config.layout
      : [
          ...config.layout,
          ...(pageInput.socials ?? []).map((s) => ({ kind: "social" as const, ...s })),
        ];
    title = link.title;
    input = {
      title: link.title,
      slug: page.slug,
      origin,
      organization: config.organization,
      jobTitle: config.jobTitle,
      birthday: config.birthday,
      note: config.note,
      layout,
      socials: pageInput.socials,
      photoUrl: pageInput.photoUrl,
      bio: null,
      nickname: null,
    };
  } else {
    // page card: socials are identity — append them as layout entries
    layout = [
      ...(pageInput.layout ?? []),
      ...(pageInput.socials ?? []).map((s) => ({ kind: "social" as const, ...s })),
    ];
    title = page.title || page.slug;
    input = pageInput;
  }
  const subtitle = [input.organization, input.jobTitle]
    .map((s) => (s ?? "").trim())
    .filter(Boolean)
    .join(" · ");

  const basePath =
    config && link.id
      ? `/api/vcard/${encodeURIComponent(page.slug)}?link=${link.id}`
      : `/api/vcard/${encodeURIComponent(page.slug)}`;

  // ─── Layout-driven rows + hidden pick list ───
  let rowsHtml = "";
  let pickHtml = "";
  let tokenIndex = 0;
  const kindCounters: Record<string, number> = {};

  const renderRow = (
    kind: string,
    href: string | null,
    label: string | null,
    value: string,
    external: boolean,
    token: string,
    iconOverride?: string | null,
    iconUrlOverride?: string | null,
    socialPlatform?: string,
  ) => {
    const hasLabel = !!label && label.trim() && label.trim() !== value.trim();
    const inner =
      (hasLabel ? `<span class="lb-vcard-label">${esc(label!.trim())}</span>` : "") +
      `<span class="lb-vcard-value">${esc(value)}</span>`;
    const icon = rowIcon(kind, iconOverride, iconUrlOverride, socialPlatform);
    if (href) {
      const target = external ? ' target="_blank" rel="noopener noreferrer nofollow"' : "";
      rowsHtml += `<div class="lb-vcard-row">${icon}<a href="${esc(href)}"${target}><span class="lb-vcard-rowbody">${inner}</span></a></div>`;
    } else {
      rowsHtml += `<div class="lb-vcard-row">${icon}<span class="lb-vcard-rowbody">${inner}</span></div>`;
    }
    pickHtml += pickItemHtml(label ?? value, value, token);
  };

  const pickItemHtml = (label: string, value: string, token: string) => {
    const hasLabel = !!label && label.trim() && label.trim() !== value.trim();
    const text = hasLabel
      ? `<span class="lb-vcard-pick-label">${esc(label.trim())}</span><span class="lb-vcard-pick-value">${esc(value)}</span>`
      : `<span class="lb-vcard-pick-value">${esc(value)}</span>`;
    return `<label class="lb-vcard-pick-item"><input type="checkbox" checked data-token="${esc(token)}" onchange="lbVcardSync(this)">${text}</label>`;
  };

  const valueOf = (entry: VcardLayoutEntry): string => {
    switch (entry.kind) {
      case "address":
        return [entry.street, entry.zip, entry.city, entry.country]
          .map((p) => (p ?? "").trim())
          .filter(Boolean)
          .join(", ");
      case "social":
        return entry.url.trim();
      case "divider":
        return (entry.label ?? "").trim();
      default:
        return (entry as { value?: string }).value?.trim() ?? "";
    }
  };

  const hrefOf = (entry: VcardLayoutEntry): string | null => {
    switch (entry.kind) {
      case "phone": return telHref(entry.value);
      case "email": return mailtoHref(entry.value);
      case "address":
        return mapsHref({ street: entry.street, city: entry.city, zip: entry.zip, country: entry.country });
      case "url": return safeUrl(entry.value);
      case "social": return safeUrl(entry.url);
      default: return null;
    }
  };

  const labelOf = (entry: VcardLayoutEntry): string | null => {
    switch (entry.kind) {
      case "social": return entry.platform.trim() || null;
      case "divider": return (entry.label ?? "").trim() || null;
      case "text": return (entry.title ?? "").trim() || null;
      default: {
        const raw = (entry as { label?: string | null }).label;
        return raw?.trim() || null;
      }
    }
  };

  const renderEntry = (entry: VcardLayoutEntry): void => {
    if (entry.kind === "section") {
      const t = (entry.title ?? "").trim();
      // IMPORTANT: render items into a LOCAL string first — renderEntry
      // mutates rowsHtml, and `rowsHtml += tmpl(with side effects)` would
      // capture the old value and discard those appends.
      const itemsHtml = entry.items.map((it) => {
        renderEntry(it);
        return "";
      }).join("");
      rowsHtml += `<div class="lb-vcard-section">${t ? `<p class="lb-vcard-section-title">${esc(t)}</p>` : ""}${itemsHtml}</div>`;
      return;
    }
    if (entry.kind === "divider") {
      const label = (entry.label ?? "").trim();
      rowsHtml += `<div class="lb-vcard-divider"${label ? ` data-label="${esc(label)}"` : ""}></div>`;
      return;
    }
    if (entry.kind === "text") {
      const t = (entry.title ?? "").trim();
      rowsHtml += `<div class="lb-vcard-text">${t ? `<p class="lb-vcard-text-title">${esc(t)}</p>` : ""}<div class="lb-vcard-text-body">${renderMarkdownLiteString(entry.body)}</div></div>`;
      return;
    }
    // field row
    kindCounters[entry.kind] = (kindCounters[entry.kind] ?? 0) + 1;
    const index = kindCounters[entry.kind];
    const value = valueOf(entry);
    if (!value) return;
    const label = labelOf(entry);
    const token = `${entry.kind}.${index}`;
    renderRow(
      entry.kind,
      hrefOf(entry),
      label,
      value,
      entry.kind === "url" || entry.kind === "social" || entry.kind === "address",
      token,
      (entry as { icon?: string | null }).icon,
      (entry as { iconUrl?: string | null }).iconUrl,
      entry.kind === "social" ? entry.platform : undefined,
    );
    tokenIndex++;
  };

  layout.forEach(renderEntry);

  // identity tail: birthday + note (bio) — same as the VCF's scalar rows
  if (input.birthday?.trim()) {
    const label = "Birthday";
    rowsHtml += `<div class="lb-vcard-row">${rowIcon("birthday")}<span class="lb-vcard-rowbody"><span class="lb-vcard-label">${esc(label)}</span><span class="lb-vcard-value">${esc(input.birthday.trim())}</span></span></div>`;
    pickHtml += pickItemHtml(label, input.birthday.trim(), "birthday");
    tokenIndex++;
  }
  if (input.bio?.trim()) {
    const label = "Note";
    rowsHtml += `<div class="lb-vcard-row">${rowIcon("note")}<span class="lb-vcard-rowbody"><span class="lb-vcard-label">${esc(label)}</span><span class="lb-vcard-value">${esc(input.bio.trim())}</span></span></div>`;
    pickHtml += pickItemHtml(label, input.bio.trim(), "note");
    tokenIndex++;
  }

  const anyBlocks = tokenIndex > 0;
  const blockCount = tokenIndex;

  // ─── QR section: dynamic always; static only when it stays scannable ───
  const staticEstimate = estimateStaticVCard(input, null);
  const qrSrc = (mode: string) =>
    `/api/qr?slug=${encodeURIComponent(page.slug)}&data=${mode}${config && link.id ? `&link=${link.id}` : ""}`;
  const staticHtml = staticEstimate.ok
    ? `<img src="${esc(qrSrc("vcard-static"))}" alt="Static contact QR" width="120" height="120" loading="lazy">`
    : `<span class="lb-vcard-qr-hint">Static QR too dense (${staticEstimate.bytes} bytes) — use the dynamic QR.</span>`;

  const avatarHtml = pageInput.photoUrl
    ? `<img class="lb-vcard-avatar" src="${esc(pageInput.photoUrl)}" alt="" loading="lazy">`
    : "";

  const skin = theme?.linkStyle ? ` data-lb-skin="${esc(theme.linkStyle)}"` : "";

  return `<dialog id="lb-vcard-${link.id}" class="lb-popup-dialog lb-vcard-dialog"${skin} data-lb-base="${esc(basePath)}" onclick="${POPUP_BACKDROP_CLOSE}">
  <div class="lb-popup-panel">
    <div class="lb-popup-content lb-vcard-content">
      <button type="button" class="lb-popup-close" onclick="${POPUP_CLOSE}" aria-label="Close">&#215;</button>
      <div class="lb-vcard-head">
        ${avatarHtml}
        <div class="lb-vcard-headtext">
          <p class="lb-vcard-name">${esc(title)}</p>
          ${subtitle ? `<p class="lb-vcard-sub">${esc(subtitle)}</p>` : ""}
        </div>
      </div>
      <div class="lb-vcard-blocks">${rowsHtml}</div>
      ${
        anyBlocks
          ? `<div class="lb-vcard-pick" hidden>
        <div class="lb-vcard-pick-head">
          <button type="button" class="lb-vcard-back" onclick="lbVcardClosePick(this)" aria-label="Back to the card">&#8592; Back to card</button>
          <span>Adjust selection</span>
        </div>
        <p class="lb-vcard-save-hint">All ${blockCount} blocks are selected — adjust the list and press Save.</p>
        <div class="lb-vcard-pick-list">${pickHtml}</div>
        <a class="lb-vcard-save-all" data-lb-vcard-sel href="${esc(basePath)}"><span data-lb-vcard-label>Save contact (.vcf)</span></a>
      </div>`
          : ""
      }
      <div class="lb-vcard-save">
        <a class="lb-vcard-save-all"${anyBlocks ? ' data-lb-vcard-sel onclick="return lbVcardSaveClick(this)"' : ""} href="${esc(basePath)}"><span data-lb-vcard-label>Save contact (.vcf)</span></a>
      </div>
      <details class="lb-vcard-qr">
        <summary>QR code</summary>
        <div class="lb-vcard-qr-row">
          <figure><img src="${esc(qrSrc("vcard"))}" alt="Contact link QR" width="120" height="120" loading="lazy"><figcaption>Link</figcaption></figure>
          <figure>${staticHtml}<figcaption>Static</figcaption></figure>
        </div>
      </details>
    </div>
  </div>
</dialog>${VCARD_SCRIPTS}`;
}
