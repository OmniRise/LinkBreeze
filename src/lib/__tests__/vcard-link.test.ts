import { describe, it, expect } from "vitest";
import {
  parseVCardLinkConfig,
  encodeVCardLinkConfig,
  parseVCardDataPayload,
  layoutToArrays,
  buildCustomVCard,
  type VCardLinkConfig,
} from "@/lib/vcard-link";
import type { PageRow } from "@/server/queries";

const V4 = (layout: Array<Record<string, unknown>>, extra?: Partial<Record<string, unknown>>) =>
  JSON.stringify({ v: 4, organization: null, jobTitle: null, birthday: null, note: null, layout, ...extra });

describe("parseVCardLinkConfig (v4)", () => {
  it("parses a valid v4 config with mixed layout", () => {
    const cfg = parseVCardLinkConfig(
      V4([
        { kind: "phone", label: "Praxis", value: "+4940 1", type: "work", icon: "briefcase" },
        { kind: "divider", label: "Privat" },
        { kind: "email", label: null, value: "hi@acme.com" },
        {
          kind: "section",
          title: "Standorte",
          items: [
            { kind: "address", label: "Büro", street: "Hauptstr. 1", city: "Lübeck", zip: "23552", country: "DE", note: null },
            { kind: "text", title: null, body: "Einfach klingeln." },
          ],
        },
      ]),
    );
    expect(cfg?.v).toBe(4);
    expect(cfg?.layout).toHaveLength(4);
    expect(cfg?.layout[0]).toMatchObject({ kind: "phone", label: "Praxis" });
    expect(cfg?.layout[3]).toMatchObject({ kind: "section", title: "Standorte" });
  });

  it("migrates v3 (arrays + custom) -> v4 layout", () => {
    const v3 = JSON.stringify({
      v: 3,
      organization: "Acme",
      jobTitle: null,
      birthday: null,
      note: null,
      phones: [{ label: "Praxis", value: "+4940 1", type: "work" }],
      emails: [{ label: null, value: "hi@acme.com" }],
      addresses: [],
      urls: [],
      socials: [{ platform: "instagram", url: "https://instagram.com/acme" }],
      custom: [
        { kind: "divider", label: "Privat" },
        { kind: "text", title: "Hallo", body: "Welt" },
      ],
    });
    const cfg = parseVCardLinkConfig(v3);
    expect(cfg?.v).toBe(4);
    expect(cfg?.layout.map((e) => e.kind)).toEqual([
      "phone", "email", "social", "divider", "text",
    ]);
    expect(cfg?.layout[0]).toMatchObject({ kind: "phone", label: "Praxis" });
  });

  it("migrates v2 (no custom) and v1 (scalars) to v4", () => {
    const v2 = parseVCardLinkConfig(
      JSON.stringify({
        v: 2, organization: null, jobTitle: null, birthday: null, note: null,
        phones: [{ label: null, value: "+111", type: "cell" }],
        emails: [], addresses: [], urls: [], socials: [],
      }),
    );
    expect(v2?.v).toBe(4);
    expect(v2?.layout.map((e) => e.kind)).toEqual(["phone"]);

    const v1 = parseVCardLinkConfig(
      JSON.stringify({ v: 1, organization: "Acme", jobTitle: null, email: "hi@acme.com", phone: "+111", address: "12 Main St" }),
    );
    expect(v1?.v).toBe(4);
    expect(v1?.layout.map((e) => e.kind)).toEqual(["phone", "email", "address"]);
    expect(v1?.organization).toBe("Acme");
  });

  it("degrades malformed/tampered shapes to null", () => {
    expect(parseVCardLinkConfig(null)).toBeNull();
    expect(parseVCardLinkConfig("{not json")).toBeNull();
    expect(parseVCardLinkConfig(JSON.stringify({ v: 5 }))).toBeNull();
    expect(parseVCardLinkConfig(JSON.stringify({ v: 4, layout: 5 }))).toBeNull();
    expect(parseVCardLinkConfig(JSON.stringify({ v: 1, organization: 42 }))).toBeNull();
    // section nesting is rejected (items may not contain sections)
    expect(
      parseVCardLinkConfig(
        V4([{ kind: "section", title: null, items: [{ kind: "section", title: null, items: [] }] }]),
      ),
    ).toBeNull();
  });
});

describe("encodeVCardLinkConfig (v4)", () => {
  it("sanitizes the layout: empties drop individually, valid ones survive", () => {
    const cfg = parseVCardLinkConfig(
      encodeVCardLinkConfig({
        organization: "  Spaced  ",
        layout: [
          { kind: "phone", label: null, value: "  +49 170 1  ", type: "work" } as never,
          { kind: "phone", label: null, value: "   ", type: "cell" } as never,
          { kind: "text", title: null, body: "" } as never,
          { kind: "divider", label: "ok" } as never,
          { kind: "section", title: "Leer", items: [] } as never,
          { kind: "email", label: null, value: "hi@acme.com" } as never,
        ],
      }),
    );
    expect(cfg?.v).toBe(4);
    expect(cfg?.organization).toBe("Spaced");
    // empty phone + empty text + empty section dropped; divider + email stay
    expect(cfg?.layout.map((e) => e.kind)).toEqual(["phone", "divider", "email"]);
  });

  it("caps the layout at 40 entries (encode pre-trims)", () => {
    const layout = Array.from({ length: 41 }, (_, i) => ({ kind: "divider", label: `d${i}` }));
    const cfg = parseVCardLinkConfig(encodeVCardLinkConfig({ layout: layout as never }));
    expect(cfg?.layout).toHaveLength(40);
  });
});

describe("parseVCardDataPayload (v4 layout)", () => {
  it("accepts the dialog's layout payload and keeps structure", () => {
    const payload = parseVCardDataPayload(
      JSON.stringify({
        organization: " Acme ",
        layout: [
          { kind: "phone", label: "Praxis", value: "+4940 1", type: "work", icon: "briefcase" },
          { kind: "section", title: "Orte", items: [{ kind: "address", street: "Hauptstr. 1", city: "Lübeck", zip: null, country: null, note: null }] },
        ],
      }),
    );
    expect(payload?.organization).toBe("Acme");
    expect(payload?.layout).toHaveLength(2);
    expect(((payload?.layout ?? [])[1] as { items?: unknown[] } | undefined)?.items?.length ?? 0).toBe(1);
  });

  it("accepts legacy v3 array payloads (older tabs)", () => {
    const payload = parseVCardDataPayload(
      JSON.stringify({
        phones: [{ label: "Praxis", value: "+4940 1", type: "work" }],
        emails: [{ label: null, value: "hi@acme.com" }],
      }),
    );
    expect((payload?.layout ?? []).map((e) => e.kind)).toEqual(["phone", "email"]);
  });

  it("degrades malformed payloads to null", () => {
    expect(parseVCardDataPayload(null)).toBeNull();
    expect(parseVCardDataPayload("not json")).toBeNull();
    expect(parseVCardDataPayload("[1]")).toBeNull();
  });

  it("keeps photoUrl in every payload branch", () => {
    const photo = "https://example.com/me.jpg";
    // layout branch
    const layoutPayload = parseVCardDataPayload(
      JSON.stringify({ photoUrl: photo, layout: [{ kind: "divider" }] }),
    );
    expect(layoutPayload?.photoUrl).toBe(photo);
    // scalar branch (no layout, no arrays)
    const scalarPayload = parseVCardDataPayload(JSON.stringify({ photoUrl: photo }));
    expect(scalarPayload?.photoUrl).toBe(photo);
    // legacy v3 arrays branch
    const legacyPayload = parseVCardDataPayload(
      JSON.stringify({ photoUrl: photo, phones: [{ value: "+49 1" }] }),
    );
    expect(legacyPayload?.photoUrl).toBe(photo);
    // over-long URLs truncate to the photoUrlSchema max (clamping contract)
    const long: string = "https://x.test/" + "a".repeat(600);
    const clamped = parseVCardDataPayload(JSON.stringify({ photoUrl: long, layout: [] }));
    expect(clamped?.photoUrl).toHaveLength(500);
    // the clamped value still passes the stored-config schema on encode
    const cfg = parseVCardLinkConfig(encodeVCardLinkConfig(clamped!));
    expect(cfg?.photoUrl).toHaveLength(500);
  });

  it("keeps birthday/note a dialog save round-trips", () => {
    const payload = parseVCardDataPayload(
      JSON.stringify({ birthday: "1990-04-01", note: "call first", layout: [] }),
    );
    const cfg = parseVCardLinkConfig(encodeVCardLinkConfig(payload!));
    expect(cfg?.birthday).toBe("1990-04-01");
    expect(cfg?.note).toBe("call first");
  });
});

describe("social rows survive the save (#149 follow-up)", () => {
  it("keeps well-formed social rows that carry a url (not a value)", () => {
    const payload = parseVCardDataPayload(
      JSON.stringify({
        layout: [
          { kind: "social", platform: "", url: " https://instagram.com/acme " },
          { kind: "social", platform: "", url: "https://github.com/acme" },
        ],
      }),
    );
    const cfg = parseVCardLinkConfig(encodeVCardLinkConfig(payload!));
    const socials = cfg?.layout.filter((e) => e.kind === "social") ?? [];
    // before the fix: payload with 2 social rows -> 0 survive
    expect(socials).toHaveLength(2);
  });

  it("derives an empty platform from the URL host; explicit platforms stay", () => {
    const payload = parseVCardDataPayload(
      JSON.stringify({
        layout: [
          { kind: "social", platform: "", url: "https://instagram.com/acme" },
          { kind: "social", platform: "  ", url: "https://github.com/acme" },
          { kind: "social", platform: "My Portfolio", url: "https://acme.works" },
        ],
      }),
    );
    const cfg = parseVCardLinkConfig(encodeVCardLinkConfig(payload!));
    const socials = cfg?.layout.filter((e) => e.kind === "social") as Array<{ platform: string; url: string }>;
    expect(socials.map((s) => s.platform)).toEqual(["Instagram", "GitHub", "My Portfolio"]);
  });

  it("falls back to the generic 'social' label for unknown hosts", () => {
    const payload = parseVCardDataPayload(
      JSON.stringify({ layout: [{ kind: "social", platform: "", url: "https://unknown.example/@acme" }] }),
    );
    const cfg = parseVCardLinkConfig(encodeVCardLinkConfig(payload!));
    expect((cfg?.layout[0] as { platform: string }).platform).toBe("social");
  });

  it("drops social rows without a url and keeps section socials", () => {
    const payload = parseVCardDataPayload(
      JSON.stringify({
        layout: [
          { kind: "social", platform: "Instagram", url: "   " },
          { kind: "section", title: "Elsewhere", items: [{ kind: "social", platform: "", url: "https://tiktok.com/@acme" }] },
        ],
      }),
    );
    const cfg = parseVCardLinkConfig(encodeVCardLinkConfig(payload!));
    expect(cfg?.layout.filter((e) => e.kind === "social")).toHaveLength(0);
    const section = cfg?.layout.find((e) => e.kind === "section") as { items: Array<{ platform: string }> } | undefined;
    expect(section?.items).toHaveLength(1);
    expect(section?.items[0]?.platform).toBe("TikTok");
  });
});

describe("layoutToArrays (VCF projection)", () => {
  it("projects kind-grouped arrays in layout order; drops structure blocks", () => {
    const arrays = layoutToArrays([
      { kind: "email", label: null, value: "hi@acme.com" },
      { kind: "divider", label: "x" },
      { kind: "phone", label: "Praxis", value: "+4940 1", type: "work", icon: "briefcase" },
      { kind: "section", title: "S", items: [{ kind: "phone", label: null, value: "+111", type: "cell" }] },
      { kind: "text", title: null, body: "nur popup" },
    ]);
    expect(arrays.phones.map((p) => p.value)).toEqual(["+4940 1", "+111"]);
    expect(arrays.emails.map((e) => e.value)).toEqual(["hi@acme.com"]);
    expect(arrays.addresses).toEqual([]);
  });
});

describe("buildCustomVCard (v4)", () => {
  const page = {
    slug: "rene",
    avatarUrl: "/api/uploads/avatar.jpg",
    socialLinks: JSON.stringify([{ platform: "instagram", url: "https://instagram.com/rene" }]),
  } as unknown as PageRow;
  const origin = "https://links.example.com";

  const config: VCardLinkConfig = {
    v: 4,
    organization: "Acme",
    jobTitle: null,
    birthday: null,
    note: null,
    layout: [
      { kind: "phone", label: "Praxis", value: "+4940 1", type: "work" },
      { kind: "section", title: "Mehr", items: [{ kind: "email", label: "Buch", value: "buch@acme.com" }] },
    ],
  };

  it("projects the layout into the VCF; structure blocks never appear", () => {
    const vcard = buildCustomVCard({ title: "WhatsApp orders" }, config, page, origin);
    expect(vcard).toContain("FN:WhatsApp orders");
    expect(vcard).toContain("ORG:Acme");
    expect(vcard).toContain("item1.TEL;TYPE=WORK:+4940 1");
    expect(vcard).toContain("item1.X-ABLabel:Praxis");
    expect(vcard).toContain("EMAIL;TYPE=INTERNET:buch@acme.com");
    expect(vcard).toContain("PHOTO;VALUE=uri:");
    expect(vcard).toContain("X-SOCIALPROFILE;TYPE=instagram:https://instagram.com/rene");
    expect(vcard).not.toContain("Mehr"); // section title stays out
    expect(vcard).not.toContain("NICKNAME:");
  });

  it("fields filter keeps only the selected blocks", () => {
    const wide: VCardLinkConfig = {
      ...config,
      layout: [
        { kind: "phone", label: "Praxis", value: "+4940 1", type: "work" },
        { kind: "phone", label: "Privat", value: "+4940 2", type: "home" },
        { kind: "email", label: null, value: "hi@acme.com" },
        { kind: "address", label: "Büro", street: "Hauptstr. 1", city: null, zip: null, country: null, note: null },
      ],
    };
    const vcard = buildCustomVCard({ title: "Card" }, wide, page, origin, new Set(["phone.2", "address.1"]));
    expect(vcard).toContain("+4940 2");
    expect(vcard).toContain("ADR;TYPE=WORK:;;Hauptstr. 1;;;;");
    expect(vcard).not.toContain("+4940 1");
    expect(vcard).not.toContain("hi@acme.com");
  });

  it("keeps URL pointing at the page address", () => {
    const vcard = buildCustomVCard({ title: "X" }, config, page, origin);
    expect(vcard).toContain("URL:https://links.example.com/rene");
    expect(vcard).toContain("END:VCARD");
  });
});
