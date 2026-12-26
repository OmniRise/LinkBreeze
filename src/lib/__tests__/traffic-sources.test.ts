import { describe, it, expect } from "vitest";
import {
  classifyReferrer,
  aggregateTrafficSources,
  TRAFFIC_BUCKETS,
} from "../traffic-sources";

describe("classifyReferrer", () => {
  it("maps direct / empty / self-origin", () => {
    expect(classifyReferrer(null)).toBe("direct");
    expect(classifyReferrer("")).toBe("direct");
    expect(classifyReferrer("   ")).toBe("direct");
    expect(classifyReferrer("https://mypage.example.com", "https://mypage.example.com")).toBe("direct");
  });

  it("recognizes search engines across TLDs and subdomains", () => {
    expect(classifyReferrer("https://www.google.com")).toBe("search");
    expect(classifyReferrer("https://google.de")).toBe("search");
    expect(classifyReferrer("https://duckduckgo.com")).toBe("search");
    expect(classifyReferrer("https://www.bing.com/search?q=x")).toBe("search");
    expect(classifyReferrer("https://search.brave.com")).toBe("search");
    expect(classifyReferrer("https://ecosia.org")).toBe("search");
  });

  it("recognizes social networks and their share redirects", () => {
    expect(classifyReferrer("https://t.co")).toBe("social");
    expect(classifyReferrer("https://l.instagram.com")).toBe("social");
    expect(classifyReferrer("https://www.facebook.com")).toBe("social");
    expect(classifyReferrer("https://lnkd.in")).toBe("social");
    expect(classifyReferrer("https://www.reddit.com/r/x")).toBe("social");
    expect(classifyReferrer("https://bsky.app")).toBe("social");
    expect(classifyReferrer("https://vt.tiktok.com")).toBe("social");
  });

  it("recognizes webmail and newsletter infrastructure as email", () => {
    expect(classifyReferrer("https://mail.google.com")).toBe("email");
    expect(classifyReferrer("https://outlook.live.com")).toBe("email");
    expect(classifyReferrer("https://substack.com")).toBe("email");
    expect(classifyReferrer("https://list-manage.com")).toBe("email");
  });

  it("honors UTM evidence when the referrer keeps its query", () => {
    expect(classifyReferrer("https://x.com/?utm_medium=qr")).toBe("qr");
    expect(classifyReferrer("https://example.com/?utm_medium=email")).toBe("email");
    expect(classifyReferrer("https://example.com/?utm_medium=newsletter")).toBe("email");
    expect(classifyReferrer("https://example.com/?utm_medium=social")).toBe("social");
    expect(classifyReferrer("https://example.com/?utm_campaign=launch")).toBe("campaign");
    expect(classifyReferrer("https://example.com/?utm_source=google")).toBe("search");
    expect(classifyReferrer("https://example.com/?utm_source=weird-blog")).toBe("campaign");
  });

  it("unknown hosts land in other", () => {
    expect(classifyReferrer("https://blog.example.org")).toBe("other");
    expect(classifyReferrer("https://news.ycombinator.com")).toBe("other");
  });
});

describe("aggregateTrafficSources", () => {
  it("buckets views and clicks and drops all-zero rows except direct", () => {
    const rows = aggregateTrafficSources(
      [
        { referrer: "https://www.google.com", count: 10 },
        { referrer: "https://t.co", count: 4 },
        { referrer: null, count: 6 },
        { referrer: "https://blog.example.org", count: 2 },
      ],
      [
        { referrer: "https://www.google.com", count: 3 },
        { referrer: "https://mail.google.com", count: 1 },
      ],
    );
    const byBucket = Object.fromEntries(rows.map((r) => [r.bucket, r]));
    expect(byBucket.search).toEqual({ bucket: "search", views: 10, clicks: 3 });
    expect(byBucket.social).toEqual({ bucket: "social", views: 4, clicks: 0 });
    expect(byBucket.direct).toEqual({ bucket: "direct", views: 6, clicks: 0 });
    expect(byBucket.email).toEqual({ bucket: "email", views: 0, clicks: 1 });
    expect(byBucket.other).toEqual({ bucket: "other", views: 2, clicks: 0 });
    // qr / campaign have no evidence → absent.
    expect(rows.find((r) => r.bucket === "qr")).toBeUndefined();
    expect(rows.find((r) => r.bucket === "campaign")).toBeUndefined();
  });

  it("exposes the full bucket registry", () => {
    expect(TRAFFIC_BUCKETS).toEqual([
      "search", "social", "direct", "email", "campaign", "qr", "other",
    ]);
  });
});
