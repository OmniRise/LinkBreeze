import { describe, it, expect } from "vitest";
import { buildVcardDialogHtml, vcardOpenHandler } from "@/components/public/build-vcard-modal";
import type { LinkRow, PageRow } from "@/server/queries";

const page = {
  id: 1,
  title: "Rene",
  slug: "rene",
  bio: "Maker",
  avatarUrl: "/api/uploads/avatar.jpg",
  socialLinks: JSON.stringify([{ platform: "instagram", url: "https://instagram.com/rene" }]),
  vcardOrganization: "Acme",
  vcardJobTitle: "Inhaber",
  vcardEmail: "hi@acme.dev",
  vcardPhone: "+4940123",
  vcardAddress: null,
  vcardExtra: null,
} as unknown as PageRow;

const baseLink = {
  id: 7,
  type: "vcard",
  title: "Kontakt",
  url: "",
  vcardConfig: null,
} as unknown as LinkRow;

const ORIGIN = "https://links.example.com";

describe("buildVcardDialogHtml — page card", () => {
  it("renders identity, interactive rows and real hrefs", () => {
    const html = buildVcardDialogHtml({ link: baseLink, page, origin: ORIGIN });
    expect(html).toContain('id="lb-vcard-7"');
    expect(html).toContain("lb-vcard-name\">Rene<");
    expect(html).toContain("Acme · Inhaber");
    expect(html).toContain('href="tel:+4940123"');
    expect(html).toContain('href="mailto:hi%40acme.dev"');
    expect(html).toContain('href="/api/vcard/rene"');
    expect(html).toContain('data-token="phone.1"');
    expect(html).toContain('data-token="email.1"');
    expect(html).toContain('src="https://links.example.com/api/uploads/avatar.jpg"');
    expect(html).toContain("instagram.com/rene");
    expect(html).toContain("window.lbVcardSync");
    // selection hidden by default + toggle present
    expect(html).toContain('class="lb-vcard-pick" hidden');
    expect(html).toContain("lbVcardSaveClick(this)");
    expect(html).toContain("adjust the list and press Save.");
    expect(html).not.toContain("lbVcardPick");
  });
});

describe("buildVcardDialogHtml — custom card (v4 layout)", () => {
  const customLink = (layout: Array<Record<string, unknown>>) =>
    ({
      ...baseLink,
      vcardConfig: JSON.stringify({
        v: 4,
        organization: "Praxis",
        jobTitle: null,
        birthday: "1990-04-01",
        note: null,
        layout,
      }),
    }) as unknown as LinkRow;

  it("renders labeled rows, sections, divider, text; base carries ?link=", () => {
    const link = customLink([
      { kind: "phone", label: "Praxis", value: "+4940 1", type: "work", icon: "briefcase" },
      { kind: "phone", label: "WhatsApp", value: "+49170 1", type: "cell" },
      {
        kind: "section",
        title: "Standorte",
        items: [
          { kind: "address", label: "Büro", street: "Hauptstr. 1", city: "Lübeck", zip: "23552", country: "DE", note: "Eingang B" },
        ],
      },
      { kind: "divider", label: "Sonstiges" },
      { kind: "text", title: "Hallo!", body: "Ich bin der **CEO**." },
    ]);
    const html = buildVcardDialogHtml({ link, page, origin: ORIGIN });
    expect(html).toContain("lb-vcard-name\">Kontakt<");
    expect(html).toContain('href="/api/vcard/rene?link=7"');
    expect(html).toContain("tel:+49401");
    expect(html).toContain("tel:+491701");
    expect(html).toContain("Praxis</span>");
    expect(html).toContain("WhatsApp</span>");
    expect(html).toContain("google.com/maps/search/?api=1&amp;query=");
    // section box + title
    expect(html).toContain('class="lb-vcard-section"');
    expect(html).toContain("lb-vcard-section-title\">Standorte<");
    // divider + text (markdown-lite bold)
    expect(html).toContain('data-label="Sonstiges"');
    expect(html).toContain("Hallo!");
    expect(html).toContain("<strong>CEO</strong>");
    // tokens per kind in layout order, sections counted too
    expect(html).toContain('data-token="phone.1"');
    expect(html).toContain('data-token="phone.2"');
    expect(html).toContain('data-token="address.1"');
    expect(html).toContain('data-token="birthday"');
  });

  it("escapes hostile values — no attribute/HTML injection", () => {
    const link = {
      ...baseLink,
      vcardConfig: JSON.stringify({
        v: 4,
        organization: null, jobTitle: null, birthday: null, note: null,
        layout: [
          { kind: "phone", label: '"><script>alert(1)</script>', value: '+49"><img src=x onerror=alert(1)>', type: "cell" },
        ],
      }),
    } as unknown as LinkRow;
    const html = buildVcardDialogHtml({ link, page, origin: ORIGIN });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain('href="tel:+49(1)"');
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("static QR renders the hint when the payload exceeds the cap", () => {
    const stuffed = {
      ...page,
      vcardExtra: JSON.stringify({
        v: 2,
        layout: Array.from({ length: 10 }, (_, i) => ({
          kind: "address",
          label: `Standort ${i} ziemlich langer Name`,
          street: `Very Long Street Name For QR Density Testing Number ${i} Extension B`,
          city: "Some Fairly Long City Name Here",
          zip: "12345",
          country: "Deutschland",
          note: null,
        })),
      }),
    } as unknown as PageRow;
    const html = buildVcardDialogHtml({ link: baseLink, page: stuffed, origin: ORIGIN });
    expect(html).toContain("Static QR too dense");
    expect(html).toContain('data=vcard"');
  });
});

describe("vcardOpenHandler", () => {
  it("shows the dialog and beacons the open event", () => {
    const h = vcardOpenHandler(baseLink);
    expect(h).toContain("lb-vcard-7");
    expect(h).toContain("showModal()");
    expect(h).toContain("sendBeacon");
    expect(h).not.toContain('"');
  });
});
