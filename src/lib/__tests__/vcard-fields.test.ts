import { describe, it, expect } from "vitest";
import {
  parseVCardFieldsParam,
  blockSelected,
  scalarSelected,
  blockDisplayLabel,
  VCARD_BLOCK_LIMITS,
} from "@/lib/vcard-fields";

describe("parseVCardFieldsParam", () => {
  it("returns null (full card) for null/empty input", () => {
    expect(parseVCardFieldsParam(null)).toBeNull();
    expect(parseVCardFieldsParam(undefined)).toBeNull();
    expect(parseVCardFieldsParam("")).toBeNull();
    expect(parseVCardFieldsParam("   ")).toBeNull();
  });

  it("parses valid tokens case-insensitively into a set", () => {
    expect(parseVCardFieldsParam("Phone.1, ADDRESS.2 , birthday")).toEqual(
      new Set(["phone.1", "address.2", "birthday"]),
    );
  });

  it("dedupes tokens", () => {
    expect(parseVCardFieldsParam("phone.1,phone.1")).toEqual(new Set(["phone.1"]));
  });

  it("rejects the WHOLE param when one token is invalid (no partial leak)", () => {
    expect(parseVCardFieldsParam("phone.1,hax")).toBeNull();
    expect(parseVCardFieldsParam("phone.0")).toBeNull();
    expect(parseVCardFieldsParam("phone.99")).toBeNull();
    expect(parseVCardFieldsParam("phone")).toBeNull();
    expect(parseVCardFieldsParam("note.1")).toBeNull();
    expect(parseVCardFieldsParam("phone.1;DROP TABLE")).toBeNull();
  });

  it("accepts all block kinds", () => {
    expect(parseVCardFieldsParam("phone.1,email.10,address.10,url.10,social.20,note")).toEqual(
      new Set(["phone.1", "email.10", "address.10", "url.10", "social.20", "note"]),
    );
  });
});

describe("blockSelected / scalarSelected", () => {
  it("no filter = everything selected", () => {
    expect(blockSelected(null, "phone", 5)).toBe(true);
    expect(scalarSelected(undefined, "note")).toBe(true);
  });

  it("filter selects 1-based indices", () => {
    const fields = new Set(["phone.2", "note"]);
    expect(blockSelected(fields, "phone", 0)).toBe(false);
    expect(blockSelected(fields, "phone", 1)).toBe(true);
    expect(blockSelected(fields, "email", 0)).toBe(false);
    expect(scalarSelected(fields, "note")).toBe(true);
    expect(scalarSelected(fields, "birthday")).toBe(false);
  });
});

describe("blockDisplayLabel", () => {
  it("prefers the set label, falls back to the value", () => {
    expect(blockDisplayLabel("phone", 0, "Praxis", "+491701")).toBe("Praxis");
    expect(blockDisplayLabel("phone", 1, null, "+491701")).toBe("+491701");
    expect(blockDisplayLabel("phone", 2, "  ", "")).toBe("phone.3");
  });
});

describe("VCARD_BLOCK_LIMITS", () => {
  it("mirrors the v2 schema limits", () => {
    expect(VCARD_BLOCK_LIMITS).toEqual({ phone: 10, email: 10, address: 10, url: 10, social: 20 });
  });
});
