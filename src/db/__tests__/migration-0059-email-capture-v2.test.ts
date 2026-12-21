import { describe, it, expect } from "vitest";
import { Database } from "bun:sqlite";
type DB = InstanceType<typeof Database>;
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Migration 0059 (email capture V2) semantics, exercised on a real SQLite
 * database: the full journal chain 0000..0051 is applied to an in-memory DB,
 * the pre-migration state is seeded, then 0059's actual SQL file runs and the
 * effects are asserted.
 *
 * Pinned behavior (locked owner decisions):
 * - every page with email_capture=1 and no subscribe-kind form gets ONE
 *   footer subscribe form (inline) with a single required opt-in email field,
 *   description = the consentText setting when set (NULL otherwise);
 * - capture-disabled pages get nothing;
 * - re-running the migration never duplicates (idempotent NOT EXISTS guards);
 * - subscribers gains a nullable `source` column;
 * - pre-existing forms keep kind='standard' and never receive injected fields.
 */

const migrationsFolder = join(process.cwd(), "src", "db", "migrations");
const journal = JSON.parse(
  readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
) as { entries: { idx: number; tag: string; when: number }[] };

const UNDER_TEST = "0059_email_capture_v2";
// Only migrations that PRECEDE the one under test: the journal keeps growing
// (0061 blocks backfill reads forms.kind, which 0059 itself introduces) and
// later tags have no business in a pre-0059 schema.
const underTestIdx = journal.entries.findIndex((e) => e.tag === UNDER_TEST);
const PRIOR_TAGS = journal.entries
  .slice(0, underTestIdx)
  .map((e) => e.tag);

function applyTag(db: DB, tag: string): void {
  const sql = readFileSync(join(migrationsFolder, `${tag}.sql`), "utf8");
  for (const stmt of sql.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) db.exec(trimmed);
  }
}

/** Fresh DB at the pre-0059 schema state. */
function buildPreMigrationDb(): DB {
  const db = new Database(":memory:");
  for (const tag of PRIOR_TAGS) applyTag(db, tag);
  return db;
}

function seedPage(db: DB, slug: string, emailCapture: boolean): number {
  const info = db
    .prepare("INSERT INTO pages (slug, email_capture) VALUES (?, ?)")
    .run(slug, emailCapture ? 1 : 0);
  return Number(info.lastInsertRowid);
}

function seedSetting(db: DB, key: string, value: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(key, value);
}

describe("0059 email capture V2 semantics", () => {
  it("auto-creates one inline footer subscribe form with a required opt-in email field per capture-enabled page", () => {
    const db = buildPreMigrationDb();
    seedSetting(db, "consentText", "I agree to receive emails.");
    const captured = seedPage(db, "captured", true);
    const plain = seedPage(db, "plain", false);
    applyTag(db, UNDER_TEST);

    const forms = db
      .prepare("SELECT * FROM forms WHERE page_id = ? AND kind = 'subscribe'")
      .all(captured) as Array<Record<string, unknown>>;
    expect(forms).toHaveLength(1);
    const form = forms[0]!;
    expect(form.placement).toBe("footer");
    expect(form.display_mode).toBe("inline");
    expect(form.title).toBe("Subscribe");
    expect(form.description).toBe("I agree to receive emails.");

    const fields = db
      .prepare("SELECT * FROM form_fields WHERE form_id = ?")
      .all(form.id as number) as Array<Record<string, unknown>>;
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({
      type: "email",
      required: 1,
      subscribe_optin: 1,
      max_length: 320,
      placeholder: "your@email.com",
      order_index: 0,
    });

    // Capture-disabled page: nothing created.
    const plainForms = db
      .prepare("SELECT COUNT(*) AS c FROM forms WHERE page_id = ?")
      .get(plain) as { c: number };
    expect(plainForms.c).toBe(0);
    db.close();
  });

  it("leaves description NULL when no consentText setting exists", () => {
    const db = buildPreMigrationDb();
    const captured = seedPage(db, "captured", true);
    applyTag(db, UNDER_TEST);
    const form = db
      .prepare("SELECT * FROM forms WHERE page_id = ? AND kind = 'subscribe'")
      .get(captured) as Record<string, unknown>;
    expect(form.description).toBeNull();
    db.close();
  });

  it("data-migration INSERTs are guarded: re-applying them never duplicates forms or fields", () => {
    const db = buildPreMigrationDb();
    seedSetting(db, "consentText", "consent");
    const captured = seedPage(db, "captured", true);
    applyTag(db, UNDER_TEST);
    // The ALTER statements are one-shot by nature; re-apply only the
    // INSERT..SELECT statements to pin their NOT EXISTS guards (a repaired
    // or re-run data backfill must never duplicate rows).
    const sql = readFileSync(join(migrationsFolder, `${UNDER_TEST}.sql`), "utf8");
    const inserts = sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter((s) => s.includes("INSERT INTO"));
    expect(inserts).toHaveLength(2);
    for (const stmt of inserts) db.exec(stmt);
    const forms = db
      .prepare("SELECT id FROM forms WHERE page_id = ? AND kind = 'subscribe'")
      .all(captured) as Array<{ id: number }>;
    expect(forms).toHaveLength(1);
    const fields = db
      .prepare("SELECT COUNT(*) AS c FROM form_fields WHERE form_id = ?")
      .get(forms[0]!.id) as { c: number };
    expect(fields.c).toBe(1);
    db.close();
  });

  it("adds a nullable source column to subscribers", () => {
    const db = buildPreMigrationDb();
    applyTag(db, UNDER_TEST);
    const cols = db.prepare("PRAGMA table_info(subscribers)").all() as Array<{
      name: string;
      notnull: number;
    }>;
    const source = cols.find((c) => c.name === "source");
    expect(source).toBeDefined();
    expect(source!.notnull).toBe(0);
    // Existing rows keep working: insert without source still succeeds.
    db.prepare("INSERT INTO subscribers (email) VALUES (?)").run("a@x.com");
    expect(
      (db.prepare("SELECT source FROM subscribers").get() as { source: null }).source,
    ).toBeNull();
    db.close();
  });

  it("keeps pre-existing forms standard and injects no fields into them", () => {
    const db = buildPreMigrationDb();
    seedSetting(db, "consentText", "consent");
    const captured = seedPage(db, "captured", true);
    // A footer intake form created before 0059 (no kind concept yet).
    const legacyForm = db
      .prepare(
        "INSERT INTO forms (page_id, title, placement, display_mode) VALUES (?, 'Contact', 'footer', 'popup')",
      )
      .run(captured);
    applyTag(db, UNDER_TEST);
    const row = db
      .prepare("SELECT * FROM forms WHERE id = ?")
      .get(Number(legacyForm.lastInsertRowid)) as Record<string, unknown>;
    expect(row.kind).toBe("standard");
    const fields = db
      .prepare("SELECT COUNT(*) AS c FROM form_fields WHERE form_id = ?")
      .get(Number(legacyForm.lastInsertRowid)) as { c: number };
    expect(fields.c).toBe(0);
    // ...and the page still gets exactly one subscribe form alongside it.
    const subs = db
      .prepare("SELECT COUNT(*) AS c FROM forms WHERE page_id = ? AND kind = 'subscribe'")
      .get(captured) as { c: number };
    expect(subs.c).toBe(1);
    db.close();
  });
});
