import { describe, it, expect } from "vitest";
import {
  normalizeFaqItems,
  encodeFaqConfig,
  encodeFaqConfigForStorage,
  parseFaqConfig,
  FAQ_MAX_ITEMS,
} from "@/lib/faq-config";

describe("normalizeFaqItems", () => {
  it("trims fields and drops items without a question", () => {
    expect(
      normalizeFaqItems([
        { q: "  Wie?  ", a: " So. " },
        { q: "   ", a: "no question" },
        { q: "", a: "still no question" },
        { a: "question missing entirely" },
      ]),
    ).toEqual([{ q: "Wie?", a: "So." }]);
  });

  it("answers may be empty (question-only rows are valid)", () => {
    expect(normalizeFaqItems([{ q: "Nur eine Frage?", a: "" }])).toEqual([
      { q: "Nur eine Frage?", a: "" },
    ]);
    expect(normalizeFaqItems([{ q: "Nur eine Frage?" }])).toEqual([
      { q: "Nur eine Frage?", a: "" },
    ]);
  });

  it("parses a JSON string and degrades bad JSON to an empty list", () => {
    expect(normalizeFaqItems(JSON.stringify([{ q: "A" }, { q: "B" }]))).toEqual([
      { q: "A", a: "" },
      { q: "B", a: "" },
    ]);
    expect(normalizeFaqItems("{not json")).toEqual([]);
    expect(normalizeFaqItems(42)).toEqual([]);
    expect(normalizeFaqItems(null)).toEqual([]);
  });

  it("caps the list at FAQ_MAX_ITEMS", () => {
    const many = Array.from({ length: FAQ_MAX_ITEMS + 5 }, (_, i) => ({ q: `Q${i}` }));
    expect(normalizeFaqItems(many)).toHaveLength(FAQ_MAX_ITEMS);
  });
});

describe("encodeFaqConfigForStorage", () => {
  it("stores only for faq-type rows", () => {
    const items = [{ q: "Q", a: "A" }];
    expect(encodeFaqConfigForStorage(items, "faq")).toBe(JSON.stringify([{ q: "Q", a: "A" }]));
    expect(encodeFaqConfigForStorage(items, "url")).toBeNull();
    expect(encodeFaqConfigForStorage(items, "container")).toBeNull();
  });

  it("collapses an empty list to null", () => {
    expect(encodeFaqConfig([])).toBeNull();
    expect(encodeFaqConfig([{ q: "", a: "" }])).toBeNull();
    expect(encodeFaqConfigForStorage([], "faq")).toBeNull();
  });

  it("encodeFaqConfig keeps valid entries verbatim", () => {
    expect(encodeFaqConfig([{ q: "Q", a: "A" }])).toBe(JSON.stringify([{ q: "Q", a: "A" }]));
  });
});

describe("parseFaqConfig", () => {
  it("round-trips the storage form", () => {
    const stored = encodeFaqConfig([{ q: "Q1", a: "A1" }, { q: "Q2", a: "" }]);
    expect(parseFaqConfig(stored)).toEqual([
      { q: "Q1", a: "A1" },
      { q: "Q2", a: "" },
    ]);
  });

  it("degrades null/undefined/bad JSON to an empty list", () => {
    expect(parseFaqConfig(null)).toEqual([]);
    expect(parseFaqConfig(undefined)).toEqual([]);
    expect(parseFaqConfig("nope{")).toEqual([]);
  });
});
