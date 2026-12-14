/**
 * Popup footer — an optional, "protected" footer line inside popup dialogs
 * (text/location cards).
 *
 * Protected = stored APART from the editable popupText markdown body: the
 * operator cannot delete it by editing the popup text, and it renders as a
 * separate muted block at the bottom of the dialog (consent notices,
 * sign-offs, small print).
 *
 * Sources:
 * - 'page'   -> reuse the page's existing footerText (Settings -> Page, the
 *              same string rendered under the link list) -- one place to
 *              maintain a shared notice, e.g. a legal disclaimer.
 * - 'custom' -> a per-link string (popupFooterText).
 * - NULL     -> off (default; existing rows keep rendering unchanged).
 *
 * Pure module: no db imports -- shared by the server actions, the REST API,
 * the public HTML builders, and the admin live preview.
 */

export const POPUP_FOOTER_SOURCES = ["page", "custom"] as const;
export type PopupFooterSource = (typeof POPUP_FOOTER_SOURCES)[number];
export const POPUP_FOOTER_TEXT_MAX = 300;

/** Popup types that render a dialog (must stay in sync with isPopupType). */
export function isPopupFooterType(type: string): boolean {
  return type === "text" || type === "location";
}

/** Parse the admin form / REST payload into the stored column pair. */
export function parsePopupFooterInput(
  raw: { popupFooterEnabled?: unknown; popupFooterSource?: unknown; popupFooterText?: unknown },
  linkType: string,
): { popupFooterSource: PopupFooterSource | null; popupFooterText: string | null } {
  if (!isPopupFooterType(linkType)) return { popupFooterSource: null, popupFooterText: null };
  // Enabled = the checkbox ("on") when the caller sends one (admin form);
  // otherwise the source field itself decides (REST POST/PUT bodies).
  const flag = raw.popupFooterEnabled;
  const truthy =
    flag === undefined
      ? raw.popupFooterSource === "page" || raw.popupFooterSource === "custom"
      : flag === true || flag === "on" || flag === "true";
  if (!truthy) return { popupFooterSource: null, popupFooterText: null };
  const source = raw.popupFooterSource === "page" ? "page" : "custom";
  const text = typeof raw.popupFooterText === "string" ? raw.popupFooterText.trim().slice(0, POPUP_FOOTER_TEXT_MAX) : "";
  if (source === "custom" && !text) return { popupFooterSource: null, popupFooterText: null };
  return { popupFooterSource: source, popupFooterText: source === "custom" ? text : null };
}

/**
 * Resolve the string a popup dialog should render (null = no footer).
 * 'page' needs the caller's page footerText -- callers that don't know it
 * (REST consumers, admin preview without the page row) pass undefined and
 * get null, mirroring what the public page renders for an EMPTY page footer
 * rather than inventing content.
 */
export function resolvePopupFooter(
  link: { type: string; popupFooterSource?: string | null; popupFooterText?: string | null },
  pageFooterText?: string | null,
): string | null {
  if (!isPopupFooterType(link.type)) return null;
  if (link.popupFooterSource === "page") {
    const t = (pageFooterText ?? "").trim();
    return t || null;
  }
  if (link.popupFooterSource === "custom") {
    const t = (link.popupFooterText ?? "").trim();
    return t || null;
  }
  return null;
}
