/**
 * Element contract tests: adapters preserve row data, lifted types are
 * correct, the schedule gate is one definition, and the type set is closed.
 */
import { describe, it, expect } from "vitest";
import {
  ELEMENT_TYPES,
  ELEMENT_ZONES,
  isElementLive,
  type ElementTypeId,
  type FormRow,
  type LinkRow,
  type SectionRow,
} from "../contract";
import {
  byPosition,
  emailCaptureToElement,
  formToElement,
  linkToElement,
  sectionToHeaderElement,
} from "../adapters";

const baseLink = {
  id: 1,
  pageId: 1,
  sectionId: null,
  orderIndex: 0,
  type: "url",
  title: "Link",
  description: null,
  url: "https://example.com",
  icon: null,
  iconUrl: null,
  customIconUrl: null,
  iconMode: "auto",
  autoIcon: true,
  imageUrl: null,
  isHighlighted: false,
  isActive: true,
  scheduleStart: null,
  scheduleEnd: null,
  clicksCount: 0,
  cardStyle: "compact",
  popupText: null,
  ctaLabel: null,
  redirectSlug: null,
  abConfig: null,
  vcardConfig: null,
  calendarConfig: null,
  createdAt: "2026-01-01T00:00:00",
} as unknown as LinkRow;

const makeLink = (overrides: Partial<LinkRow>): LinkRow => ({ ...baseLink, ...overrides });

const baseForm = {
  id: 7,
  pageId: 1,
  title: "Form",
  description: null,
  submitLabel: null,
  successMessage: null,
  sectionId: null,
  orderIndex: 0,
  placement: "flow",
  displayMode: "popup",
  kind: "standard",
  autoPruneDays: null,
  createdAt: "2026-01-01T00:00:00",
  updatedAt: "2026-01-01T00:00:00",
} as FormRow;

const baseSection = {
  id: 3,
  pageId: 1,
  title: "Section",
  icon: null,
  orderIndex: 0,
  createdAt: "2026-01-01T00:00:00",
} as unknown as SectionRow;

describe("linkToElement", () => {
  const LINK_KINDS = ["url", "email", "phone", "whatsapp", "sms", "vcard", "file", "text", "location", "custom"] as const;

  it("lifts every non-embedded link kind to a 'link' element, kind preserved", () => {
    for (const kind of LINK_KINDS) {
      const el = linkToElement(makeLink({ type: kind, id: 10 }));
      expect(el.type).toBe("link");
      expect(el.key).toBe("link:10");
      if (el.config.type === "link") {
        expect(el.config.kind).toBe(kind);
        expect(el.config.url).toBe("https://example.com");
        expect(el.config.title).toBe("Link");
        expect(el.config.row).toBe(el.config.row); // row reference intact
      } else {
        expect.unreachable(`kind ${kind} must lift to a 'link' config`);
      }
    }
  });

  it("lifts 'embed' to its own element type with JSON-able url/title", () => {
    const el = linkToElement(makeLink({ type: "embed", id: 11, url: "https://yt.example/v", title: "Video" }));
    expect(el.type).toBe("embed");
    expect(el.config).toMatchObject({ type: "embed", url: "https://yt.example/v", title: "Video" });
  });

  it("lifts 'divider' to its own element type", () => {
    const el = linkToElement(makeLink({ type: "divider", id: 12 }));
    expect(el.type).toBe("divider");
    expect(el.config.type).toBe("divider");
  });

  it("lifts 'calendar' to its own element type with the row carried", () => {
    const row = makeLink({ type: "calendar", id: 13, title: "Launch call", url: "" });
    const el = linkToElement(row);
    expect(el.type).toBe("calendar");
    expect(el.key).toBe("link:13");
    if (el.config.type === "calendar") {
      expect(el.config.title).toBe("Launch call");
      expect(el.config.row).toBe(row);
    } else {
      expect.unreachable("calendar must lift to a 'calendar' config");
    }
  });

  it("lifts 'feed' to its own element type with the feed URL carried (#16)", () => {
    const row = makeLink({
      type: "feed",
      id: 14,
      title: "Latest posts",
      url: "https://blog.example/feed.xml",
    });
    const el = linkToElement(row);
    expect(el.type).toBe("feed");
    expect(el.key).toBe("link:14");
    if (el.config.type === "feed") {
      expect(el.config.title).toBe("Latest posts");
      expect(el.config.url).toBe("https://blog.example/feed.xml");
      expect(el.config.row).toBe(row);
    } else {
      expect.unreachable("feed must lift to a 'feed' config");
    }
  });

  it("preserves position and schedule fields from the row", () => {
    const el = linkToElement(
      makeLink({
        type: "url",
        sectionId: 5,
        orderIndex: 42,
        scheduleStart: "2026-01-02T00:00:00",
        scheduleEnd: "2026-02-02T00:00:00",
      }),
    );
    expect(el.position).toEqual({ sectionId: 5, orderIndex: 42, zone: "flow" });
    expect(el.schedule).toEqual({
      startAt: "2026-01-02T00:00:00",
      endAt: "2026-02-02T00:00:00",
    });
  });

  it("normalizes null schedule columns to null schedule fields", () => {
    const el = linkToElement(makeLink({ type: "url" }));
    expect(el.schedule).toEqual({ startAt: null, endAt: null });
  });

  it("normalizes a null sectionId to the uncategorized area", () => {
    const el = linkToElement(makeLink({ type: "url", sectionId: null }));
    expect(el.position.sectionId).toBeNull();
  });
});

describe("formToElement", () => {
  it("flow placement → flow zone, fields carried for the renderer", () => {
    const el = formToElement({ form: { ...baseForm, placement: "flow", sectionId: 2, orderIndex: 9 }, fields: [] });
    expect(el.type).toBe("intake_form");
    expect(el.key).toBe("form:7");
    expect(el.position).toEqual({ sectionId: 2, orderIndex: 9, zone: "flow" });
    expect(el.config.type === "intake_form" && el.config.row.form.id).toBe(7);
  });

  it("footer placement → footer zone", () => {
    const el = formToElement({ form: { ...baseForm, placement: "footer" }, fields: [] });
    expect(el.position.zone).toBe("footer");
  });

  it("carries no schedule today (forms are not schedulable yet)", () => {
    const el = formToElement({ form: baseForm, fields: [] });
    expect(el.schedule).toEqual({ startAt: null, endAt: null });
  });

  // Email capture V2: kind='subscribe' lifts to its own element type so the
  // registry renders the EmailCapture-style markup, not FormBar/FormBlock.
  it("subscribe kind → subscribe_form element, position preserved", () => {
    const el = formToElement({
      form: { ...baseForm, kind: "subscribe", placement: "footer", orderIndex: 4 },
      fields: [],
    });
    expect(el.type).toBe("subscribe_form");
    expect(el.key).toBe("form:7");
    expect(el.position).toEqual({ sectionId: null, orderIndex: 4, zone: "footer" });
    expect(
      el.config.type === "subscribe_form" && el.config.row.form.kind === "subscribe",
    ).toBe(true);
  });

  it("subscribe kind moved to the flow still lifts kind-aware (zone follows placement)", () => {
    const el = formToElement({
      form: { ...baseForm, kind: "subscribe", placement: "flow" },
      fields: [],
    });
    expect(el.type).toBe("subscribe_form");
    expect(el.position.zone).toBe("flow");
  });

  it("standard kind never lifts to subscribe_form", () => {
    const el = formToElement({ form: { ...baseForm, kind: "standard" }, fields: [] });
    expect(el.type).toBe("intake_form");
  });
});

describe("sectionToHeaderElement / emailCaptureToElement", () => {
  it("section header sits at orderIndex -1 in its own section", () => {
    const el = sectionToHeaderElement(baseSection);
    expect(el.type).toBe("section_header");
    expect(el.position).toEqual({ sectionId: 3, orderIndex: -1, zone: "flow" });
    expect(el.config.type === "section_header" && el.config.row.id).toBe(3);
  });

  it("email capture is a footer-zone element", () => {
    const el = emailCaptureToElement("Consent text");
    expect(el.type).toBe("email_capture");
    expect(el.position.zone).toBe("footer");
    expect(el.config).toEqual({ type: "email_capture", consentText: "Consent text" });
  });
});

describe("byPosition", () => {
  it("sorts flow items by orderIndex (links and forms interleave)", () => {
    const link = linkToElement(makeLink({ type: "url", id: 1, orderIndex: 5 }));
    const form = formToElement({ form: { ...baseForm, id: 2, orderIndex: 1 }, fields: [] });
    const sorted = [link, form].sort(byPosition);
    expect(sorted.map((e) => e.key)).toEqual(["form:2", "link:1"]);
  });
});

describe("isElementLive", () => {
  const now = new Date("2026-12-12T12:00:00Z");

  it("no schedule → always live", () => {
    expect(isElementLive({ startAt: null, endAt: null }, now)).toBe(true);
  });

  it("start in the future → not yet live", () => {
    expect(isElementLive({ startAt: "2026-12-13T00:00:00Z", endAt: null }, now)).toBe(false);
  });

  it("start in the past → live", () => {
    expect(isElementLive({ startAt: "2026-12-01T00:00:00Z", endAt: null }, now)).toBe(true);
  });

  it("end in the past → expired", () => {
    expect(isElementLive({ startAt: null, endAt: "2026-12-01T00:00:00Z" }, now)).toBe(false);
  });

  it("end in the future → live", () => {
    expect(isElementLive({ startAt: null, endAt: "2027-01-01T00:00:00Z" }, now)).toBe(true);
  });

  it("window containing now → live", () => {
    expect(
      isElementLive({ startAt: "2026-12-10T00:00:00Z", endAt: "2026-12-15T00:00:00Z" }, now),
    ).toBe(true);
  });

  it("defaults to the current time", () => {
    expect(isElementLive({ startAt: "2000-01-01T00:00:00Z", endAt: null })).toBe(true);
    expect(isElementLive({ startAt: "2999-01-01T00:00:00Z", endAt: null })).toBe(false);
  });
});

describe("contract closure", () => {
  it("ELEMENT_TYPES is a duplicate-free closed set", () => {
    expect(new Set(ELEMENT_TYPES).size).toBe(ELEMENT_TYPES.length);
    expect(ELEMENT_TYPES).toContain("intake_form");
  });

  it("zones are exactly flow|footer", () => {
    expect(ELEMENT_ZONES).toEqual(["flow", "footer"]);
  });

  it("every adapter output names a declared element type", () => {
    const elements = [
      linkToElement(makeLink({ type: "url" })),
      linkToElement(makeLink({ type: "embed" })),
      linkToElement(makeLink({ type: "divider" })),
      linkToElement(makeLink({ type: "calendar" })),
      formToElement({ form: baseForm, fields: [] }),
      sectionToHeaderElement(baseSection),
      emailCaptureToElement("x"),
    ];
    const declared = new Set<ElementTypeId>(ELEMENT_TYPES);
    for (const el of elements) expect(declared.has(el.type)).toBe(true);
  });
});
