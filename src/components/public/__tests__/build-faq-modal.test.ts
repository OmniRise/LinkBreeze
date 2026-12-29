import { describe, it, expect } from "vitest";
import {
  buildFaqDialogHtml,
  faqOpenHandler,
  DEFAULT_FAQ_ICON,
} from "@/components/public/build-faq-modal";
import { parseFaqConfig } from "@/lib/faq-config";
import type { LinkRow } from "@/server/queries";

const baseLink = {
  id: 9,
  title: "Häufige Fragen",
  description: null,
  type: "faq",
  url: "",
  faqConfig: JSON.stringify([
    { q: "Wie bunker ich?", a: "Ganz einfach." },
    { q: "Nur eine Frage?" },
  ]),
} as unknown as LinkRow;

describe("faq dialog rendering", () => {
  it("builds a dialog with a stable id and the open handler targets it", () => {
    const html = buildFaqDialogHtml(baseLink);
    expect(html).toContain('<dialog id="lb-faq-9"');
    expect(html).toContain("lb-popup-dialog");
    expect(html).toContain("lb-faq-dialog");
    const handler = faqOpenHandler(baseLink);
    expect(handler).toContain("lb-faq-9");
    expect(handler).toContain("showModal()");
    expect(handler).toContain("type:'open'");
  });

  it("renders one native <details> per item with escaped q/a", () => {
    const html = buildFaqDialogHtml(baseLink);
    expect((html.match(/<details class="lb-faq-item">/g) ?? []).length).toBe(2);
    expect(html).toContain(">Wie bunker ich?<");
    expect(html).toContain("Ganz einfach.");
    // question-only rows render no answer block (one answer block total)
    expect((html.match(/class="lb-faq-answer /g) ?? []).length).toBe(1);
  });

  it("escapes hostile content (output encoding)", () => {
    const html = buildFaqDialogHtml({
      ...baseLink,
      title: '"><script>alert(1)</script>',
      faqConfig: JSON.stringify([{ q: '<img src=x onerror="a()">', a: '">&amp;' }]),
    } as LinkRow);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt;");
  });

  it("carries the optional description muted under the title", () => {
    const html = buildFaqDialogHtml({ ...baseLink, description: "Kurz erklärt" } as LinkRow);
    expect(html).toContain("Kurz erklärt");
    expect(html).toContain("lb-container-desc");
  });

  it("an empty config renders the dialog without a list", () => {
    const html = buildFaqDialogHtml({ ...baseLink, faqConfig: null } as LinkRow);
    expect(html).toContain('<dialog id="lb-faq-9"');
    expect(html).not.toContain("lb-faq-list");
  });

  it("the parse path behind the dialog drops invalid items", () => {
    expect(parseFaqConfig(null)).toEqual([]);
  });

  it("exposes a default lucide icon for the card floor", () => {
    expect(typeof DEFAULT_FAQ_ICON).toBe("string");
    expect(DEFAULT_FAQ_ICON.length).toBeGreaterThan(0);
  });
});

describe("faq answer markdown", () => {
  it("renders answers as markdown-lite (bold, links, lists)", () => {
    const html = buildFaqDialogHtml({
      ...baseLink,
      faqConfig: JSON.stringify([
        { q: "Q", a: "**Fett** und [Link](https://example.com)" },
      ]),
    } as LinkRow);
    expect(html).toContain("<strong>Fett</strong>");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain("lb-md-link");
    expect(html).toContain('class="lb-faq-answer lb-popup-body"');
  });

  it("plain answers still render as a paragraph", () => {
    const html = buildFaqDialogHtml(baseLink);
    expect(html).toContain("Ganz einfach.");
    expect(html).toContain("lb-md-p");
  });

  it("hostile markdown stays escaped (escape-first renderer)", () => {
    const html = buildFaqDialogHtml({
      ...baseLink,
      faqConfig: JSON.stringify([
        { q: "Q", a: "<script>alert(1)</script> [x](javascript:alert(1))" },
      ]),
    } as LinkRow);
    expect(html).not.toContain("<script>");
    // javascript: hrefs never become anchors
    expect(html).not.toContain('href="javascript:');
  });
});
