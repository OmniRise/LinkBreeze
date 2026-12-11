import { describe, it, expect } from "vitest";
import { buildPopupDialogHtml } from "@/components/public/build-popup-card";
import type { LinkRow } from "@/server/queries";

const baseLink = {
  id: 7,
  title: "Anmeldung",
  type: "text",
  url: "https://example.com/main",
  popupText: "Text",
  ctaLabel: null,
  ctaConfig: null,
} as unknown as LinkRow;

const cfg = (buttons: unknown[]) => JSON.stringify(buttons);

describe("multi-CTA rendering", () => {
  it("keeps the legacy single CTA on /go/<id> without ?b", () => {
    const html = buildPopupDialogHtml({ ...baseLink, ctaLabel: "Anmelden" } as LinkRow);
    expect(html).toContain("lb-popup-cta");
    expect(html).toContain('href="/go/7"');
    expect(html).not.toContain("?b=");
  });

  it("renders every button with a stable ?b index", () => {
    const html = buildPopupDialogHtml({
      ...baseLink,
      ctaConfig: cfg([
        { label: "A", row: 0 },
        { label: "B", url: "https://example.org/b", row: 0 },
      ]),
    } as LinkRow);
    expect(html).toContain('href="/go/7?b=0"');
    expect(html).toContain('href="/go/7?b=1"');
    expect(html).toContain(">A<");
    expect(html).toContain(">B<");
  });

  it("uses the button's vanity slug as its href when set", () => {
    const html = buildPopupDialogHtml({
      ...baseLink,
      ctaConfig: cfg([{ label: "A", slug: "my-button", row: 0 }]),
    } as LinkRow);
    expect(html).toContain('href="/go/my-button"');
    expect(html).not.toContain("?b=");
  });

  it("filters expired and disallowed buttons WITHOUT shifting indexes", () => {
    const html = buildPopupDialogHtml({
      ...baseLink,
      ctaConfig: cfg([
        { label: "Expired", row: 0, scheduleEnd: "2020-01-01 00:00:00" },
        { label: "Evil", url: "javascript:alert(1)", row: 0 },
        { label: "Live", url: "https://example.org/live", row: 0 },
      ]),
    } as LinkRow);
    expect(html).not.toContain("Expired");
    expect(html).not.toContain("Evil");
    expect(html).toContain('href="/go/7?b=2"');
  });

  it("groups by row VALUE even when a row number is reused later", () => {
    const html = buildPopupDialogHtml({
      ...baseLink,
      ctaConfig: cfg([
        { label: "A", row: 0 },
        { label: "B", url: "https://example.org/b", row: 1 },
        { label: "C", url: "https://example.org/c", row: 0 },
      ]),
    } as LinkRow);
    // A and C share the first row div although B sits between them.
    const rowDivs = html.split('<div class="lb-popup-cta-row">').slice(1);
    const firstRow = rowDivs[0].split("</div>")[0];
    expect(firstRow).toContain(">A<");
    expect(firstRow).toContain(">C<");
    expect(firstRow).not.toContain(">B<");
  });

  it("escapes labels", () => {
    const html = buildPopupDialogHtml({
      ...baseLink,
      ctaConfig: cfg([{ label: "<script>x</script>", row: 0 }, { label: "B", url: "https://example.org/b", row: 0 }]),
    } as LinkRow);
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
  });
});
