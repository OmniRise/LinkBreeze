import "server-only";
import { db } from "@/db";
import { shortLinks } from "@/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { normalizeSlug, slugError } from "@/lib/link-slug";

/**
 * Standalone link shortener queries (roadmap "Next").
 *
 * Short links are independent of page blocks: any URL shortened to a slug,
 * redirected through the shared /go pipeline, with aggregate clicks and a
 * free-form channel label. Aggregate-only — no visitor-level rows.
 */

export type ShortLinkRow = typeof shortLinks.$inferSelect;

/** Validate a raw slug for the SHORT-LINK namespace (same rules as page
 *  links: reserved words, pure numbers, length — plus the /s prefix owns
 *  the "s" route so it is reserved like any admin path). */
export function validateShortSlug(
  raw: string,
): { ok: true; slug: string } | { ok: false; error: string } {
  const slug = normalizeSlug(raw);
  if (slug === "") {
    return { ok: false, error: "Invalid slug: empty" };
  }
  const error = slugError(slug);
  if (error) {
    return { ok: false, error: `Invalid slug: ${error}` };
  }
  return { ok: true, slug };
}

export async function isShortSlugTaken(slug: string): Promise<boolean> {
  const row = db
    .select({ id: shortLinks.id })
    .from(shortLinks)
    .where(eq(shortLinks.slug, slug))
    .get();
  return row !== undefined;
}

export async function createShortLink(data: {
  slug: string;
  url: string;
  title?: string;
  channel?: string;
}): Promise<ShortLinkRow> {
  return db
    .insert(shortLinks)
    .values({
      slug: data.slug,
      url: data.url,
      title: data.title ?? "",
      channel: data.channel ?? "",
    })
    .returning()
    .get();
}

export async function listShortLinks(channel?: string): Promise<ShortLinkRow[]> {
  const base = db.select().from(shortLinks);
  const filtered =
    channel && channel.trim() !== ""
      ? base.where(eq(shortLinks.channel, channel.trim()))
      : base;
  return filtered.orderBy(desc(shortLinks.createdAt)).all();
}

export async function listShortLinkChannels(): Promise<string[]> {
  const rows = db
    .select({ channel: shortLinks.channel })
    .from(shortLinks)
    .where(sql`${shortLinks.channel} != ''`)
    .groupBy(shortLinks.channel)
    .orderBy(shortLinks.channel)
    .all();
  return rows.map((r) => r.channel);
}

export async function deleteShortLink(id: number): Promise<boolean> {
  const res = db
    .delete(shortLinks)
    .where(eq(shortLinks.id, id))
    .returning({ id: shortLinks.id })
    .all();
  return res.length > 0;
}

/** /go/<slug> resolution (slug namespace only — numeric refs stay block ids). */
export async function getShortLinkBySlug(
  slug: string,
): Promise<ShortLinkRow | null> {
  return (
    db
      .select()
      .from(shortLinks)
      .where(eq(shortLinks.slug, slug.toLowerCase()))
      .get() ?? null
  );
}

/** Aggregate-only click counter — no visitor rows for short links. */
export async function incrementShortLinkClicks(id: number): Promise<void> {
  db.update(shortLinks)
    .set({ clicksCount: sql`${shortLinks.clicksCount} + 1` })
    .where(and(eq(shortLinks.id, id)))
    .returning({ id: shortLinks.id })
    .all();
}
