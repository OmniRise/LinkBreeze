import { describe, it, expect } from "vitest";
import {
  CONTAINER_MAX_ITEMS,
  containerItemHref,
  encodeContainerConfig,
  encodeContainerConfigForStorage,
  normalizeContainerItems,
  parseContainerConfig,
  validateContainerItems,
} from "@/lib/container-config";

describe("normalizeContainerItems", () => {
  it("parses a JSON string and an array identically", () => {
    const array = [{ label: "Docs", url: "https://docs.example.com" }];
    expect(normalizeContainerItems(JSON.stringify(array))).toEqual(
      normalizeContainerItems(array),
    );
  });

  it("assigns legacy lists positional ids 0..n-1 and keeps them stable on re-save", () => {
    const first = normalizeContainerItems([
      { label: "A", url: "https://a.example.com" },
      { label: "B", url: "https://b.example.com" },
    ]);
    expect(first.map((i) => i.id)).toEqual([0, 1]);
    const second = normalizeContainerItems(first);
    expect(second.map((i) => i.id)).toEqual([0, 1]);
  });

  it("keeps valid unique ids and fills the rest with max+1", () => {
    const items = normalizeContainerItems([
      { id: 5, label: "A", url: "https://a.example.com" },
      { id: 5, label: "B", url: "https://b.example.com" }, // duplicate id
      { label: "C", url: "https://c.example.com" },
    ]);
    expect(items.map((i) => i.id)).toEqual([5, 6, 7]);
  });

  it("drops entries without a label and caps the list", () => {
    const many = Array.from({ length: CONTAINER_MAX_ITEMS + 5 }, (_, i) => ({
      label: `Item ${i}`,
      url: `https://x${i}.example.com`,
    }));
    expect(normalizeContainerItems(many)).toHaveLength(CONTAINER_MAX_ITEMS);
    expect(normalizeContainerItems([{ label: "  ", url: "https://x.example.com" }])).toEqual([]);
  });

  it("normalizes datetime-local schedule bounds to canonical UTC strings", () => {
    const items = normalizeContainerItems([
      { label: "A", url: "https://a.example.com", scheduleStart: "2026-01-01T10:00" },
    ]);
    expect(items[0].scheduleStart).toBe("2026-01-01 10:00:00");
  });

  it("never throws on garbage (degrades to an empty list)", () => {
    expect(parseContainerConfig("not json")).toEqual([]);
    expect(parseContainerConfig(null)).toEqual([]);
    expect(parseContainerConfig(undefined)).toEqual([]);
    expect(parseContainerConfig('{"a":1}')).toEqual([]);
  });
});

describe("encodeContainerConfig(ForStorage)", () => {
  it("collapses an empty list to null", () => {
    expect(encodeContainerConfig([])).toBeNull();
    expect(encodeContainerConfig(null)).toBeNull();
  });

  it("stores JSON only for container-type links", () => {
    const items = [{ label: "A", url: "https://a.example.com" }];
    expect(encodeContainerConfigForStorage(items, "container")).not.toBeNull();
    // Converting away from container clears the stored list.
    expect(encodeContainerConfigForStorage(items, "url")).toBeNull();
    expect(encodeContainerConfigForStorage(items, "text")).toBeNull();
  });
});

describe("containerItemHref", () => {
  it("prefers the vanity slug", () => {
    expect(
      containerItemHref(7, {
        id: 3,
        label: "S",
        url: "https://s.example.com",
        scheduleStart: null,
        scheduleEnd: null,
        slug: "shop",
      }),
    ).toBe("/go/shop");
  });

  it("falls back to ?c=<id>", () => {
    expect(
      containerItemHref("folder", {
        id: 3,
        label: "D",
        url: "https://d.example.com",
        scheduleStart: null,
        scheduleEnd: null,
        slug: null,
      }),
    ).toBe("/go/folder?c=3");
  });
});

describe("validateContainerItems", () => {
  const item = (overrides: Record<string, unknown> = {}) => ({
    id: 0,
    label: "A",
    url: "https://a.example.com",
    scheduleStart: null,
    scheduleEnd: null,
    slug: null,
    ...overrides,
  });

  it("accepts a valid list", () => {
    expect(validateContainerItems([item(), item({ slug: "shop" })])).toBeNull();
  });

  it("rejects an item without an http(s) target of its own", () => {
    expect(validateContainerItems([item({ url: "" })])).toMatch(/URL is required/);
    expect(validateContainerItems([item({ url: "javascript:alert(1)" })])).toMatch(
      /URL is required/,
    );
  });

  it("rejects duplicate and invalid slugs", () => {
    expect(
      validateContainerItems([item({ slug: "shop" }), item({ slug: "shop" })]),
    ).toMatch(/duplicate slug/);
    expect(validateContainerItems([item({ slug: "Not Valid!" })])).toMatch(/invalid slug/);
  });

  it("rejects lists over the cap", () => {
    const many = Array.from({ length: CONTAINER_MAX_ITEMS + 1 }, (_, i) =>
      item({ url: `https://x${i}.example.com` }),
    );
    expect(validateContainerItems(many)).toMatch(/At most/);
  });
});
