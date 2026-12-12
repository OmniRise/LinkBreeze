import { describe, it, expect } from "vitest";
import {
  MAX_SAVED_FILTERS,
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_LINK,
  normalizeTags,
  parseSavedFilterQuery,
  parseTagsFieldValue,
} from "@/lib/link-tags";

describe("normalizeTags", () => {
  it("trims, lowercases, and drops empties", () => {
    expect(normalizeTags(["  Marketing ", "", "  ", "NEWS"])).toEqual([
      "marketing",
      "news",
    ]);
  });

  it("dedupes case-insensitively (first occurrence wins, order kept)", () => {
    expect(normalizeTags(["Press", "press", "PRESS", "media"])).toEqual([
      "press",
      "media",
    ]);
  });

  it("ignores non-string entries", () => {
    expect(normalizeTags([1, null, { x: 1 }, "ok", undefined])).toEqual(["ok"]);
  });

  it("truncates a tag to the per-tag length cap", () => {
    const long = "x".repeat(MAX_TAG_LENGTH + 50);
    const out = normalizeTags([long]);
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(MAX_TAG_LENGTH);
  });

  it("caps the list at MAX_TAGS_PER_LINK entries", () => {
    const many = Array.from({ length: MAX_TAGS_PER_LINK + 10 }, (_, i) => `t${i}`);
    expect(normalizeTags(many)).toHaveLength(MAX_TAGS_PER_LINK);
    expect(normalizeTags(many)[MAX_TAGS_PER_LINK - 1]).toBe(
      `t${MAX_TAGS_PER_LINK - 1}`,
    );
  });

  it("handles unicode tags (CJK, accented) untouched beyond casing", () => {
    expect(normalizeTags([" press ", "Übung", "広報"])).toEqual(
      ["press", "übung", "広報"],
    );
  });
});

describe("parseTagsFieldValue (tri-state carrier)", () => {
  it("parses a JSON array and canonicalizes it", () => {
    const res = parseTagsFieldValue('[" A ","a","B"]');
    expect(res).toEqual({ ok: true, tags: ["a", "b"] });
  });

  it("an empty array is a legitimate WRITE (clear all tags)", () => {
    expect(parseTagsFieldValue("[]")).toEqual({ ok: true, tags: [] });
  });

  it("malformed JSON is a validation error, never a silent clear", () => {
    const res = parseTagsFieldValue("{not json");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/JSON/i);
  });

  it("a non-array JSON payload is a validation error", () => {
    expect(parseTagsFieldValue('"tags"').ok).toBe(false);
    expect(parseTagsFieldValue('{"tags":[]}').ok).toBe(false);
  });

  it("a non-string field value is a validation error", () => {
    expect(parseTagsFieldValue(null).ok).toBe(false);
    const fileLike = new File(["[]"], "tags.json");
    expect(parseTagsFieldValue(fileLike).ok).toBe(false);
  });
});

describe("parseSavedFilterQuery (stored query payload)", () => {
  it("parses the tags array and canonicalizes it", () => {
    expect(parseSavedFilterQuery('{"tags":[" A ","a","B"]}')).toEqual({
      tags: ["a", "b"],
    });
  });

  it("the saved-filter cap constant stays in the pure lib (use-server files cannot export values)", () => {
    expect(MAX_SAVED_FILTERS).toBeGreaterThan(0);
  });

  it("degrades malformed or wrong-shaped payloads to no tags", () => {
    expect(parseSavedFilterQuery("{bad")).toEqual({ tags: [] });
    expect(parseSavedFilterQuery('"x"')).toEqual({ tags: [] });
    expect(parseSavedFilterQuery('{"tags":"nope"}')).toEqual({ tags: [] });
    expect(parseSavedFilterQuery(null)).toEqual({ tags: [] });
    expect(parseSavedFilterQuery(undefined)).toEqual({ tags: [] });
  });
});
