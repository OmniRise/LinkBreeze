import { describe, expect, it } from "vitest";

import { insertLink, toggleLinePrefix, toggleWrap } from "./markdown-toolbar";

describe("toggleWrap", () => {
  it("wraps a selection", () => {
    const r = toggleWrap("hello world", 0, 5, "**", "bold text");
    expect(r).toEqual({ replaceStart: 0, replaceEnd: 5, replacement: "**hello**", selStart: 2, selEnd: 7 });
    expect("hello world".slice(0, 5)).toBe("hello");
  });

  it("unwraps when the selection is already wrapped (toggle)", () => {
    const text = "say **hello** now";
    // selection covers exactly "hello" (6..11)
    const r = toggleWrap(text, 6, 11, "**", "bold text");
    expect(r.replaceStart).toBe(4);
    expect(r.replaceEnd).toBe(13);
    expect(r.replacement).toBe("hello");
    expect(r.selStart).toBe(4);
    expect(r.selEnd).toBe(9);
  });

  it("wraps mid-word positions and pads the markers with spaces", () => {
    const text = "abcdef";
    const r = toggleWrap(text, 2, 4, "*", "em");
    expect(r.replacement).toBe(" *cd* ");
    // assembled: "ab *cd* ef"
    expect(text.slice(0, 2) + r.replacement + text.slice(4)).toBe("ab *cd* ef");
  });

  it("does not pad when whitespace already borders the selection", () => {
    const r = toggleWrap("a zwei b", 2, 6, "**", "bold text");
    expect(r.replacement).toBe("**zwei**");
  });

  it("does not pad at line edges", () => {
    const r = toggleWrap("zwei\ndrei", 0, 4, "**", "bold text");
    expect(r.replacement).toBe("**zwei**");
  });

  it("unwrap keeps the surrounding spaces as ordinary text", () => {
    const text = "a **zwei** b";
    const r = toggleWrap(text, 4, 8, "**", "bold text");
    expect(r.replacement).toBe("zwei");
    expect(r.replaceStart).toBe(2);
    expect(r.replaceEnd).toBe(10);
    // assembled: spaces around the old markers survive as plain text
    expect(text.slice(0, r.replaceStart) + r.replacement + text.slice(r.replaceEnd)).toBe("a zwei b");
  });

  it("empty selection inserts placeholder and selects it", () => {
    const text = "ab";
    const r = toggleWrap(text, 1, 1, "`", "code");
    expect(r.replaceStart).toBe(1);
    expect(r.replaceEnd).toBe(1);
    expect(r.replacement).toBe(" `code` ");
    expect(r.selStart).toBe(3);
    expect(r.selEnd).toBe(7);
  });

  it("toggle uses the provided placeholder only for empty selections", () => {
    const text = "x";
    const empty = toggleWrap(text, 1, 1, "**", "bold text");
    expect(empty.replacement).toBe(" **bold text**");
    const wrapped = toggleWrap(text, 0, 1, "**", "bold text");
    expect(wrapped.replacement).toBe("**x**");
  });

  it("does not unwrap when only one side is marked", () => {
    const text = "**hello";
    const r = toggleWrap(text, 2, 7, "**", "bold text");
    expect(r.replacement).toBe(" **hello**");
  });
});

describe("insertLink", () => {
  it("uses a non-empty single-line selection as link text and selects the URL", () => {
    const r = insertLink("visit my site", 0, 13);
    expect(r.replacement).toBe("[visit my site](https://)");
    expect(r.selStart).toBe(16);
    expect(r.selEnd).toBe(24);
  });

  it("empty selection inserts a template with placeholder text", () => {
    const r = insertLink("", 0, 0);
    expect(r.replacement).toBe("[link text](https://)");
    expect(r.selStart).toBe(12); // after "[" + "link text" + "]("
    expect(r.selEnd).toBe(20);
  });

  it("multi-line selections fall back to the placeholder", () => {
    const r = insertLink("a\nb", 0, 3);
    expect(r.replacement).toBe("[link text](https://)");
  });

  it("keeps positions correct mid-text", () => {
    const text = "xx yyy";
    const r = insertLink(text, 3, 6);
    expect(r.replacement).toBe("[yyy](https://)");
    expect(r.replaceStart).toBe(3);
    expect(r.replaceEnd).toBe(6);
  });

  it("pads a fresh link when it would glue to neighbouring words", () => {
    const text = "einszwei";
    const r = insertLink(text, 4, 8);
    expect(r.replacement).toBe(" [zwei](https://)"); // text ends here: no trailing pad
    expect(r.selStart).toBe(12); // " [zwei](" = start + 1 + 4 + 3
    expect(r.selEnd).toBe(20);
    expect(text.slice(0, 4) + r.replacement).toBe("eins [zwei](https://)");
  });

  it("does not pad when whitespace already borders", () => {
    const r = insertLink("a b c", 2, 3);
    expect(r.replacement).toBe("[b](https://)");
  });

  it("toggles a link off when the selection covers the whole token", () => {
    const text = "[Wort](https://x.de)";
    const r = insertLink(text, 0, text.length);
    expect(r.replacement).toBe("Wort");
    expect(r.replaceStart).toBe(0);
    expect(r.replaceEnd).toBe(text.length);
    expect(r.selStart).toBe(0);
    expect(r.selEnd).toBe(4);
  });

  it("toggles a link off when only the label is selected", () => {
    const text = "[Wort](https://x.de) rest";
    const r = insertLink(text, 1, 5);
    expect(r.replacement).toBe("Wort");
    expect(r.replaceStart).toBe(0);
    expect(r.replaceEnd).toBe(20);
    expect(r.selStart).toBe(0);
    expect(r.selEnd).toBe(4);
  });

  it("strips every link token the selection touches", () => {
    const text = "[a](https://x) mitte [b](https://y)";
    const r = insertLink(text, 5, 25);
    expect(r.replacement).toBe("a mitte b");
    expect(r.replaceStart).toBe(0);
    expect(r.replaceEnd).toBe(text.length);
  });

  it("inserts normally when the selection touches no link", () => {
    const text = "[a](https://x) und b";
    const r = insertLink(text, 19, 20); // just the "b"
    expect(r.replacement).toBe("[b](https://)");
    expect(r.replaceStart).toBe(19);
  });
});

describe("toggleLinePrefix", () => {
  it("adds h1 to a single line", () => {
    const r = toggleLinePrefix("Title", 0, 5, "h1");
    expect(r.replacement).toBe("# Title");
    expect(r.replaceStart).toBe(0);
    expect(r.selStart).toBe(0);
    expect(r.selEnd).toBe(7);
  });

  it("toggles h1 off when already prefixed", () => {
    const r = toggleLinePrefix("# Title", 0, 7, "h1");
    expect(r.replacement).toBe("Title");
  });

  it("adds h2 to every selected line", () => {
    const r = toggleLinePrefix("a\nb", 0, 3, "h2");
    expect(r.replacement).toBe("## a\n## b");
  });

  it("bullets skip empty lines", () => {
    const r = toggleLinePrefix("a\n\nb", 0, 4, "ul");
    expect(r.replacement).toBe("- a\n\n- b");
  });

  it("bullets toggle off when all lines are prefixed", () => {
    const r = toggleLinePrefix("- a\n- b", 0, 7, "ul");
    expect(r.replacement).toBe("a\nb");
  });

  it("ordered lists renumber and toggle off", () => {
    const add = toggleLinePrefix("a\nb\nc", 0, 5, "ol");
    expect(add.replacement).toBe("1. a\n2. b\n3. c");
    const remove = toggleLinePrefix(add.replacement, 0, add.replacement.length, "ol");
    expect(remove.replacement).toBe("a\nb\nc");
  });

  it("ordered toggle-off only strips the prefix", () => {
    const r = toggleLinePrefix("1. a\n2. b", 0, 9, "ol");
    expect(r.replacement).toBe("a\nb");
  });

  it("divider replaces a single line and toggles off", () => {
    const add = toggleLinePrefix("some text", 0, 9, "hr");
    expect(add.replacement).toBe("---");
    const remove = toggleLinePrefix("---", 0, 3, "hr");
    expect(remove.replacement).toBe("");
  });

  it("divider on a multi-line region collapses to one divider", () => {
    const r = toggleLinePrefix("a\nb", 0, 3, "hr");
    expect(r.replacement).toBe("---");
  });

  it("respects the line the cursor is on, not the whole text", () => {
    const text = "one\ntwo\nthree";
    // cursor sits on "two" with an empty selection
    const r = toggleLinePrefix(text, 5, 5, "h1");
    expect(r.replacement).toBe("# two");
    expect(r.replaceStart).toBe(4);
    expect(r.replaceEnd).toBe(7);
  });
});
