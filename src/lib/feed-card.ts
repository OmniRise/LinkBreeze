/**
 * Feed card — pure config codec + RSS/Atom XML parsing (roadmap #16,
 * "RSS and social feed cards": optional server-rendered cards for the
 * latest post, video, release or product. No client-side JavaScript).
 *
 * This module is PURE: no `server-only`, no db imports — the admin link
 * dialog imports the config codec for edit-state initialization and the
 * unit tests drive the parser directly. The server-only fetch+cache half
 * lives in `./feed-fetcher`.
 *
 * Parse posture (untrusted external XML):
 * - cheerio in xmlMode (already a dependency; htmlparser2 does not fetch
 *   external entities, so there is no XXE surface).
 * - Everything is extracted as TEXT — feed HTML markup never reaches the
 *   DOM. Item links pass an http(s) scheme guard at parse time; the
 *   renderer re-checks before making anything clickable.
 * - A feed that parses but has no items still yields a valid FeedData (the
 *   renderer hides the card); null means "not a feed at all".
 */

import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";

export interface FeedCardConfig {
  itemCount: number;
  refreshMinutes: number;
}

export const FEED_ITEM_COUNT_MIN = 1;
export const FEED_ITEM_COUNT_MAX = 10;
export const FEED_REFRESH_MINUTES_MIN = 5;
export const FEED_REFRESH_MINUTES_MAX = 1440;
export const FEED_ITEM_COUNT_DEFAULT = 3;
export const FEED_REFRESH_MINUTES_DEFAULT = 60;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** Coerce + clamp any partial config into a valid one (never throws). */
export function sanitizeFeedCardConfig(
  input: Partial<FeedCardConfig> | null | undefined,
): FeedCardConfig {
  return {
    itemCount: clampInt(
      input?.itemCount,
      FEED_ITEM_COUNT_MIN,
      FEED_ITEM_COUNT_MAX,
      FEED_ITEM_COUNT_DEFAULT,
    ),
    refreshMinutes: clampInt(
      input?.refreshMinutes,
      FEED_REFRESH_MINUTES_MIN,
      FEED_REFRESH_MINUTES_MAX,
      FEED_REFRESH_MINUTES_DEFAULT,
    ),
  };
}

/**
 * Canonical storage encoding for the link's `feedConfig` (the same
 * canonical-JSON-in-a-TEXT-column pattern as calendarConfig/vcardConfig —
 * the action layer encodes, renderers parse defensively).
 */
export function encodeFeedLinkConfig(
  input: Partial<FeedCardConfig> | null | undefined,
): string {
  const c = sanitizeFeedCardConfig(input);
  return JSON.stringify({ itemCount: c.itemCount, refreshMinutes: c.refreshMinutes });
}

/** Defensive parse: null for missing/corrupt configs — callers apply defaults. */
export function parseFeedLinkConfig(raw: string | null | undefined): FeedCardConfig | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    return sanitizeFeedCardConfig({
      itemCount: record.itemCount as number | undefined,
      refreshMinutes: record.refreshMinutes as number | undefined,
    });
  } catch {
    return null;
  }
}

// ─── Feed XML parsing ────────────────────────────────────────────────────────

export interface FeedItem {
  title: string;
  /** http(s)-guarded absolute link, or null when the entry has none. */
  url: string | null;
  /** ISO date when a parseable pubDate/published/updated/dc:date exists. */
  publishedAt: string | null;
  /** Plain text (tags stripped, entities decoded), capped — or null. */
  summary: string | null;
}

export interface FeedData {
  /** Channel/feed title, when present. */
  title: string | null;
  /** https-guarded channel site link, when present. */
  siteUrl: string | null;
  items: FeedItem[];
}

const SUMMARY_MAX_CHARS = 200;
const MAX_PARSE_ITEMS = 20;

function textFromXml(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/**
 * Feed summaries carry HTML (RSS <description> especially). Everything is
 * reduced to plain text here — tags stripped, entities decoded by the HTML
 * parser — so the renderer can never emit feed markup into the page.
 */
function stripHtml(raw: string): string {
  if (!raw) return "";
  try {
    const $ = cheerio.load(`<body>${raw}</body>`);
    return textFromXml($("body").text() ?? "");
  } catch {
    // Parser refused the fragment — tag-strip fallback, entities untouched.
    return textFromXml(raw.replace(/<[^>]*>/g, " "));
  }
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

/** http(s)-only absolute-URL guard for anything parsed out of the feed. */
function safeLink(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function isoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ms = Date.parse(raw.trim());
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/**
 * Read the text of the first direct child whose tag matches one of `names`.
 * Namespaces keep their colon in xmlMode tag names ("content:encoded"), so
 * matching falls back to the local name after the colon (content vs dc:date
 * style prefixes vary between feeds).
 */
function childText(
  $el: cheerio.Cheerio<AnyNode>,
  names: readonly string[],
): string | null {
  let found: string | null = null;
  $el.children().each((_, node) => {
    if (found !== null) return;
    const tag = (node as { tagName?: unknown }).tagName;
    if (typeof tag !== "string") return;
    const local = tag.includes(":") ? (tag.split(":").pop() as string) : tag;
    for (const name of names) {
      const nameLocal = name.includes(":") ? (name.split(":").pop() as string) : name;
      if (tag === name || local === nameLocal) {
        found = textFromXml($el.children(tag).first().text() ?? "");
        return;
      }
    }
  });
  return found !== null && found !== "" ? found : null;
}

/** Atom <link> selection: rel="alternate" first, then the first link. */
function atomLinkHref(
  $parent: cheerio.Cheerio<AnyNode>,
): string | null | undefined {
  const links = $parent.children("link");
  let firstHref: string | null | undefined;
  let result: string | null | undefined;
  links.each((_, node) => {
    const attribs = (node as { attribs?: Record<string, string> }).attribs;
    const rel = attribs?.rel;
    const href = attribs?.href;
    if (firstHref === undefined) firstHref = href ?? null;
    if (result === undefined && (rel === "alternate" || !rel) && href) {
      result = href;
    }
  });
  return result ?? firstHref ?? null;
}

/**
 * Parse an RSS 2.0 / Atom / RSS 1.0 (RDF) document into FeedData.
 * Returns null when the document is neither (no channel/feed title AND no
 * items) — the fetcher treats that like a failed fetch (negative cache).
 */
export function parseFeedXml(xml: string): FeedData | null {
  if (!xml || !xml.includes("<")) return null;
  let $: cheerio.CheerioAPI;
  try {
    $ = cheerio.load(xml, { xmlMode: true });
  } catch {
    return null;
  }

  const channelTitle =
    childText($("channel").first(), ["title"]) ??
    childText($("feed").first(), ["title"]);
  const $rssItems = $("item");
  const $atomItems = $("entry");
  const isAtom = $rssItems.length === 0;
  const $items = isAtom ? $atomItems : $rssItems;

  const siteUrl =
    safeLink(childText($("channel").first(), ["link"])) ??
    safeLink(atomLinkHref($("feed").first())) ??
    null;

  const items: FeedItem[] = [];
  $items.slice(0, MAX_PARSE_ITEMS).each((_, node) => {
    const $el = $(node);
    const title =
      childText($el, ["title"]) ?? "(Untitled)";
    const url = isAtom
      ? safeLink(atomLinkHref($el))
      : (safeLink(childText($el, ["link"])) ??
        safeLink(childText($el, ["guid"])));
    const publishedAt = isoDate(
      childText($el, ["pubDate", "published", "updated", "dc:date"]),
    );
    const summaryRaw = childText($el, ["description", "summary", "content:encoded", "content"]);
    const summary = summaryRaw ? truncate(stripHtml(summaryRaw), SUMMARY_MAX_CHARS) : null;
    items.push({ title, url, publishedAt, summary });
  });

  if ((channelTitle ?? null) === null && items.length === 0) return null;
  return { title: channelTitle ?? null, siteUrl, items };
}
