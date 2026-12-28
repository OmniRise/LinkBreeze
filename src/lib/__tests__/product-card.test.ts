/**
 * Unit tests: product block config codec (#17). The codec is the write and
 * read boundary for the display price — the tests pin the canonical storage
 * shape and the never-throws parse posture.
 */
import { describe, it, expect } from "vitest";
import {
  PRODUCT_PRICE_MAX,
  encodeProductLinkConfig,
  parseProductLinkConfig,
  sanitizeProductCardConfig,
} from "@/lib/product-card";

describe("product-card codec", () => {
  it("sanitizes by trimming and capping the price", () => {
    expect(sanitizeProductCardConfig({ price: "  $29  " }).price).toBe("$29");
    expect(sanitizeProductCardConfig({ price: "x".repeat(99) }).price).toHaveLength(
      PRODUCT_PRICE_MAX,
    );
    expect(sanitizeProductCardConfig({ price: 42 as unknown as string }).price).toBe("");
    expect(sanitizeProductCardConfig(null).price).toBe("");
  });

  it("encodes the canonical storage shape", () => {
    expect(encodeProductLinkConfig({ price: "€19.99 / mo" })).toBe(
      '{"price":"€19.99 / mo"}',
    );
    // Absent input encodes as an empty price — a price-less product is valid.
    expect(encodeProductLinkConfig(undefined)).toBe('{"price":""}');
    expect(encodeProductLinkConfig({ price: "  " })).toBe('{"price":""}');
  });

  it("parses valid configs and returns null for junk", () => {
    expect(parseProductLinkConfig('{"price":"$29"}')).toEqual({ price: "$29" });
    // Out-of-shape payloads degrade to defaults (clamped, not rejected).
    expect(parseProductLinkConfig('{"price":42}')).toEqual({ price: "" });
    expect(parseProductLinkConfig("not json")).toBeNull();
    expect(parseProductLinkConfig('["price"]')).toBeNull();
    expect(parseProductLinkConfig(null)).toBeNull();
    expect(parseProductLinkConfig(undefined)).toBeNull();
    expect(parseProductLinkConfig("")).toBeNull();
  });

  it("round-trips encode -> parse", () => {
    const raw = encodeProductLinkConfig({ price: "  12.50 CHF  " });
    expect(parseProductLinkConfig(raw)).toEqual({ price: "12.50 CHF" });
  });
});
