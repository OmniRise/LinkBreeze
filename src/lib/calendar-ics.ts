import { z } from "zod";
import type { LinkRow } from "@/server/queries";

/**
 * Calendar links (v1.7 wave 1, feature 5): server-generated add-to-calendar
 * (ICS) actions for events, launches and appointments.
 *
 * Per-link config stored as JSON in the links table (same pattern as
 * ab_config / vcard_config): versioned, parsed defensively — malformed or
 * tampered JSON degrades to NULL and every consumer falls back (the public
 * card renders the plain themed card; the .ics route 404s), never a crash.
 *
 * The event model is deliberately small: title (the link's own title),
 * start/end WALL times, one FIXED timezone the owner picks in the dialog,
 * description (the link's own description column) and location. The invite
 * always shows the owner's timezone — there is NO visitor-local conversion
 * and NO floating time: DTSTART/DTEND carry TZID=<zone> and the wall time
 * exactly as the owner typed it.
 *
 * Pure module: no db imports, safe for client bundles and fixture tests.
 */

/** datetime-local shape the admin dialog submits: "YYYY-MM-DDTHH:mm". */
const WALL_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** True when `zone` is a real IANA timezone on this runtime. */
export function isValidTimeZone(zone: string): boolean {
  if (!zone || zone.length > 80) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const calendarLinkConfigSchema = z.object({
  v: z.literal(1),
  /** Event start, wall time in `timezone`: "YYYY-MM-DDTHH:mm". */
  start: z.string().regex(WALL_TIME_RE, "Invalid start datetime"),
  /** Optional event end, same wall-time shape. NULL = no DTEND emitted. */
  end: z.string().regex(WALL_TIME_RE, "Invalid end datetime").nullable(),
  /** FIXED IANA timezone — shown on the invite verbatim, never converted. */
  timezone: z
    .string()
    .max(80)
    .refine(isValidTimeZone, "Unknown timezone"),
  location: z.string().max(300).nullable(),
  /** Owner display toggle: themed card (default) vs calendar-icon style. */
  display: z.enum(["card", "icon"]).default("card"),
  /** Owner click toggle: direct .ics download (default) vs calendar page. */
  click: z.enum(["download", "page"]).default("page"),
});

export type CalendarLinkConfig = z.infer<typeof calendarLinkConfigSchema>;

/**
 * Parse a stored calendar_config string. Malformed/tampered JSON → NULL.
 * Mirrors parseVCardLinkConfig / parseAbConfig.
 */
export function parseCalendarLinkConfig(raw: string | null): CalendarLinkConfig | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = calendarLinkConfigSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/** Build the canonical stored JSON from raw (untrusted) field values. */
export function encodeCalendarLinkConfig(fields: {
  start: string;
  end?: string | null;
  timezone: string;
  location?: string | null;
  display?: "card" | "icon";
  click?: "download" | "page";
}): string | null {
  const candidate = {
    v: 1 as const,
    start: fields.start,
    end: fields.end?.trim() || null,
    timezone: fields.timezone,
    location: fields.location?.trim() || null,
    display: fields.display === "icon" ? ("icon" as const) : ("card" as const),
    click: fields.click === "download" ? ("download" as const) : ("page" as const),
  };
  const result = calendarLinkConfigSchema.safeParse(candidate);
  // The dialog validates before submit, so this only fails on a
  // programmatically-bad input — surface NULL (no config) rather than a
  // value the parsers would refuse later.
  return result.success ? JSON.stringify(result.data) : null;
}

// ─── Timezone math (offset at a specific wall-clock datetime) ────────────────

function wallTimeRegexExec(wall: string): { y: number; mo: number; d: number; h: number; mi: number } | null {
  const m = wall.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return null;
  return { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), h: Number(m[4]), mi: Number(m[5]) };
}

/** Offset (minutes EAST of UTC) of `zone` at the given instant. */
function zoneOffsetMinutes(instant: Date, zone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts: Record<string, number> = {};
  for (const p of dtf.formatToParts(instant)) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  // hour "24" (some runtimes emit it for midnight) normalizes to 0.
  const h = parts.hour === 24 ? 0 : parts.hour;
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, h, parts.minute, parts.second);
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

/**
 * Convert a wall-clock datetime in an IANA zone to the UTC instant it names.
 *
 * Two-pass offset resolution: guess the instant from the wall time, read the
 * zone's offset there, correct, then re-read (a single pass can be wrong
 * when the guess lands on the other side of a DST transition).
 */
export function zonedWallTimeToUtc(wall: string, zone: string): Date | null {
  const parts = wallTimeRegexExec(wall);
  if (!parts || !isValidTimeZone(zone)) return null;
  const naive = Date.UTC(parts.y, parts.mo - 1, parts.d, parts.h, parts.mi);
  let instant = new Date(naive - zoneOffsetMinutes(new Date(naive), zone) * 60_000);
  instant = new Date(naive - zoneOffsetMinutes(instant, zone) * 60_000);
  return instant;
}

/** Format a UTC instant as an RFC 5545 UTC value: "YYYYMMDDTHHMMSSZ". */
export function icsUtcStamp(instant: Date): string {
  return `${instant.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`;
}

// ─── ICS serialization (RFC 5545) ────────────────────────────────────────────

/**
 * Escape a TEXT property value per RFC 5545 §3.3.11: backslash first, then
 * semicolon, comma, and newlines (CRLF/CR/LF → literal "\n").
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n/g, "\\n")
    .replace(/\r|\n/g, "\\n");
}

/**
 * Fold one content line to ≤75 OCTETS per line (RFC 5545 §3.1): continuation
 * lines begin with a single space. Splits on the byte length so multibyte
 * UTF-8 characters are never cut in half — whole characters move to the next
 * line together.
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(line);
  if (bytes.length <= 75) return line;
  const lines: string[] = [];
  let start = 0; // byte offset into `line` (ASCII structure maps 1:1)
  let first = true;
  while (start < line.length) {
    // Each emitted line costs 1 extra octet for the leading space on
    // continuations; the first line has none.
    const budget = first ? 75 : 74;
    // Walk characters until adding the next would exceed the byte budget.
    let end = start;
    let used = 0;
    while (end < line.length) {
      const charBytes = encoder.encode(line[end]).length;
      if (used + charBytes > budget) break;
      used += charBytes;
      end += 1;
    }
    // A single character wider than the budget (impossible for UTF-8 ≤ 4
    // bytes vs 74) would loop forever — force progress.
    if (end === start) end = start + 1;
    lines.push(first ? line.slice(start, end) : ` ${line.slice(start, end)}`);
    start = end;
    first = false;
  }
  return lines.join("\r\n");
}

/** Wall time → ICS local form "YYYYMMDDTHHMMSS" (seconds appended). */
function icsLocal(wall: string): string {
  return wall.replace(/[-:]/g, "").replace(/^(\d{8}T\d{4})$/, "$100");
}

export interface BuildIcsInput {
  /** Globally unique id, stable across downloads (e.g. "calendar-42@slug"). */
  uid: string;
  title: string;
  /** Event start, wall time in `timezone`: "YYYY-MM-DDTHH:mm". */
  start: string;
  /** Optional end, same shape. Omitted → no DTEND (valid per §3.6.1). */
  end?: string | null;
  timezone: string;
  description?: string | null;
  location?: string | null;
  /** DTSTAMP instant; defaults to now. Injectable for fixture tests. */
  now?: Date;
}

/**
 * Build a complete RFC 5545 VEVENT calendar.
 *
 * DTSTART/DTEND carry TZID=<zone> with the event's wall time (no floating
 * time, no visitor-local conversion). DST caveat (documented shortcut, per
 * the v1.7 owner decision): we do NOT emit a full VTIMEZONE table for the
 * zone — mainstream consumers (Google, Apple, Outlook) resolve the IANA
 * TZID against their own timezone database, which handles DST correctly for
 * this single-occurrence event; consumers that rely solely on an embedded
 * VTIMEZONE definition would miss DST shifts. Every emitted line is CRLF-
 * terminated and folded at 75 octets.
 */
export function buildIcs(input: BuildIcsInput): string | null {
  const { uid, title, timezone, description, location } = input;
  if (!WALL_TIME_RE.test(input.start) || !isValidTimeZone(timezone)) return null;
  if (input.end && !WALL_TIME_RE.test(input.end)) return null;

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//LinkBreeze//Calendar Links//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${escapeIcsText(uid)}`,
    `DTSTAMP:${icsUtcStamp(input.now ?? new Date())}`,
    `SUMMARY:${escapeIcsText(title)}`,
    `DTSTART;TZID=${timezone}:${icsLocal(input.start)}`,
  ];
  if (input.end) {
    lines.push(`DTEND;TZID=${timezone}:${icsLocal(input.end)}`);
  }
  if (description && description.trim()) {
    lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
  }
  if (location && location.trim()) {
    lines.push(`LOCATION:${escapeIcsText(location)}`);
  }
  lines.push("END:VEVENT", "END:VCALENDAR");

  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}

// ─── Deep links (server-rendered calendar page, zero client JS) ─────────────

/** UTC "YYYYMMDDTHHMMSSZ" pair for Google's dates parameter. */
function googleDates(start: string, end: string | null, zone: string): string | null {
  const startUtc = zonedWallTimeToUtc(start, zone);
  if (!startUtc) return null;
  const endWall = end ?? addMinutes(start, 60);
  const endUtc = zonedWallTimeToUtc(endWall, zone);
  if (!endUtc) return null;
  return `${icsUtcStamp(startUtc)}/${icsUtcStamp(endUtc)}`;
}

/** Default duration when the owner left the end empty: 1 hour. */
function addMinutes(wall: string, minutes: number): string {
  const parts = wallTimeRegexExec(wall);
  if (!parts) return wall;
  const t = new Date(Date.UTC(parts.y, parts.mo - 1, parts.d, parts.h, parts.mi + minutes));
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

export interface DeepLinkInput {
  title: string;
  start: string;
  end?: string | null;
  timezone: string;
  description?: string | null;
  location?: string | null;
}

/** Google Calendar "add event" template URL (UTC dates — unambiguous). */
export function buildGoogleCalendarUrl(input: DeepLinkInput): string | null {
  const dates = googleDates(input.start, input.end ?? null, input.timezone);
  if (!dates) return null;
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: input.title,
    dates,
    ctz: input.timezone,
  });
  if (input.description?.trim()) params.set("details", input.description);
  if (input.location?.trim()) params.set("location", input.location);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** Outlook Web "compose event" deeplink (ISO UTC datetimes). */
export function buildOutlookUrl(input: DeepLinkInput): string | null {
  const startUtc = zonedWallTimeToUtc(input.start, input.timezone);
  if (!startUtc) return null;
  const endWall = input.end ?? addMinutes(input.start, 60);
  const endUtc = zonedWallTimeToUtc(endWall, input.timezone);
  if (!endUtc) return null;
  const params = new URLSearchParams({
    path: "/calendar/action/compose",
    rru: "addevent",
    subject: input.title,
    startdt: startUtc.toISOString(),
    enddt: endUtc.toISOString(),
  });
  if (input.description?.trim()) params.set("body", input.description);
  if (input.location?.trim()) params.set("location", input.location);
  return `https://outlook.live.com/calendar/0/deeplink/compose?${params.toString()}`;
}

/** Attachment filename for a calendar link's .ics download. */
export function icsFilename(link: Pick<LinkRow, "id">): string {
  return `event-${link.id}.ics`;
}

/** Stable UID for a calendar link's event (same across downloads). */
export function icsUid(link: Pick<LinkRow, "id">, pageSlug: string): string {
  return `calendar-${link.id}@${pageSlug}`;
}
