import { describe, it, expect } from "vitest";
import { buildPopupDialogHtml } from "@/components/public/build-popup-card";
import { parsePopupFooterInput, resolvePopupFooter, POPUP_FOOTER_TEXT_MAX } from "@/lib/popup-footer";
import type { LinkRow } from "@/server/queries";

const baseLink = {
  id: 7,
  title: "Anmeldung",
  type: "text",
  url: "",
  popupText: "Wir freuen uns auf euch!",
  ctaLabel: null,
} as unknown as LinkRow;

describe("popup footer resolution", () => {
  it("is OFF by default (NULL source renders nothing)", () => {
    const html = buildPopupDialogHtml(baseLink);
    expect(html).not.toContain("lb-popup-footer");
  });

  it("'page' reuses the page's footerText", () => {
    const link = { ...baseLink, popupFooterSource: "page" } as LinkRow;
    const html = buildPopupDialogHtml(link, undefined, "Powered by LinkBreeze");
    expect(html).toContain("lb-popup-footer");
    expect(html).toContain("Powered by LinkBreeze");
    // Without the page row (admin preview without data): nothing invented.
    expect(buildPopupDialogHtml(link)).not.toContain("lb-popup-footer");
  });

  it("'custom' renders the per-link text, escaped, markdown-lite", () => {
    const link = {
      ...baseLink,
      popupFooterSource: "custom",
      popupFooterText: "*Mit der Anmeldung stimmst du der [Datklärung](https://x.y) zu* <b>",
    } as LinkRow;
    const html = buildPopupDialogHtml(link);
    expect(html).toContain("lb-popup-footer");
    expect(html).toContain("<em>");
    expect(html).toContain('href="https://x.y"');
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;");
  });

  it("never renders for classic link types (defense against stale pairs)", () => {
    const link = {
      ...baseLink,
      type: "url",
      popupFooterSource: "custom",
      popupFooterText: "sneaky",
    } as LinkRow;
    expect(resolvePopupFooter(link)).toBeNull();
    expect(buildPopupDialogHtml(link)).not.toContain("lb-popup-footer");
  });

  it("blanks beat stale pairs: custom source with empty text = off", () => {
    const link = { ...baseLink, popupFooterSource: "custom", popupFooterText: "  " } as LinkRow;
    expect(resolvePopupFooter(link)).toBeNull();
  });

  it("footer sits INSIDE the dialog content, after the body", () => {
    const link = { ...baseLink, popupFooterSource: "custom", popupFooterText: "foot" } as LinkRow;
    const html = buildPopupDialogHtml(link);
    const body = html.indexOf("lb-popup-body");
    const foot = html.indexOf("lb-popup-footer");
    expect(body).toBeGreaterThan(-1);
    expect(foot).toBeGreaterThan(body);
  });
});

describe("parsePopupFooterInput", () => {
  it("checkbox off -> NULL pair, even with stale text", () => {
    expect(parsePopupFooterInput({ popupFooterEnabled: "off", popupFooterSource: "custom", popupFooterText: "x" }, "text"))
      .toEqual({ popupFooterSource: null, popupFooterText: null });
  });

  it("REST semantics: source present = enabled, no checkbox needed", () => {
    expect(parsePopupFooterInput({ popupFooterSource: "page" }, "text"))
      .toEqual({ popupFooterSource: "page", popupFooterText: null });
    expect(parsePopupFooterInput({ popupFooterSource: "custom", popupFooterText: "hi " }, "location"))
      .toEqual({ popupFooterSource: "custom", popupFooterText: "hi" });
  });

  it("custom with blank text collapses to OFF", () => {
    expect(parsePopupFooterInput({ popupFooterEnabled: "on", popupFooterSource: "custom", popupFooterText: "" }, "text"))
      .toEqual({ popupFooterSource: null, popupFooterText: null });
  });

  it("non-popup types always store NULL", () => {
    expect(parsePopupFooterInput({ popupFooterEnabled: "on", popupFooterSource: "page" }, "url"))
      .toEqual({ popupFooterSource: null, popupFooterText: null });
  });

  it("clamps custom text to the max length", () => {
    const long = "a".repeat(POPUP_FOOTER_TEXT_MAX + 50);
    expect(parsePopupFooterInput({ popupFooterEnabled: "on", popupFooterSource: "custom", popupFooterText: long }, "text").popupFooterText)
      .toHaveLength(POPUP_FOOTER_TEXT_MAX);
  });
});
