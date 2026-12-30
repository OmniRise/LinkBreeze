import type { LinkRow } from "@/server/queries";
import type { ThemeInput } from "@/lib/theme-tokens";
import { POPUP_BACKDROP_CLOSE, POPUP_CLOSE } from "@/components/public/build-popup-card";
import { lucideIconSvg } from "@/components/public/lucide-svg";
import type { LockMode } from "@/lib/lock";

/**
 * Link-Lock on-page gate — "enter the secret, then the real thing opens".
 *
 * A locked card is a <button> that opens THIS dialog (same zero-JS popup
 * machinery as popups / vCard / container). The form POSTs to
 * /unlock/<ref>; the server verifies the secret, sets the signed unlock
 * cookie and sends the visitor on: redirect targets continue through /go,
 * dialog links (popup, vCard, container) come back to the page which
 * auto-opens the real dialog. Styling reuses the popup dialog classes so
 * theme tokens and skins apply unchanged.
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
 * Gate submission via fetch: the page never navigates away while the
 * visitor types. Response drives the flow — redirect targets open in a
 * NEW tab (window.open keeps the user-gesture context inside the submit
 * handler, so popup blockers allow it), dialog links navigate THIS tab to
 * the page anchor which auto-opens the real dialog. Wrong secret: re-open
 * the gate with the error. No-JS fallback: the form still POSTs normally.
 */
const UNLOCK_SUBMIT_JS = [
  "event.preventDefault()",
  "var f=this,d=f.closest('dialog'),b=f.querySelector('button[type=submit]');b.disabled=true",
  "var p=fetch(f.action,{method:'POST',body:new FormData(f),headers:{accept:'application/json'}}).then(function(r){return r.json()}).then(function(j){if(j&&j.ok){d.close();if(j.newTab){var x=f.ownerDocument.createElement('form');x.action=j.url;x.target='_blank';x.method='GET';f.ownerDocument.body.appendChild(x);x.submit();x.remove()}else{location.href=j.url}}else{location.href=(j&&j.back)||location.pathname}}).catch(function(){f.submit()}).finally(function(){b.disabled=false})",
  "return false",
].join(";");

/** Button variant for a locked card (every type gates the same way). */
export function lockOpenHandler(link: LinkRow): string {
  const parts = [
    `var d=document.getElementById('lb-lock-${link.id}')`,
    "if(!d)return false",
    "var f=d&&d.querySelector('input[name=secret]')",
    "if(f)setTimeout(function(){f.focus()},50)",
    `d.showModal()`,
  ];
  return esc(parts.join(";"));
}

/** Default gate wording per mode (public surface, English like the rest). */
export function lockGateCopy(mode: LockMode): { title: string; prompt: string } {
  switch (mode) {
    case "code":
      return { title: "PIN required", prompt: "This link is protected. Enter your PIN to continue." };
    case "age":
      return { title: "Age confirmation", prompt: "This content is age-restricted. Please confirm to continue." };
    default:
      return { title: "Password required", prompt: "This link is protected. Enter the password to continue." };
  }
}

/**
 * The gate dialog for one locked link. `error` renders the incorrect-secret
 * hint (the /unlock route bounces back to the page with ?lock=<id>&e=1 and
 * the page auto-opens this dialog). The action is a relative /unlock/<ref>
 * so it works on any host — same as every other public href.
 */
export function buildLockDialogHtml(
  link: LinkRow,
  theme?: ThemeInput,
  options: { error?: boolean } = {},
): string {
  const mode: LockMode =
    (link.lockMode === "code" || link.lockMode === "age")
    ? link.lockMode
    : "password";

  const copy = lockGateCopy(mode);
  const prompt = (link.lockPrompt ?? "").trim() || copy.prompt;
  const minAge = link.lockMinAge ?? 0;
  const ref = link.redirectSlug || link.id;
  const skin = theme?.linkStyle ? ` data-lb-skin="${esc(theme.linkStyle)}"` : "";
  const errorHtml = options.error
    ? `<p class="lb-lock-error" style="color:#f87171;font-size:calc(var(--lb-font-size) - 2px);margin:0 0 10px">${
        mode === "age" && minAge > 0
          ? "Sorry, you are not old enough to continue."
          : `Incorrect ${esc(mode)}. Please try again.`
      }</p>`
    : "";
  // PIN mode: phone-style numeric field + 0-9 keypad (tap OR type — the
  // input keeps inputmode="numeric" so mobile keyboards open digits too).
  // Password mode: plain masked input. Both share the same submit.
  const pinHandlers = `var f=this.closest('form').querySelector('input[name=secret]');`;
  const keypad = mode === "code"
    ? `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:0 0 12px">
        ${[1,2,3,4,5,6,7,8,9].map((d) =>
          `<button type="button" aria-label="${d}" onclick="${esc(pinHandlers)}f.value+='${d}'"
             style="padding:12px 0;font-size:1.2rem;font-weight:600;border-radius:12px;
                    border:1px solid var(--lb-card-border);background:var(--lb-card-bg);color:var(--lb-text);cursor:pointer">${d}</button>`
        ).join("")}
        <button type="button" aria-label="clear" onclick="${esc(pinHandlers)}f.value=''"
          style="padding:12px 0;font-size:0.85rem;border-radius:12px;border:1px solid var(--lb-card-border);background:transparent;color:var(--lb-text-muted);cursor:pointer">C</button>
        <button type="button" aria-label="0" onclick="${esc(pinHandlers)}f.value+='0'"
          style="padding:12px 0;font-size:1.2rem;font-weight:600;border-radius:12px;
                 border:1px solid var(--lb-card-border);background:var(--lb-card-bg);color:var(--lb-text);cursor:pointer">0</button>
        <button type="button" aria-label="backspace" onclick="${esc(pinHandlers)}f.value=f.value.slice(0,-1)"
          style="padding:12px 0;font-size:1rem;border-radius:12px;border:1px solid var(--lb-card-border);background:transparent;color:var(--lb-text-muted);cursor:pointer">&#9003;</button>
      </div>`
    : "";
  // Always masked (stars), even for PINs — an eye toggle reveals. Phone
  // keypad still fills the hidden value; inputmode keeps digit keyboards.
  const eyeSvg = lucideIconSvg("eye", 15) ?? "";
  const field =
    mode === "age"
      ? minAge > 0
        // Birthdate proof: native date input, no eyeballing a number.
        ? `<p style="font-size:var(--lb-font-size);color:var(--lb-text-muted);margin:0 0 6px">Enter your date of birth</p>
          <input type="date" name="secret" required max="${new Date().toISOString().slice(0, 10)}"
             aria-label="Date of birth"
             style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:calc(var(--lb-card-radius) / 2);
                    border:1px solid var(--lb-card-border);background:var(--lb-card-bg);color:var(--lb-text);
                    font-size:var(--lb-font-size);margin:0 0 12px" />`
        : ""
      : `<div style="display:flex;gap:6px;align-items:stretch;margin:0 0 12px">
          <input type="password" name="secret" required autocomplete="off"
             inputmode="${mode === "code" ? "numeric" : "text"}" ${mode === "code" ? 'maxlength="12" ' : ""}aria-label="${esc(copy.title)}"
             style="flex:1;width:100%;box-sizing:border-box;padding:10px 12px;border-radius:calc(var(--lb-card-radius) / 2);
                    border:1px solid var(--lb-card-border);background:var(--lb-card-bg);color:var(--lb-text);
                    letter-spacing:.25em;font-size:var(--lb-font-size)" />
           <button type="button" aria-label="Show secret" title="Show secret"
             onclick="var i=this.parentNode.querySelector('input');i.type=i.type==='password'?'text':'password'"
             style="display:flex;align-items:center;justify-content:center;padding:0 12px;border-radius:calc(var(--lb-card-radius) / 2);
                    border:1px solid var(--lb-card-border);background:var(--lb-card-bg);color:var(--lb-text-muted);cursor:pointer">${eyeSvg}</button>
         </div>`;
  // Persistence is the ADMIN's decision (lock_ttl_min) — the visitor never
  // chooses, so no checkbox here.
  const buttonLabel = mode === "age" ? "Continue" : "Unlock";

  return `<dialog id="lb-lock-${link.id}" class="lb-popup-dialog lb-lock-dialog"${skin} onclick="${POPUP_BACKDROP_CLOSE}">
  <div class="lb-popup-panel">
    <div class="lb-popup-content">
      <button type="button" class="lb-popup-close" onclick="${POPUP_CLOSE}" aria-label="Close">&#215;</button>
      <p class="lb-popup-title">${esc(copy.title)}</p>
      <p style="font-size:var(--lb-font-size);color:var(--lb-text-muted);margin:6px 0 14px">${esc(prompt)}</p>
      ${errorHtml}
      <form method="post" action="/unlock/${esc(String(ref))}"
            onsubmit="${esc(UNLOCK_SUBMIT_JS)}">
        ${field}
        ${keypad}
        <button type="submit" class="lb-popup-cta" style="width:100%;margin:12px 0 0;background:var(--lb-accent);color:var(--lb-btn-text);border:var(--lb-border-width) solid var(--lb-card-border);border-radius:var(--lb-card-radius);font-weight:600">${esc(buttonLabel)}</button>
      </form>
    </div>
  </div>
</dialog>`;
}
