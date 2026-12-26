/**
 * Integration tests: getTrafficSources bucket aggregation over real SQLite.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import "./integration-setup";
import { seedPage, seedLink, db } from "./integration-setup";
import * as schema from "@/db/schema";
import { getTrafficSources } from "@/server/queries";

function view(referrer: string | null, pageId?: number): void {
  const target = pageId ?? db.select({ id: schema.pages.id }).from(schema.pages).get()!.id;
  db.insert(schema.analyticsPageviews)
    .values({ pageId: target, visitorHash: `v${Math.random()}`, referrer, deviceType: "desktop", country: null })
    .run();
}

function click(linkId: number, referrer: string | null): void {
  db.insert(schema.analyticsClicks)
    .values({ linkId, visitorHash: `c${Math.random()}`, referrer, eventType: "click", variant: null, ctaId: null })
    .run();
}

describe("[integration] getTrafficSources", () => {
  beforeEach(() => {
    db.delete(schema.analyticsClicks).run();
    db.delete(schema.analyticsPageviews).run();
    db.delete(schema.blocks).run();
    db.delete(schema.pages).run();
  });

  it("buckets page views and link clicks by referrer for one page", async () => {
    const page = seedPage();
    const link = seedLink({ pageId: page.id, title: "A" });
    const otherPage = seedPage({ slug: `other-${page.id}` });
    const otherLink = seedLink({ pageId: otherPage.id, title: "B" });

    view("https://www.google.com", page.id);
    view("https://www.google.com", page.id);
    view("https://t.co", page.id);
    view(null, page.id);
    view("https://blog.example.org", page.id);
    // A view on ANOTHER page must not leak into this page's buckets.
    view("https://www.bing.com", otherPage.id);

    click(link.id, "https://www.google.com");
    click(link.id, "https://mail.google.com");
    click(otherLink.id, "https://t.co"); // other page → excluded

    const rows = await getTrafficSources("7d", page.id);
    const by = Object.fromEntries(rows.map((r) => [r.bucket, r]));
    expect(by.search).toEqual({ bucket: "search", views: 2, clicks: 1 });
    expect(by.social).toEqual({ bucket: "social", views: 1, clicks: 0 });
    expect(by.email).toEqual({ bucket: "email", views: 0, clicks: 1 });
    expect(by.direct).toEqual({ bucket: "direct", views: 1, clicks: 0 });
    expect(by.other).toEqual({ bucket: "other", views: 1, clicks: 0 });
    expect(rows.find((r) => r.bucket === "qr")).toBeUndefined();
  });

  it("aggregates across all pages when no page is given", async () => {
    const p1 = seedPage();
    const p2 = seedPage({ slug: `second-${p1.id}` });
    const l1 = seedLink({ pageId: p1.id, title: "A" });
    const l2 = seedLink({ pageId: p2.id, title: "B" });
    view("https://www.google.com");
    click(l1.id, "https://www.google.com");
    click(l2.id, "https://t.co");
    const rows = await getTrafficSources("7d");
    const by = Object.fromEntries(rows.map((r) => [r.bucket, r]));
    expect(by.search?.views).toBe(1);
    expect(by.search?.clicks).toBe(1);
    expect(by.social?.clicks).toBe(1);
    void eq;
  });
});
