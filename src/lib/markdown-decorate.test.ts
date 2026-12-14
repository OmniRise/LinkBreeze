import { describe, expect, it } from "vitest";

import { decorateMarkdown } from "./markdown-decorate";

const joined = (segments: { text: string }[]) => segments.map((s) => s.text).join("");

describe("decorateMarkdown — join invariant (mirror stays 1:1 with the textarea)", () => {
  it.each([
    "",
    "plain text",
    "**bold**",
    "**bold** and *italic* and `code`",
    "[link](https://example.com)",
    "[link](https://example.com) plus **bold**",
    "# Heading one",
    "## Heading two",
    "- bullet\n- items",
    "1. first\n2. second",
    "1.2. odd numbering",
    "---",
    "**unclosed stays plain",
    "*also unclosed",
    "`dangling code",
    "[bad](ftp://nope)",
    "[bad](https://with space)",
    "line one\nline two\n\nline four",
    "trailing newline\n",
    "**nested [link](https://x.dev) inside**",
    "**bold with `code` inside**",
    "a *b **c** d* e",
    "trailing spaces   \n---   \n- x  ",
    "tabs\tand  double  spaces",
  ])("keeps every character: %j", (input) => {
    expect(joined(decorateMarkdown(input))).toBe(input);
  });
});

describe("decorateMarkdown — mirrors MarkdownLite semantics", () => {
  it("dims markers only when the renderer consumes them", () => {
    expect(decorateMarkdown("**bold** plain *x")).toEqual([
      { text: "**", kind: "marker" },
      { text: "bold", kind: "bold" },
      { text: "**", kind: "marker" },
      { text: " plain *x", kind: "text" },
    ]);
  });

  it("styles links: dimmed brackets, accent text, dimmed url", () => {
    expect(decorateMarkdown("see [docs](https://lb.dev) now")).toEqual([
      { text: "see ", kind: "text" },
      { text: "[", kind: "marker" },
      { text: "docs", kind: "link" },
      { text: "](", kind: "marker" },
      { text: "https://lb.dev", kind: "url" },
      { text: ")", kind: "marker" },
      { text: " now", kind: "text" },
    ]);
  });

  it("keeps non-http(s) links as plain text like the renderer", () => {
    expect(decorateMarkdown("[x](ftp://y)")).toEqual([{ text: "[x](ftp://y)", kind: "text" }]);
  });

  it("renders code spans as a pill with dimmed backticks", () => {
    expect(decorateMarkdown("run `npm i`")).toEqual([
      { text: "run ", kind: "text" },
      { text: "`", kind: "marker" },
      { text: "npm i", kind: "code" },
      { text: "`", kind: "marker" },
    ]);
  });

  it("hints headings with a dimmed prefix and bold rest", () => {
    expect(decorateMarkdown("# Big\n## Sub")).toEqual([
      { text: "# ", kind: "marker" },
      { text: "Big", kind: "bold" },
      { text: "\n", kind: "text" },
      { text: "## ", kind: "marker" },
      { text: "Sub", kind: "bold" },
    ]);
  });

  it("dims list prefixes and ordered numbering", () => {
    expect(decorateMarkdown("- a\n2. b")).toEqual([
      { text: "- ", kind: "marker" },
      { text: "a", kind: "text" },
      { text: "\n", kind: "text" },
      { text: "2. ", kind: "marker" },
      { text: "b", kind: "text" },
    ]);
  });

  it("dims dividers including trailing whitespace after them", () => {
    expect(decorateMarkdown("---  ")).toEqual([
      { text: "---", kind: "marker" },
      { text: "  ", kind: "text" },
    ]);
  });

  it("keeps block prefixes literal when not at line start", () => {
    expect(decorateMarkdown(" # spaced")).toEqual([{ text: " # spaced", kind: "text" }]);
  });

  it("composes a link inside bold", () => {
    expect(decorateMarkdown("**see [docs](https://lb.dev) now**")).toEqual([
      { text: "**", kind: "marker" },
      { text: "see ", kind: "bold" },
      { text: "[", kind: "marker" },
      { text: "docs", kind: "link" },
      { text: "](", kind: "marker" },
      { text: "https://lb.dev", kind: "url" },
      { text: ")", kind: "marker" },
      { text: " now", kind: "bold" },
      { text: "**", kind: "marker" },
    ]);
  });

  it("leaves a lone asterisk between words plain like the renderer", () => {
    const segs = decorateMarkdown("a *b *c* d* e");
    expect(joined(segs)).toBe("a *b *c* d* e");
    // The renderer's split picks "*b *" as italic, then "**" fails, so the
    // remainder is plain — the mirror must dim nothing else.
    expect(segs.map((s) => s.kind)).toEqual([
      "text", "marker", "italic", "marker", "text", "marker", "italic", "marker", "text",
    ]);
  });

  it("emits an empty segment list for empty text", () => {
    expect(decorateMarkdown("")).toEqual([]);
  });
});
