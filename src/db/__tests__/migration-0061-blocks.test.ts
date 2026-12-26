import { describe, it, expect } from "vitest";
import { Database } from "bun:sqlite";
type DB = InstanceType<typeof Database>;
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Migration 0061 (block system foundation) semantics on a real SQLite
 * database: the full journal chain 0000..0060 is applied to an in-memory
 * DB, the pre-migration state is seeded (all element families), then
 * 0061's actual SQL file runs and the effects are asserted.
 *
 * Pinned behavior (locked owner decisions, 2026-12 blocks session):
 * - link-family rows keep their links.id (analytics, tags, slug map and
 *   printed /go/<id> URLs keep resolving); embed/divider/calendar lift to
 *   their own block types, other kinds become 'link' blocks;
 * - the display/config columns ride content_json under their exact links
 *   column names; queried columns land as real block columns;
 * - forms get one placement block each (zone from placement, formId in
 *   content), ids above the links id range;
 * - section headers get one block each at order_index -1 inside their own
 *   section, content NULL;
 * - re-running the INSERT statements never duplicates (idempotent guards);
 * - redirect_slug stays DB-unique; section delete nulls block section_id.
 */

const migrationsFolder = join(process.cwd(), "src", "db", "migrations");
const journal = JSON.parse(
  readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
) as { entries: { idx: number; tag: string; when: number }[] };

const UNDER_TEST = "0061_blocks";
// Apply only the tags PRECEDING the one under test (idx order) — the whole
// journal minus one now includes LATER migrations (0063+) whose ALTERs
// assume tables this pre-0061 database must not have yet.
const UNDER_TEST_IDX = journal.entries.find((e) => e.tag === UNDER_TEST)!.idx;
const PRIOR_TAGS = journal.entries
  .filter((e) => e.idx < UNDER_TEST_IDX)
  .map((e) => e.tag);

function applyTag(db: DB, tag: string): void {
  const sql = readFileSync(join(migrationsFolder, `${tag}.sql`), "utf8");
  for (const stmt of sql.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) db.exec(trimmed);
  }
}

/** Fresh DB at the pre-0061 schema state. */
function buildPreMigrationDb(): DB {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  for (const tag of PRIOR_TAGS) applyTag(db, tag);
  return db;
}

function seedPage(db: DB, slug: string): number {
  const info = db.prepare("INSERT INTO pages (slug) VALUES (?)").run(slug);
  return Number(info.lastInsertRowid);
}

/** Minimal valid links row: title + url NOT NULL, everything else defaults. */
function seedLink(
  db: DB,
  pageId: number,
  cols: Record<string, string | number | null>,
): number {
  const keys = Object.keys(cols);
  const sql = `INSERT INTO links (page_id${keys.length ? ", " + keys.join(", ") : ""}) VALUES (?${keys.map(() => ", ?").join("")})`;
  const info = db.prepare(sql).run(pageId, ...keys.map((k) => cols[k]));
  return Number(info.lastInsertRowid);
}

function seedForm(
  db: DB,
  pageId: number,
  cols: Record<string, string | number | null>,
): number {
  const keys = Object.keys(cols);
  const sql = `INSERT INTO forms (page_id${keys.length ? ", " + keys.join(", ") : ""}) VALUES (?${keys.map(() => ", ?").join("")})`;
  const info = db.prepare(sql).run(pageId, ...keys.map((k) => cols[k]));
  return Number(info.lastInsertRowid);
}

function blockById(db: DB, id: number): Record<string, unknown> {
  return db.prepare("SELECT * FROM blocks WHERE id = ?").get(id) as Record<string, unknown>;
}

describe("0061 blocks semantics", () => {
  it("backfills link-family rows with identical ids and per-kind block types", () => {
    const db = buildPreMigrationDb();
    const page = seedPage(db, "creator");
    const url = seedLink(db, page, { type: "url", title: "Shop", url: "https://shop.example" });
    const vcard = seedLink(db, page, { type: "vcard", title: "Save contact", url: "" });
    const embed = seedLink(db, page, { type: "embed", title: "Video", url: "https://youtu.be/x" });
    const divider = seedLink(db, page, { type: "divider", title: "", url: "" });
    const calendar = seedLink(db, page, {
      type: "calendar",
      title: "Launch",
      url: "",
      calendar_config: '{"start":"2027-01-01T10:00:00"}',
    });
    applyTag(db, UNDER_TEST);

    expect(blockById(db, url)).toMatchObject({ type: "link", page_id: page });
    expect(blockById(db, vcard)).toMatchObject({ type: "link" });
    expect(blockById(db, embed)).toMatchObject({ type: "embed" });
    expect(blockById(db, divider)).toMatchObject({ type: "divider" });
    expect(blockById(db, calendar)).toMatchObject({ type: "calendar" });

    const urlContent = JSON.parse(blockById(db, url).content_json as string) as Record<string, unknown>;
    expect(urlContent).toMatchObject({
      type: "url",
      title: "Shop",
      url: "https://shop.example",
      iconMode: "auto",
      cardStyle: "compact",
    });
    const calContent = JSON.parse(blockById(db, calendar).content_json as string) as Record<string, unknown>;
    expect(calContent.calendarConfig).toBe('{"start":"2027-01-01T10:00:00"}');
    db.close();
  });

  it("carries queried columns (schedule, clicks, slug, guardian) as real block columns", () => {
    const db = buildPreMigrationDb();
    const page = seedPage(db, "ops");
    const id = seedLink(db, page, {
      type: "url",
      title: "Docs",
      url: "https://docs.example",
      is_active: 0,
      schedule_start: "2027-03-01T00:00:00",
      clicks_count: 41,
      redirect_slug: "docs",
      health_status: "broken",
      health_checked_at: "2026-12-20T10:00:00",
      health_changed: 1,
      guardian_fallback: 1,
      guardian_snapshot: '{"url":"https://docs.example"}',
      cert_expires_at: "2027-06-01T00:00:00",
    });
    applyTag(db, UNDER_TEST);

    expect(blockById(db, id)).toMatchObject({
      is_active: 0,
      schedule_start: "2027-03-01T00:00:00",
      clicks_count: 41,
      redirect_slug: "docs",
      health_status: "broken",
      health_changed: 1,
      guardian_fallback: 1,
      guardian_snapshot: '{"url":"https://docs.example"}',
      cert_expires_at: "2027-06-01T00:00:00",
      zone: "flow",
    });
    db.close();
  });

  it("gives every form one placement block above the links id range (zone from placement)", () => {
    const db = buildPreMigrationDb();
    const page = seedPage(db, "agency");
    const maxLinkId = seedLink(db, page, { type: "url", title: "Site", url: "https://x.example" });
    const intake = seedForm(db, page, { title: "Contact us", placement: "flow", display_mode: "popup" });
    const sub = seedForm(db, page, { title: "Subscribe", placement: "footer", display_mode: "inline", kind: "subscribe" });
    applyTag(db, UNDER_TEST);

    const intakeBlock = db
      .prepare("SELECT * FROM blocks WHERE type = 'intake_form' AND json_extract(content_json, '$.formId') = ?")
      .get(intake) as Record<string, unknown>;
    expect(intakeBlock).toBeDefined();
    expect(Number(intakeBlock.id)).toBeGreaterThan(maxLinkId);
    expect(intakeBlock.zone).toBe("flow");

    const subBlock = db
      .prepare("SELECT * FROM blocks WHERE type = 'subscribe_form' AND json_extract(content_json, '$.formId') = ?")
      .get(sub) as Record<string, unknown>;
    expect(subBlock).toBeDefined();
    expect(subBlock.zone).toBe("footer");
    expect(Number(subBlock.id)).toBeGreaterThan(Number(intakeBlock.id));
    db.close();
  });

  it("gives every section one header block at order_index -1 inside its own section", () => {
    const db = buildPreMigrationDb();
    const page = seedPage(db, "hub");
    seedLink(db, page, { type: "url", title: "One", url: "https://one.example" });
    const info = db
      .prepare("INSERT INTO link_sections (page_id, title, icon, order_index) VALUES (?, 'Work', NULL, 0)")
      .run(page);
    const section = Number(info.lastInsertRowid);
    applyTag(db, UNDER_TEST);

    const header = db
      .prepare("SELECT * FROM blocks WHERE type = 'section_header' AND section_id = ?")
      .get(section) as Record<string, unknown>;
    expect(header).toMatchObject({ order_index: -1, zone: "flow", content_json: null, page_id: page });
    db.close();
  });

  it("is idempotent: re-applying the INSERT statements never duplicates rows", () => {
    const db = buildPreMigrationDb();
    const page = seedPage(db, "agency");
    seedLink(db, page, { type: "url", title: "Site", url: "https://x.example" });
    seedForm(db, page, { title: "Contact us" });
    db.prepare("INSERT INTO link_sections (page_id, title, order_index) VALUES (?, 'Work', 0)").run(page);
    applyTag(db, UNDER_TEST);
    const before = (db.prepare("SELECT COUNT(*) AS c FROM blocks").get() as { c: number }).c;

    const sql = readFileSync(join(migrationsFolder, `${UNDER_TEST}.sql`), "utf8");
    const inserts = sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter((s) => s.includes("INSERT INTO `blocks`"));
    expect(inserts).toHaveLength(3);
    for (const stmt of inserts) db.exec(stmt);

    const after = (db.prepare("SELECT COUNT(*) AS c FROM blocks").get() as { c: number }).c;
    expect(after).toBe(before);
    db.close();
  });

  it("keeps redirect_slug DB-unique and nulls section_id when a section is deleted", () => {
    const db = buildPreMigrationDb();
    const page = seedPage(db, "ops");
    const secInfo = db
      .prepare("INSERT INTO link_sections (page_id, title, order_index) VALUES (?, 'Work', 0)")
      .run(page);
    const section = Number(secInfo.lastInsertRowid);
    const withSlug = seedLink(db, page, {
      type: "url",
      title: "A",
      url: "https://a.example",
      redirect_slug: "promo",
      section_id: section,
    });
    applyTag(db, UNDER_TEST);

    // The block carries the slug and the DB-level UNIQUE rule rejects a
    // second claim on the shared /go namespace.
    expect(blockById(db, withSlug).redirect_slug).toBe("promo");
    expect(() =>
      db.exec("INSERT INTO blocks (page_id, type, content_json, redirect_slug) VALUES (1, 'link', '{}', 'promo')"),
    ).toThrow();

    // Section delete nulls the block's section_id (same FK behavior the
    // links table had since 0013).
    db.prepare("DELETE FROM link_sections WHERE id = ?").run(section);
    expect(blockById(db, withSlug).section_id).toBeNull();
    db.close();
  });

  it("repoints the child FKs at blocks: a tag on a form block id (no links row) inserts cleanly", () => {
    const db = buildPreMigrationDb();
    const page = seedPage(db, "ops");
    seedLink(db, page, { type: "url", title: "Plain", url: "https://t.example" });
    const formId = seedForm(db, page, { title: "Contact us" });
    applyTag(db, UNDER_TEST);
    // Discriminator: the form block got a synthetic id above the links id
    // range, so NO links row carries it. Under the legacy FK this insert
    // fails; under the rebuilt blocks FK it succeeds — the exact write path
    // (tagging a link created after the cutover) that motivated the rebuild.
    const formBlock = db
      .prepare("SELECT id FROM blocks WHERE type = 'intake_form'")
      .get() as { id: number };
    const info = db
      .prepare("INSERT INTO link_tags (link_id, tag) VALUES (?, 'launch')")
      .run(formBlock.id);
    expect(Number(info.lastInsertRowid)).toBeGreaterThan(0);
    void formId;
    // Clicks behave the same: a click row for the form block id is accepted.
    db.prepare(
      "INSERT INTO analytics_clicks (link_id, visitor_hash) VALUES (?, 'h1')",
    ).run(formBlock.id);
    // ...and the FK still enforces integrity: an unknown id is rejected.
    expect(() =>
      db.exec("INSERT INTO link_tags (link_id, tag) VALUES (424242, 'ghost')"),
    ).toThrow();
    db.close();
  });

  it("survives damaged/degenerate pre-states: empty links table, NULL-heavy rows, footer-only forms", () => {
    const db = buildPreMigrationDb();
    const page = seedPage(db, "sparse");
    const footerForm = seedForm(db, page, { title: "Footer only", placement: "footer", kind: "subscribe" });
    applyTag(db, UNDER_TEST); // no links rows at all: offsets fall back to 0
    const footerBlock = db
      .prepare("SELECT * FROM blocks WHERE type = 'subscribe_form' AND json_extract(content_json, '$.formId') = ?")
      .get(footerForm) as Record<string, unknown>;
    expect(Number(footerBlock.id)).toBeGreaterThan(0);
    expect(footerBlock.zone).toBe("footer");

    const db2 = buildPreMigrationDb();
    const page2 = seedPage(db2, "nulls");
    seedLink(db2, page2, { type: "email", title: "Mail", url: "mailto:a@x.com" });
    applyTag(db2, UNDER_TEST);
    const row = db2.prepare("SELECT * FROM blocks WHERE type = 'link'").get() as Record<string, unknown>;
    const content = JSON.parse(row.content_json as string) as Record<string, unknown>;
    expect(content.description).toBeNull();
    expect(content.ctaConfig).toBeNull();
    expect(content.abConfig).toBeNull();
    expect(row.redirect_slug).toBeNull();
    db2.close();
    db.close();
  });
});
