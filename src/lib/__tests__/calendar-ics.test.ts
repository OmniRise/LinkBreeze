/**
 * Calendar links (v1.7): ICS generation fixtures, RFC 5545 structure
 * (CRLF endings, 75-octet folding, TEXT escaping), timezone resolution,
 * deep links, and config encode/parse round-trips.
 */
import { describe, it, expect } from "vitest";
import {
  buildIcs,
  escapeIcsText,
  foldIcsLine,
  parseCalendarLinkConfig,
  encodeCalendarLinkConfig,
  calendarLinkConfigSchema,
  isValidTimeZone,
  zonedWallTimeToUtc,
  icsUtcStamp,
  buildGoogleCalendarUrl,
  buildOutlookUrl,
} from "../calendar-ics";

/** Fixed DTSTAMP instant so fixtures are deterministic. */
const NOW = new Date("2026-12-12T09:30:00.000Z");

const baseInput = {
  uid: "calendar-42@example-page",
  title: "Launch call",
  start: "2026-03-01T14:00",
  timezone: "Europe/Paris",
  now: NOW,
};

describe("buildIcs fixtures", () => {
  it("emits the full RFC 5545 structure with TZID + UTC DTSTAMP", () => {
    const ics = buildIcs({
      ...baseInput,
      end: "2026-03-01T15:00",
      description: "Quarterly launch briefing",
      location: "Casablanca office",
    });
    expect(ics).not.toBeNull();
    const lines = ics!.split("\r\n");
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines).toContain("VERSION:2.0");
    expect(lines).toContain("PRODID:-//LinkBreeze//Calendar Links//EN");
    expect(lines).toContain("METHOD:PUBLISH");
    expect(lines).toContain("BEGIN:VEVENT");
    expect(lines).toContain("UID:calendar-42@example-page");
    expect(lines).toContain("DTSTAMP:20261212T093000Z");
    expect(lines).toContain("SUMMARY:Launch call");
    expect(lines).toContain("DTSTART;TZID=Europe/Paris:20260301T140000");
    expect(lines).toContain("DTEND;TZID=Europe/Paris:20260301T150000");
    expect(lines).toContain("DESCRIPTION:Quarterly launch briefing");
    expect(lines).toContain("LOCATION:Casablanca office");
    expect(lines).toContain("END:VEVENT");
    expect(lines).toContain("END:VCALENDAR");
  });

  it("only emits CRLF line endings (no bare LF, no trailing blank lines)", () => {
    const ics = buildIcs(baseInput)!;
    expect(ics).not.toMatch(/[^\r]\n/);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("omits DTEND when the end is not set (RFC 5545 §3.6.1 allows it)", () => {
    const ics = buildIcs(baseInput)!;
    expect(ics).toContain("DTSTART;TZID=Europe/Paris:20260301T140000");
    expect(ics).not.toContain("DTEND");
  });

  it("escapes commas, semicolons, backslashes and newlines in text fields", () => {
    const ics = buildIcs({
      ...baseInput,
      title: "Q1 review, part 2; \"notes\" \\ draft",
      description: "Line one\r\nLine two\nLine three, with; separators",
      location: "12, Rue Z; Casa",
    })!;
    expect(ics).toContain('SUMMARY:Q1 review\\, part 2\\; "notes" \\\\ draft');
    expect(ics).toContain("DESCRIPTION:Line one\\nLine two\\nLine three\\, with\\; separators");
    expect(ics).toContain("LOCATION:12\\, Rue Z\\; Casa");
  });

  it("rejects an invalid timezone or wall time with null (never a broken ICS)", () => {
    expect(buildIcs({ ...baseInput, timezone: "Mars/Olympus" })).toBeNull();
    expect(buildIcs({ ...baseInput, start: "2026-03-01 14:00" })).toBeNull();
    expect(buildIcs({ ...baseInput, end: "not-a-time" })).toBeNull();
  });

  it("multiple timezones resolve to their own TZID + wall times", () => {
    for (const [tz, wall] of [
      ["America/New_York", "2026-07-15T09:30"],
      ["Asia/Tokyo", "2026-07-15T20:00"],
      ["UTC", "2026-07-15T12:00"],
    ] as const) {
      const ics = buildIcs({ ...baseInput, timezone: tz, start: wall })!;
      expect(ics).toContain(`DTSTART;TZID=${tz}:${wall.replace(/[-:]/g, "")}00`);
    }
  });

  it("deep-winter vs summer wall times keep the zone's own offsets via TZID", () => {
    // Same wall time in Paris winter (UTC+1) and summer (UTC+3 due to DST +
    // the fixture's start hour) resolves to different UTC instants — the
    // zone math must not flatten to a fixed offset.
    const winter = zonedWallTimeToUtc("2026-01-15T12:00", "Europe/Paris")!;
    const summer = zonedWallTimeToUtc("2026-07-15T12:00", "Europe/Paris")!;
    expect(winter.toISOString()).toBe("2026-01-15T11:00:00.000Z");
    expect(summer.toISOString()).toBe("2026-07-15T10:00:00.000Z");
  });
});

describe("RFC 5545 folding (75 octets)", () => {
  it("escapes per RFC 5545 §3.3.11 (backslash first, then ; , and newlines)", () => {
    expect(escapeIcsText("a\\b;c,d\r\ne\nf")).toBe("a\\\\b\\;c\\,d\\ne\\nf");
    expect(escapeIcsText("plain")).toBe("plain");
  });

  it("keeps short lines unfolded", () => {
    expect(foldIcsLine("SUMMARY:short")).toBe("SUMMARY:short");
  });

  it("folds a long line at ≤75 octets with space continuations", () => {
    const long = `DESCRIPTION:${"x".repeat(200)}`;
    const folded = foldIcsLine(long);
    const lines = folded.split("\r\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    // Continuation lines start with exactly one space.
    for (const line of lines.slice(1)) {
      expect(line.startsWith(" ")).toBe(true);
    }
    // Unfolding reconstructs the original content exactly.
    expect(folded.replace(/\r\n /g, "")).toBe(long);
  });

  it("folds on OCTETS, not characters (multibyte content stays intact)", () => {
    // 50 × "é" = 100 octets, 50 characters — a character-count fold would
    // never fold; an octet fold must, without splitting a character.
    const long = `SUMMARY:${"é".repeat(50)}`;
    const folded = foldIcsLine(long);
    const lines = folded.split("\r\n");
    expect(lines.length).toBe(2);
    for (const line of lines) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    // Every emitted é is complete (no lone 0xC3 tail byte).
    expect(folded.replace(/\r\n /g, "").match(/é/g)?.length).toBe(50);
  });

  it("a full ICS never has an unfolded line over 75 octets", () => {
    const ics = buildIcs({
      ...baseInput,
      description: "Long ".repeat(60),
    })!;
    for (const line of ics.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
  });
});

describe("config encode/parse", () => {
  const valid = {
    start: "2026-03-01T14:00",
    end: "2026-03-01T15:30",
    timezone: "Africa/Casablanca",
    location: "Studio 5",
    display: "card" as const,
    click: "download" as const,
  };

  it("encodes canonical JSON and parses it back identically", () => {
    const raw = encodeCalendarLinkConfig(valid);
    expect(raw).not.toBeNull();
    const parsed = parseCalendarLinkConfig(raw);
    expect(parsed).toEqual({
      v: 1,
      start: "2026-03-01T14:00",
      end: "2026-03-01T15:30",
      timezone: "Africa/Casablanca",
      location: "Studio 5",
      display: "card",
      click: "download",
    });
  });

  it("defaults display=card and click=page", () => {
    const parsed = parseCalendarLinkConfig(encodeCalendarLinkConfig({ ...valid, display: undefined, click: undefined }));
    expect(parsed?.display).toBe("card");
    expect(parsed?.click).toBe("page");
  });

  it("blank end/location normalize to null", () => {
    const parsed = parseCalendarLinkConfig(encodeCalendarLinkConfig({ ...valid, end: "  ", location: "" }));
    expect(parsed?.end).toBeNull();
    expect(parsed?.location).toBeNull();
  });

  it("malformed JSON degrades to null (never crashes on serve)", () => {
    expect(parseCalendarLinkConfig("not json{")).toBeNull();
    expect(parseCalendarLinkConfig(null)).toBeNull();
    expect(parseCalendarLinkConfig(JSON.stringify({ v: 2 }))).toBeNull();
    expect(parseCalendarLinkConfig(JSON.stringify({ ...valid, v: 1, timezone: "Nope/Nope" }))).toBeNull();
  });

  it("encode refuses values the schema would reject (returns null)", () => {
    expect(encodeCalendarLinkConfig({ ...valid, start: "tomorrow" })).toBeNull();
    expect(encodeCalendarLinkConfig({ ...valid, timezone: "Nowhere/Nowhere" })).toBeNull();
  });

  it("wall-time shape is strict (date-only or seconds are rejected)", () => {
    expect(calendarLinkConfigSchema.safeParse({ ...valid, v: 1, end: null, start: "2026-03-01" }).success).toBe(false);
    expect(calendarLinkConfigSchema.safeParse({ ...valid, v: 1, end: null, start: "2026-03-01T14:00:00" }).success).toBe(false);
  });
});

describe("timezone helpers", () => {
  it("validates IANA zones", () => {
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("America/Sao_Paulo")).toBe(true);
    expect(isValidTimeZone("Bogus/Zone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });

  it("respects half-hour offsets (Asia/Kolkata)", () => {
    expect(zonedWallTimeToUtc("2026-03-01T14:00", "Asia/Kolkata")?.toISOString()).toBe("2026-03-01T08:30:00.000Z");
  });

  it("UTC stamps format per RFC 5545", () => {
    expect(icsUtcStamp(new Date("2026-12-12T09:30:00.000Z"))).toBe("20261212T093000Z");
  });
});

describe("deep links", () => {
  const input = {
    title: "Launch call",
    start: "2026-03-01T14:00",
    end: "2026-03-01T15:00",
    timezone: "Europe/Paris",
    description: "Quarterly briefing",
    location: "Casablanca office",
  };

  it("Google template URL carries UTC dates, ctz and escaped params", () => {
    const url = buildGoogleCalendarUrl(input)!;
    expect(url).toMatch(/^https:\/\/calendar\.google\.com\/calendar\/render\?/);
    expect(url).toContain("dates=20260301T130000Z%2F20260301T140000Z");
    expect(url).toContain("ctz=Europe%2FParis");
    expect(url).toContain("text=Launch+call");
    expect(url).toContain("details=Quarterly+briefing");
    expect(url).toContain("location=Casablanca+office");
  });

  it("Google URL defaults a missing end to one hour", () => {
    const url = buildGoogleCalendarUrl({ ...input, end: null })!;
    expect(url).toContain("dates=20260301T130000Z%2F20260301T140000Z");
  });

  it("Outlook deeplink carries ISO startdt/enddt", () => {
    const url = buildOutlookUrl(input)!;
    expect(url).toMatch(/^https:\/\/outlook\.live\.com\/calendar\/0\/deeplink\/compose\?/);
    expect(url).toContain("startdt=2026-03-01T13%3A00%3A00.000Z");
    expect(url).toContain("enddt=2026-03-01T14%3A00%3A00.000Z");
    expect(url).toContain("subject=Launch+call");
  });

  it("invalid zone → null on both builders", () => {
    expect(buildGoogleCalendarUrl({ ...input, timezone: "Nope/Nope" })).toBeNull();
    expect(buildOutlookUrl({ ...input, timezone: "Nope/Nope" })).toBeNull();
  });
});
