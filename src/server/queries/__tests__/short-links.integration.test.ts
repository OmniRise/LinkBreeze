/**
 * Integration tests: standalone link shortener over real SQLite.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import "./integration-setup";
import { seedPage, seedLink, db } from "./integration-setup";
import * as schema from "@/db/schema";
import {
  createShortLink,
  validateShortSlug,
  isShortSlugTaken,
  getShortLinkBySlug,
  incrementShortLinkClicks,
  deleteShortLink,
  listShortLinks,
  listShortLinkChannels,
} from "@/server/queries/short-links";

describe("[integration] short links", () => {
  beforeEach(() => {
    db.delete(schema.shortLinks).run();
  });

  it("validates slugs: reserved, numeric, normalized", () => {
    expect(validateShortSlug("Launch")).toEqual({ ok: true, slug: "launch" });
    expect(validateShortSlug("my-link").ok).toBe(true);
    expect(validateShortSlug("dashboard").ok).toBe(false);
    expect(validateShortSlug("123").ok).toBe(false);
    expect(validateShortSlug("s").ok).toBe(false);
    expect(validateShortSlug("shortener").ok).toBe(false);
    expect(validateShortSlug("").ok).toBe(false);
  });

  it("creates, detects collisions, and frees slugs on delete", async () => {
    const row = await createShortLink({ slug: "launch", url: "https://example.com/x", channel: "instagram" });
    expect(await isShortSlugTaken("launch")).toBe(true);
    expect(await isShortSlugTaken("other")).toBe(false);

    await expect(createShortLink({ slug: "launch", url: "https://example.com/y" })).rejects.toThrow();
    expect(await deleteShortLink(row.id)).toBe(true);
    expect(await isShortSlugTaken("launch")).toBe(false);
    expect(await deleteShortLink(row.id)).toBe(false);
  });

  it("resolves case-insensitively through /go and counts aggregate clicks", async () => {
    const row = await createShortLink({ slug: "launch", url: "https://example.com/x" });
    const hit = await getShortLinkBySlug("LAUNCH");
    expect(hit?.id).toBe(row.id);
    await incrementShortLinkClicks(row.id);
    await incrementShortLinkClicks(row.id);
    expect(
      db.select({ c: schema.shortLinks.clicksCount }).from(schema.shortLinks).where(eq(schema.shortLinks.id, row.id)).get()?.c,
    ).toBe(2);
    // Numeric refs never reach the short-link namespace.
    expect(await getShortLinkBySlug("123")).toBeNull();
    expect(await listShortLinks()).toHaveLength(1);
  });

  it("lists channels distinctly", async () => {
    await createShortLink({ slug: "a", url: "https://example.com", channel: "instagram" });
    await createShortLink({ slug: "b", url: "https://example.com", channel: "instagram" });
    await createShortLink({ slug: "c", url: "https://example.com" });
    expect(await listShortLinkChannels()).toEqual(["instagram"]);
    expect(await listShortLinks("instagram")).toHaveLength(2);
    expect(await listShortLinks()).toHaveLength(3);
  });

  it("page slugs and short slugs share no namespace conflicts", async () => {
    seedPage({ slug: "launch" });
    // A page took "launch" as its PUBLIC slug; a short link may still use it
    // (they live on different routes: /launch vs /s/launch).
    const row = await createShortLink({ slug: "launch", url: "https://example.com" });
    expect(row.slug).toBe("launch");
    const link = seedLink({ pageId: 1, title: "x" });
    expect(link.id).toBeGreaterThan(0);
  });
});
