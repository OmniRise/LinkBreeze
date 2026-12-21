import { describe, it, expect } from "vitest";
import {
  parseVCardExtra,
  encodeVCardExtra,
  parseVCardExtraPayload,
} from "@/lib/vcard-extra";

describe("parseVCardExtra (v2 layout)", () => {
  it("parses a valid v2 layout", () => {
    const raw = encodeVCardExtra({
      layout: [
        { kind: "phone", label: "Praxis", value: "+49 40 1", type: "work" },
        { kind: "divider", label: "Privat" },
        { kind: "text", title: "Hallo", body: "Welt" },
      ],
    });
    const cfg = parseVCardExtra(raw);
    expect(cfg?.v).toBe(2);
    expect(cfg?.layout).toHaveLength(3);
    expect(cfg?.layout[0]).toMatchObject({ kind: "phone", type: "work" });
  });

  it("migrates v1 arrays -> v2 layout", () => {
    const v1 = JSON.stringify({
      v: 1,
      phones: [{ label: "Praxis", value: "+49 40 1" }],
      emails: [{ label: null, value: "hi@x.dev" }],
      addresses: [],
      urls: [{ label: "Shop", value: "https://x.dev" }],
      socials: [],
      custom: [{ kind: "text", title: "Hallo", body: "Welt" }],
    });
    const cfg = parseVCardExtra(v1);
    expect(cfg?.v).toBe(2);
    expect(cfg?.layout.map((e) => e.kind)).toEqual(["phone", "email", "url", "text"]);
  });

  it("degrades malformed/tampered JSON to null", () => {
    expect(parseVCardExtra(null)).toBeNull();
    expect(parseVCardExtra("{nope")).toBeNull();
    expect(parseVCardExtra(JSON.stringify({ v: 3 }))).toBeNull();
    expect(parseVCardExtra(JSON.stringify({ v: 1, phones: "x" }))).toBeNull();
  });
});

describe("encodeVCardExtra", () => {
  it("drops malformed rows individually, keeps valid ones", () => {
    const cfg = parseVCardExtra(
      encodeVCardExtra({
        layout: [
          { kind: "phone", label: null, value: " +49 1 ", type: "work" },
          { kind: "phone", label: "Ghost", value: "   " },
          { kind: "text", title: "T", body: "" },
          { kind: "url", label: "Shop", value: "https://x.dev" },
        ],
      } as never),
    );
    expect(cfg?.layout.map((e) => e.kind)).toEqual(["phone", "url"]);
    expect(cfg?.layout[0]).toMatchObject({ value: "+49 1", type: "work" });
  });

  it("keeps social rows (url is their content) and derives empty platforms", () => {
    // Before the #149 follow-up, social rows failed the value-based
    // hasContent check AND the min(1) platform rule and were ALL dropped.
    const cfg = parseVCardExtra(
      encodeVCardExtra({
        layout: [
          { kind: "social", platform: "", url: " https://instagram.com/acme " },
          { kind: "social", platform: "My Site", url: "https://acme.works" },
          { kind: "social", platform: "Ghost", url: "  " },
        ],
      } as never),
    );
    expect(cfg?.layout).toHaveLength(2);
    expect(cfg?.layout[0]).toMatchObject({ platform: "Instagram", url: "https://instagram.com/acme" });
    expect(cfg?.layout[1]).toMatchObject({ platform: "My Site" });
  });
});

describe("parseVCardExtraPayload", () => {
  it("accepts a layout payload", () => {
    const payload = parseVCardExtraPayload(
      JSON.stringify({
        v: 2,
        layout: [{ kind: "phone", label: "Praxis", value: "+4940 1", type: "work" }],
      }),
    );
    expect(payload?.layout).toHaveLength(1);
  });

  it("degrades non-object / malformed payloads to null", () => {
    expect(parseVCardExtraPayload(null)).toBeNull();
    expect(parseVCardExtraPayload("[1,2]")).toBeNull();
    expect(parseVCardExtraPayload("nope")).toBeNull();
    expect(parseVCardExtraPayload(JSON.stringify({ layout: "x" }))).toBeNull();
  });
});
