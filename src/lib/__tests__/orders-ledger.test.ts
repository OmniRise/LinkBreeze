/**
 * Unit tests: orders ledger display helpers (#17) — provider-correct money
 * formatting (minor units, per-currency scale) and the source label map.
 */
import { describe, it, expect } from "vitest";
import { formatOrderAmount, orderSourceLabel } from "@/lib/orders-ledger";

describe("formatOrderAmount", () => {
  it("scales two-decimal currencies", () => {
    expect(formatOrderAmount(2900, "usd").text).toBe("$29.00");
    expect(formatOrderAmount(2990, "EUR").text).toBe("€29.90");
  });

  it("uses the zero-decimal scale for yen", () => {
    expect(formatOrderAmount(1200, "jpy").text).toBe("¥1,200");
  });

  it("degrades honestly on missing data and unknown codes", () => {
    expect(formatOrderAmount(null, "usd").text).toBe("—");
    expect(formatOrderAmount(undefined, null).text).toBe("—");
    expect(formatOrderAmount(123, null).text).toBe("123");
    expect(formatOrderAmount(123, "xyz").text).toBe("123 XYZ");
  });
});

describe("orderSourceLabel", () => {
  it("labels known sources and passes unknown ones through", () => {
    expect(orderSourceLabel("stripe")).toBe("Stripe");
    expect(orderSourceLabel("gumroad")).toBe("gumroad");
  });
});
