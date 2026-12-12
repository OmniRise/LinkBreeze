/**
 * Guardian "temporarily unavailable" page: structural HTML checks.
 * Regression lock: the theme style block is raw CSS — it MUST be wrapped in
 * <style> in the head. Bare CSS text in <head> makes the HTML parser push
 * it into <body>, so the page renders the whole theme stylesheet as visible
 * text above the card (shipped broken once; caught by screenshot review).
 */
import { describe, it, expect } from "vitest";
import { buildUnavailablePage } from "../guardian-unavailable";

const base = {
  link: { title: "Old campaign page" },
  pageSlug: "amina",
  theme: {}, // any theme → buildThemeStyleBlock emits :root { ... } CSS
  origin: "http://localhost:4125",
};

describe("buildUnavailablePage", () => {
  it("wraps the theme style block in <style> — no raw CSS text in head", () => {
    const html = buildUnavailablePage(base);
    const head = html.slice(0, html.indexOf("</head>"));
    // The theme CSS must only appear inside <style>...</style> wrappers.
    const withoutStyleBlocks = head.replace(/<style>[\s\S]*?<\/style>/g, "");
    expect(withoutStyleBlocks).not.toContain(":root");
    expect(withoutStyleBlocks).not.toContain("--lb-");
    expect(head).toContain("<style>");
  });

  it("escapes the link title and labels the back link with the slug", () => {
    const html = buildUnavailablePage({ ...base, link: { title: 'A <"weird"> & title' } });
    expect(html).toContain("A &lt;&quot;weird&quot;&gt; &amp; title");
    expect(html).not.toContain('<"weird">');
    expect(html).toContain("Back to amina");
    expect(html).toContain('href="http://localhost:4125/amina"');
  });

  it("falls back to generic copy without a page slug", () => {
    const html = buildUnavailablePage({ ...base, pageSlug: null });
    expect(html).toContain("Back to the page");
    expect(html).not.toContain("Back to null");
  });
});
