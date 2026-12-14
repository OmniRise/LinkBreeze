import { describe, expect, it } from "vitest";
import {
  CTA_MAX_BUTTONS,
  ctaButtonHref,
  ctaButtonTarget,
  encodeCtaConfig,
  normalizeCtaButtons,
  parseCtaConfig,
  validateCtaButtons,
} from "@/lib/cta-config";

describe("cta-config", () => {
  it("parses a JSON string, trims labels and drops empty entries", () => {
    const list = parseCtaConfig(
      JSON.stringify([
        { label: "  Anmelden  ", url: " https://a.example ", row: 0 },
        { label: "   ", url: "https://b.example" },
        { label: "Kontakt", url: "", row: 0 },
      ]),
    );
    expect(list).toHaveLength(2);
    expect(list[0].label).toBe("Anmelden");
    expect(list[0].url).toBe("https://a.example");
    expect(list[1].url).toBeNull();
  });

  it("degrades bad JSON and non-arrays to an empty list", () => {
    expect(parseCtaConfig("{not json")).toEqual([]);
    expect(parseCtaConfig(null)).toEqual([]);
    expect(normalizeCtaButtons({ label: "x" })).toEqual([]);
  });

  it("normalizes schedule bounds to canonical UTC and keeps rows stable", () => {
    const list = normalizeCtaButtons([
      { label: "A", row: 3, scheduleStart: "2026-01-02T10:30" },
      { label: "B", row: 3 },
      { label: "C", row: 7 },
    ]);
    expect(list.map((b) => b.row)).toEqual([0, 0, 1]);
    expect(list[0].scheduleStart).toBe("2026-01-02 10:30:00");
    expect(list[0].scheduleEnd).toBeNull();
  });

  it("caps the list and round-trips through encode", () => {
    const many = Array.from({ length: CTA_MAX_BUTTONS + 5 }, (_, i) => ({ label: `B${i}` }));
    expect(normalizeCtaButtons(many)).toHaveLength(CTA_MAX_BUTTONS);
    const encoded = encodeCtaConfig([{ label: "A" }, { label: "B", url: "https://b.example" }]);
    expect(encoded).not.toBeNull();
    expect(parseCtaConfig(encoded)).toHaveLength(2);
    expect(encodeCtaConfig([])).toBeNull();
  });

  it("index 0 rides the link url, later entries use their own", () => {
    const [first, second, third] = normalizeCtaButtons([
      { label: "A" },
      { label: "B", url: "https://b.example" },
      { label: "C", url: "https://own.example" },
    ]);
    expect(ctaButtonTarget("https://link.example", first, 0)).toBe("https://link.example");
    expect(ctaButtonTarget("https://link.example", second, 1)).toBe("https://b.example");
    expect(ctaButtonTarget("https://link.example", third, 2)).toBe("https://own.example");
  });

  it("assigns stable ids: legacy by position, kept across reorder", () => {
    expect(normalizeCtaButtons([{ label: "A" }, { label: "B" }, { label: "C" }]).map((b) => b.id)).toEqual([0, 1, 2]);
    const reordered = normalizeCtaButtons([
      { id: 2, label: "C" },
      { id: 0, label: "A" },
      { id: 1, label: "B" },
    ]);
    expect(reordered.map((b) => [b.id, b.label])).toEqual([[2, "C"], [0, "A"], [1, "B"]]);
  });

  it("repairs missing and duplicate ids with max+1", () => {
    const list = normalizeCtaButtons([{ id: 4, label: "A" }, { id: 4, label: "B" }, { label: "C" }]);
    expect(list.map((b) => b.id)).toEqual([4, 5, 6]);
  });

  it("normalizes slugs and builds the /go href", () => {
    const [withSlug, plain] = normalizeCtaButtons([
      { label: "A", slug: " Mein-Slug " },
      { label: "B" },
    ]);
    expect(withSlug.slug).toBe("mein-slug");
    expect(ctaButtonHref(7, withSlug)).toBe("/go/mein-slug");
    expect(ctaButtonHref(7, plain)).toBe("/go/7?b=1");
  });

  it("rejects duplicate button slugs", () => {
    const dup = normalizeCtaButtons([
      { label: "A", slug: "x" },
      { label: "B", slug: "x" },
    ]);
    expect(validateCtaButtons(dup, "https://a.example")).toMatch(/duplicate slug/);
  });

  it("rejects bad targets and more than five buttons per row", () => {
    const ok = normalizeCtaButtons([
      { label: "A" },
      { label: "B", url: "https://b.example" },
    ]);
    expect(validateCtaButtons(ok, "https://link.example")).toBeNull();
    expect(validateCtaButtons([{ ...ok[1], url: "javascript:alert(1)" }], "")).toMatch(/valid http/);

    const crowded = normalizeCtaButtons(
      Array.from({ length: 6 }, (_, i) => ({ label: `B${i}`, url: `https://b${i}.example`, row: 0 })),
    );
    expect(validateCtaButtons(crowded, "https://link.example")).toMatch(/per row/);
  });
});
