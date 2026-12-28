import { describe, it, expect } from "vitest";

import {
  encodeFeedLinkConfig,
  parseFeedLinkConfig,
  parseFeedXml,
  sanitizeFeedCardConfig,
} from "@/lib/feed-card";
import { linkSchema } from "@/lib/validation/link";

// ─── Config codec ────────────────────────────────────────────────────────────

describe("feed config codec", () => {
  it("round-trips a valid config", () => {
    const encoded = encodeFeedLinkConfig({ itemCount: 5, refreshMinutes: 30 });
    expect(parseFeedLinkConfig(encoded)).toEqual({ itemCount: 5, refreshMinutes: 30 });
  });

  it("applies defaults for missing values", () => {
    expect(sanitizeFeedCardConfig(null)).toEqual({ itemCount: 3, refreshMinutes: 60 });
    expect(sanitizeFeedCardConfig({})).toEqual({ itemCount: 3, refreshMinutes: 60 });
  });

  it("clamps out-of-band values into the codec bounds", () => {
    expect(sanitizeFeedCardConfig({ itemCount: 99, refreshMinutes: 1 })).toEqual({
      itemCount: 10,
      refreshMinutes: 5,
    });
    expect(sanitizeFeedCardConfig({ itemCount: 0, refreshMinutes: 99999 })).toEqual({
      itemCount: 1,
      refreshMinutes: 1440,
    });
  });

  it("parses garbage defensively to null (renderer applies defaults)", () => {
    expect(parseFeedLinkConfig(null)).toBeNull();
    expect(parseFeedLinkConfig("")).toBeNull();
    expect(parseFeedLinkConfig("not json")).toBeNull();
    expect(parseFeedLinkConfig('{"itemCount":"lots"}')).toEqual({ itemCount: 3, refreshMinutes: 60 });
    expect(parseFeedLinkConfig("[1,2]")).toBeNull();
  });
});

// ─── Feed XML parsing ────────────────────────────────────────────────────────

const RSS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>My Blog</title>
<link>https://blog.example/</link>
<item>
  <title>First post</title>
  <link>https://blog.example/first</link>
  <pubDate>Mon, 28 Dec 2026 09:00:00 GMT</pubDate>
  <description><![CDATA[<p>Hello <b>world</b>, welcome aboard.</p>]]></description>
</item>
<item><title>Second</title><link>https://blog.example/second</link></item>
</channel></rss>`;

const ATOM_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>My Videos</title>
<link rel="self" href="https://videos.example/feed"/>
<link rel="alternate" href="https://videos.example/"/>
<entry>
  <title>Latest video</title>
  <link rel="alternate" href="https://videos.example/v1"/>
  <published>2026-12-27T10:00:00Z</published>
  <summary>Watch the latest release notes.</summary>
</entry>
<entry>
  <title>Older video</title>
  <link href="javascript:alert(1)"/>
</entry>
</feed>`;

describe("parseFeedXml", () => {
  it("parses an RSS 2.0 feed: channel, items, dates, HTML stripped", () => {
    const feed = parseFeedXml(RSS_FIXTURE);
    expect(feed).not.toBeNull();
    expect(feed!.title).toBe("My Blog");
    expect(feed!.siteUrl).toBe("https://blog.example/");
    expect(feed!.items).toHaveLength(2);
    expect(feed!.items[0]).toMatchObject({
      title: "First post",
      url: "https://blog.example/first",
      summary: "Hello world, welcome aboard.",
    });
    expect(feed!.items[0]!.publishedAt).toBe("2026-12-28T09:00:00.000Z");
    expect(feed!.items[1]!.summary).toBeNull();
    expect(feed!.items[1]!.publishedAt).toBeNull();
  });

  it("parses Atom: entry links by rel, published dates, plain summaries", () => {
    const feed = parseFeedXml(ATOM_FIXTURE);
    expect(feed).not.toBeNull();
    expect(feed!.title).toBe("My Videos");
    // rel=self is skipped; rel=alternate wins.
    expect(feed!.siteUrl).toBe("https://videos.example/");
    expect(feed!.items).toHaveLength(2);
    expect(feed!.items[0]).toMatchObject({
      title: "Latest video",
      url: "https://videos.example/v1",
      publishedAt: "2026-12-27T10:00:00.000Z",
      summary: "Watch the latest release notes.",
    });
    // The javascript: entry link is refused by the scheme guard.
    expect(feed!.items[1]!.url).toBeNull();
  });

  it("returns null for documents that are not feeds", () => {
    expect(parseFeedXml("")).toBeNull();
    expect(parseFeedXml("<html><body>hi</body></html>")).toBeNull();
    expect(parseFeedXml("random text")).toBeNull();
  });

  it("accepts a feed with a channel but zero items (renderer hides it)", () => {
    const feed = parseFeedXml(
      '<rss version="2.0"><channel><title>Empty</title></channel></rss>',
    );
    expect(feed).toEqual({ title: "Empty", siteUrl: null, items: [] });
  });

  it("caps the parsed item count and never throws on truncated XML", () => {
    const many = Array.from({ length: 30 }, (_, i) => `<item><title>i${i}</title></item>`).join("");
    const feed = parseFeedXml(`<rss><channel><title>T</title>${many}</channel></rss>`);
    expect(feed!.items).toHaveLength(20);
    expect(parseFeedXml('<rss><channel><title>Cut</title><item><title>part')).not.toBeNull();
  });
});

// ─── Schema boundary: feed fields validate through the shared linkSchema ────

function baseFeedForm(overrides: Record<string, unknown> = {}) {
  return {
    title: "Latest posts",
    url: "https://blog.example/feed.xml",
    type: "feed",
    isHighlighted: "false",
    isActive: "true",
    autoIcon: "true",
    cardStyle: "compact",
    ...overrides,
  };
}

describe("linkSchema feed boundary", () => {
  it("accepts in-band item counts and refresh minutes", () => {
    expect(linkSchema.safeParse(baseFeedForm({ feedItemCount: "5", feedRefreshMinutes: "30" })).success).toBe(true);
    expect(linkSchema.safeParse(baseFeedForm()).success).toBe(true);
  });

  it("rejects out-of-band values (the write paths encode a valid pair)", () => {
    expect(linkSchema.safeParse(baseFeedForm({ feedItemCount: "99" })).success).toBe(false);
    expect(linkSchema.safeParse(baseFeedForm({ feedItemCount: "0" })).success).toBe(false);
    expect(linkSchema.safeParse(baseFeedForm({ feedRefreshMinutes: "1" })).success).toBe(false);
    expect(linkSchema.safeParse(baseFeedForm({ feedRefreshMinutes: "2000" })).success).toBe(false);
  });

  it("keeps the http(s)-only URL rule for feed links", () => {
    expect(linkSchema.safeParse(baseFeedForm({ url: "https://ok.example/f.xml" })).success).toBe(true);
    expect(linkSchema.safeParse(baseFeedForm({ url: "javascript:alert(1)" })).success).toBe(false);
    expect(linkSchema.safeParse(baseFeedForm({ url: "" })).success).toBe(false);
  });
});
