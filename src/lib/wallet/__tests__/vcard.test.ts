import { describe, it, expect } from "vitest";
import { buildVCard, vcardFilename, pageToVCardInput } from "../vcard";

describe("buildVCard", () => {
  const base = {
    title: "Jane Doe",
    slug: "jane",
    origin: "https://links.example.com",
  };

  it("produces a minimal spec-valid vCard 3.0", () => {
    const vc = buildVCard(base);
    expect(vc).toContain("BEGIN:VCARD");
    expect(vc).toContain("VERSION:3.0");
    expect(vc).toContain("FN:Jane Doe");
    expect(vc).toContain("URL:https://links.example.com/jane");
    expect(vc).toContain("END:VCARD");
    expect(vc.endsWith("\r\n")).toBe(true);
  });

  it("uses CRLF line endings (RFC 6350)", () => {
    const vc = buildVCard(base);
    // No bare LF outside CRLF pairs
    expect(vc.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("escapes commas, semicolons, backslashes and newlines in values", () => {
    const vc = buildVCard({
      ...base,
      title: "Doe, Jane; CEO\\Boss\nsecond line",
    });
    expect(vc).toContain(
      "FN:Doe\\, Jane\\; CEO\\\\Boss\\nsecond line",
    );
  });

  it("includes NOTE when bio is present and skips it when blank", () => {
    const withBio = buildVCard({ ...base, bio: "Designer & maker" });
    expect(withBio).toContain("NOTE:Designer & maker");

    const blankBio = buildVCard({ ...base, bio: "   " });
    expect(blankBio).not.toContain("NOTE:");
  });

  it("omits ORG when no organization given (no hardcoded brand)", () => {
    const vc = buildVCard(base);
    expect(vc).not.toContain("ORG:");
  });

  it("escapes ORG when provided", () => {
    const vc = buildVCard({ ...base, organization: "Acme, Inc" });
    expect(vc).toContain("ORG:Acme\\, Inc");
  });

  it("emits the extended contact fields only when set", () => {
    const vc = buildVCard({
      ...base,
      jobTitle: "Founder",
      email: "hi@acme.dev",
      phone: "+212600000000",
      address: "Casablanca, MA",
      photoUrl: "https://acme.dev/me.png",
      socials: [{ platform: "x", url: "https://x.com/acme" }],
    });
    expect(vc).toContain("TITLE:Founder");
    expect(vc).toContain("EMAIL;TYPE=INTERNET:hi@acme.dev");
    expect(vc).toContain("TEL;TYPE=CELL:+212600000000");
    expect(vc).toContain("ADR;TYPE=WORK:;;Casablanca\\, MA");
    expect(vc).toContain("PHOTO;VALUE=uri:https://acme.dev/me.png");
    expect(vc).toContain("X-SOCIALPROFILE;TYPE=x:https://x.com/acme");
  });

  it("pageToVCardInput layers vcard_* overrides over page data", () => {
    const page = {
      title: "Jane",
      slug: "jane",
      bio: "Designer",
      socialLinks: JSON.stringify([{ platform: "x", url: "https://x.com/jane" }]),
      avatarUrl: "/api/uploads/a.png",
      vcardOrganization: "Acme",
      vcardJobTitle: null,
      vcardEmail: "jane@acme.dev",
      vcardPhone: null,
      vcardAddress: null,
    } as unknown as Parameters<typeof pageToVCardInput>[0];
    const input = pageToVCardInput(page, "https://links.example.com");
    expect(input.organization).toBe("Acme");
    expect(input.email).toBe("jane@acme.dev");
    expect(input.jobTitle).toBeNull();
    expect(input.photoUrl).toBe("https://links.example.com/api/uploads/a.png");
    expect(input.socials).toEqual([{ platform: "x", url: "https://x.com/jane" }]);
  });

  it("falls back to slug for empty title (FN is required by spec)", () => {
    const vc = buildVCard({ ...base, title: "" });
    expect(vc).toContain("FN:jane");
  });

  it("folds lines longer than 75 chars with space continuation", () => {
    const vc = buildVCard({
      ...base,
      bio: "x".repeat(200),
    });
    // The NOTE line: "NOTE:" (5) + 200 chars → folded into continuations
    expect(vc).toMatch(/NOTE:x{70}\r\n x+/);
    // Folding must preserve value when unfolded
    const unfolded = vc.replace(/\r\n /g, "");
    expect(unfolded).toContain(`NOTE:${"x".repeat(200)}`);
  });

  it("folds extremely long URLs from long slugs", () => {
    const vc = buildVCard({
      ...base,
      slug: "a".repeat(100),
      origin: "https://subdomain-two.example-plus.example",
    });
    const unfolded = vc.replace(/\r\n /g, "");
    expect(unfolded).toContain(`URL:https://subdomain-two.example-plus.example/${"a".repeat(100)}`);
  });
});

describe("vcardFilename", () => {
  it("sanitizes unsafe characters", () => {
    expect(vcardFilename("jane")).toBe("jane.vcf");
    expect(vcardFilename("ja../ne")).toBe("jane.vcf");
    expect(vcardFilename("")).toBe("contact.vcf");
    expect(vcardFilename("a".repeat(100))).toBe(`${"a".repeat(60)}.vcf`);
  });
});

describe("buildVCard multi-entry (v2)", () => {
  const base = {
    title: "Jane Doe",
    slug: "jane",
    origin: "https://links.example.com",
  };

  it("labeled phones use item groups with X-ABLabel; unlabeled stay plain", () => {
    const vc = buildVCard({
      ...base,
      phones: [
        { label: "Home", value: "+4940123", type: "home" },
        { value: "+4917012", type: "cell" },
      ],
    });
    expect(vc).toContain("item1.TEL;TYPE=HOME:+4940123");
    expect(vc).toContain("item1.X-ABLabel:Home");
    expect(vc).toContain("TEL;TYPE=CELL:+4917012");
  });

  it("structured addresses emit all 7 ADR components", () => {
    const vc = buildVCard({
      ...base,
      addresses: [{ label: "Büro", street: "Hauptstr. 1", city: "Lübeck", zip: "23552", country: "DE", note: "Eingang B" }],
    });
    expect(vc).toContain("item1.ADR;TYPE=WORK:;;Hauptstr. 1;Lübeck;;23552;DE");
    expect(vc).toContain("item1.NOTE:Eingang B");
    expect(vc).toContain("item1.X-ABLabel:Büro");
    // legacy free-text address stays in the ext slot
    const legacy = buildVCard({ ...base, address: "Casablanca, MA" });
    expect(legacy).toContain("ADR;TYPE=WORK:;;Casablanca\\, MA");
  });

  it("arrays win over legacy scalars; scalars fill in when arrays are empty", () => {
    const arraysWin = buildVCard({
      ...base,
      phones: [{ value: "+111" }],
      phone: "+222",
      emails: [{ value: "a@x.dev" }],
      email: "b@x.dev",
    });
    expect(arraysWin).toContain("+111");
    expect(arraysWin).not.toContain("+222");
    expect(arraysWin).toContain("a@x.dev");
    expect(arraysWin).not.toContain("b@x.dev");

    const scalarFill = buildVCard({ ...base, phone: "+222", email: "b@x.dev" });
    expect(scalarFill).toContain("TEL;TYPE=CELL:+222");
    expect(scalarFill).toContain("EMAIL;TYPE=INTERNET:b@x.dev");
  });

  it("fields filter drops unselected blocks but keeps identity", () => {
    const vc = buildVCard({
      ...base,
      organization: "Acme",
      bio: "long bio",
      phones: [{ value: "+111" }, { value: "+222" }],
      emails: [{ value: "a@x.dev" }],
      socials: [{ platform: "x", url: "https://x.com/jane" }],
      fields: new Set(["phone.2"]),
    });
    expect(vc).toContain("+222");
    expect(vc).toContain("FN:Jane Doe");
    expect(vc).toContain("ORG:Acme");
    expect(vc).not.toContain("+111");
    expect(vc).not.toContain("a@x.dev");
    expect(vc).not.toContain("NOTE:long bio");
    expect(vc).not.toContain("X-SOCIALPROFILE");
  });

  it("empty selection yields an identity-only card", () => {
    const vc = buildVCard({
      ...base,
      phones: [{ value: "+111" }],
      bio: "bio",
      fields: new Set<string>(),
    });
    expect(vc).toContain("FN:Jane Doe");
    expect(vc).toContain("END:VCARD");
    expect(vc).not.toContain("+111");
    expect(vc).not.toContain("NOTE:bio");
  });

  it("birthday and explicit note are selectable scalar blocks", () => {
    const full = buildVCard({ ...base, birthday: "1990-04-01", note: "blurb" });
    expect(full).toContain("BDAY:1990-04-01");
    expect(full).toContain("NOTE:blurb");
    const picked = buildVCard({
      ...base,
      birthday: "1990-04-01",
      note: "blurb",
      fields: new Set(["birthday"]),
    });
    expect(picked).toContain("BDAY:1990-04-01");
    expect(picked).not.toContain("NOTE:blurb");
  });

  it("extra urls emit labeled/unlabeled and never filter the page URL", () => {
    const vc = buildVCard({
      ...base,
      urls: [{ label: "Shop", value: "https://shop.example.com" }, { value: "https://plain.example.com" }],
      fields: new Set(["url.1"]),
    });
    expect(vc).toContain("URL:https://links.example.com/jane"); // identity
    expect(vc).toContain("item1.URL:https://shop.example.com");
    expect(vc).toContain("item1.X-ABLabel:Shop");
    expect(vc).not.toContain("plain.example.com");
  });
});

describe("vCard version output", () => {
  const base = {
    title: "Jürgen Müller",
    slug: "juergen",
    origin: "https://links.example.com",
  };

  it("3.0 keeps the legacy TYPE tokens and declares 3.0", () => {
    const vc = buildVCard({
      ...base,
      phones: [{ value: "+49 1", type: "cell" }],
      emails: [{ value: "a@x.dev" }],
    });
    expect(vc.startsWith("BEGIN:VCARD\r\nVERSION:3.0\r\n")).toBe(true);
    expect(vc).toContain("TEL;TYPE=CELL:+49 1");
    expect(vc).toContain("EMAIL;TYPE=INTERNET:a@x.dev");
  });

  it("4.0 uses 4.0 syntax, no 3.0-only parameters, and VERSION right after BEGIN", () => {
    const vc = buildVCard(
      {
        ...base,
        phones: [{ value: "+49 1", type: "cell" }],
        emails: [{ value: "a@x.dev" }],
      },
      4,
    );
    expect(vc.startsWith("BEGIN:VCARD\r\nVERSION:4.0\r\n")).toBe(true);
    expect(vc).toContain("TEL;TYPE=cell:+49 1");
    expect(vc).toContain("EMAIL:a@x.dev");
    expect(vc).not.toContain("TYPE=INTERNET");
    expect(vc).not.toContain("ENCODING=");
    expect(vc).not.toContain("CHARSET=");
  });

  it("embeds a data-URI photo per version", () => {
    const dataUri = `data:image/png;base64,${"A".repeat(120)}`;
    const v3 = buildVCard({ ...base, photoUrl: dataUri });
    const v4 = buildVCard({ ...base, photoUrl: dataUri }, 4);
    expect(v3).toContain("PHOTO;ENCODING=b;TYPE=PNG:");
    expect(v3).not.toContain("data:image/png");
    expect(v4).toContain("PHOTO;VALUE=uri;MEDIATYPE=image/png:data:image/png;base64,");
  });

  it("folds every physical line to <= 75 UTF-8 octets without splitting characters", () => {
    const vc = buildVCard({
      ...base,
      title: "ü".repeat(80),
      bio: "ö".repeat(80),
      photoUrl: `data:image/jpeg;base64,${"B".repeat(200)}`,
    });
    const encoder = new TextEncoder();
    for (const line of vc.split("\r\n")) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(vc.replace(/\r\n[ \t]/g, "")).toContain(`FN:${"ü".repeat(80)}`);
  });

  it("filename carries the version only when asked", () => {
    expect(vcardFilename("jane")).toBe("jane.vcf");
    expect(vcardFilename("jane", 3)).toBe("jane-3.0.vcf");
    expect(vcardFilename("jane", 4)).toBe("jane-4.0.vcf");
  });
});
