/**
 * Driver-level regression tests (v1.6.5: every link edit save failed).
 *
 * The sql.js integration setup accepts async transaction callbacks; the
 * production better-sqlite3 driver does NOT — its transactions are
 * synchronous and throw "Transaction function cannot return a promise" AFTER
 * the callback's sync prefix already ran, so the row wrote but the action
 * reported failure (stale UI, wrong error). June 2026 fixed the same class
 * in reorderLinks (4f4392a); the December cta_slug_map work reintroduced it.
 * These tests run the write paths against the REAL better-sqlite3 driver so
 * the driver gap can never ship green again.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/db", async () => {
  const Database = (await import("better-sqlite3")).default;
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id INTEGER NOT NULL DEFAULT 1,
      order_index INTEGER NOT NULL DEFAULT 0,
      type TEXT NOT NULL DEFAULT 'url',
      title TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '',
      cta_config TEXT,
      redirect_slug TEXT
    );
    CREATE TABLE cta_slug_map (
      slug TEXT PRIMARY KEY,
      link_id INTEGER NOT NULL,
      button_id INTEGER NOT NULL
    );
  `);
  return { db: drizzle(sqlite) };
});

// The mock above replaces @/db for every module in the import chain —
// queries/index and cta-slug-map both bind to the better-sqlite3 instance.
import { db } from "@/db";
import { updateLink as updateLinkQuery } from "@/server/queries";
import { syncCtaSlugMap, rebuildCtaSlugMap } from "@/server/cta-slug-map";

// The raw better-sqlite3 handle behind the mocked drizzle instance.
const sqlite = db.$client as import("better-sqlite3").Database;

function seedLink(title: string): number {
  const info = sqlite.prepare("INSERT INTO links (title, url) VALUES (?, ?)").run(title, "https://example.com");
  return Number(info.lastInsertRowid);
}

function mapRows(): { slug: string; link_id: number; button_id: number }[] {
  return sqlite.prepare("SELECT slug, link_id, button_id FROM cta_slug_map ORDER BY slug").all() as {
    slug: string;
    link_id: number;
    button_id: number;
  }[];
}

const ctaWithSlug = (slug: string, id = 3) =>
  JSON.stringify([{ id, label: "Tickets", url: "https://example.org", row: 0, scheduleStart: null, scheduleEnd: null, slug }]);

describe("link save transaction on the real better-sqlite3 driver", () => {
  it("updateLink persists without 'Transaction function cannot return a promise'", async () => {
    const id = seedLink("Before");
    await updateLinkQuery(id, { title: "After" });
    const row = sqlite.prepare("SELECT title FROM links WHERE id = ?").get(id) as { title: string };
    expect(row.title).toBe("After");
    expect(db).toBeDefined();
  });

  it("updateLink syncs cta_slug_map atomically with the row write", async () => {
    const id = seedLink("CTA");
    await updateLinkQuery(id, { title: "CTA", ctaConfig: ctaWithSlug("tickets") });
    expect(mapRows()).toEqual([{ slug: "tickets", link_id: id, button_id: 3 }]);

    // Replacing the slug swaps the map row inside the same transaction.
    await updateLinkQuery(id, { title: "CTA", ctaConfig: ctaWithSlug("tickets-v2") });
    expect(mapRows()).toEqual([{ slug: "tickets-v2", link_id: id, button_id: 3 }]);

    // Clearing every button releases the slug.
    await updateLinkQuery(id, { title: "CTA", ctaConfig: "[]" });
    expect(mapRows()).toEqual([]);
  });

  it("syncCtaSlugMap returns ok instead of swallowing a driver TypeError", async () => {
    const id = seedLink("Standalone");
    const result = await syncCtaSlugMap(id, ctaWithSlug("standalone", 7));
    expect(result).toEqual({ ok: true });
    expect(mapRows()).toEqual([{ slug: "standalone", link_id: id, button_id: 7 }]);
  });

  it("rebuildCtaSlugMap rebuilds every link's map rows", async () => {
    const a = seedLink("A");
    const b = seedLink("B");
    sqlite.prepare("UPDATE links SET cta_config = ? WHERE id = ?").run(ctaWithSlug("rebuild-a", 1), a);
    sqlite.prepare("UPDATE links SET cta_config = ? WHERE id = ?").run(ctaWithSlug("rebuild-b", 2), b);
    await rebuildCtaSlugMap();
    expect(mapRows()).toEqual([
      { slug: "rebuild-a", link_id: a, button_id: 1 },
      { slug: "rebuild-b", link_id: b, button_id: 2 },
    ]);
  });
});
