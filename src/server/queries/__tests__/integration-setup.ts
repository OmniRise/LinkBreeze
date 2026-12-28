/**
 * Integration test setup — creates a fresh in-memory SQLite DB using sql.js
 * (pure WASM, no native module) for each test file.
 *
 * This module mocks @/db to use a sql.js connection with drizzle-orm,
 * so the queries module talks to a real SQLite engine without needing
 * the broken better-sqlite3 native binary.
 */
import { vi } from "vitest";
import initSqlJs from "sql.js";
import { drizzle } from "drizzle-orm/sql-js";
import { migrate } from "drizzle-orm/sql-js/migrator";
import * as path from "node:path";
import * as schema from "@/db/schema";
// Block projection (0061): seedLink inserts a link-family block and returns
// the legacy LinkRow shape. server-only is a no-op under vitest's node env.
import { projectBlockToLinkRow as blockToLinkRow } from "@/server/blocks";

// Initialize sql.js (WASM) and create an in-memory database
const SQL = await initSqlJs();
const sqliteDb = new SQL.Database();

// Match production (src/db/index.ts): enforce FK constraints, otherwise a
// buggy write like sectionId=0 (#86) would slip through tests silently.
sqliteDb.run("PRAGMA foreign_keys = ON");

// Create drizzle instance with our schema
const db = drizzle(sqliteDb, { schema });

// Run migrations on the temp DB
const migrationsFolder = path.join(process.cwd(), "src", "db", "migrations");
try {
  migrate(db, { migrationsFolder });
} catch (migrateError) {
  console.error("[integration-setup] drizzle migrate failed, falling back to raw SQL:", migrateError);
  // If migrations fail, try reading and executing SQL files directly
  const fs = await import("node:fs");
  const files = fs.readdirSync(migrationsFolder).filter(f => f.endsWith(".sql")).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsFolder, f), "utf-8");
    // sql.js `run` chokes on multi-statement strings and comment-led chunks —
    // split on the drizzle separator and strip comment lines first.
    for (const stmt of sql
      .split("--> statement-breakpoint")
      .map((s) => s
        .split("\n")
        .filter((l) => !l.trim().startsWith("--"))
        .join("\n")
        .trim())
      .filter(Boolean)) {
      sqliteDb.run(stmt);
    }
  }
}

// Mock @/db so all queries go through our sql.js connection
vi.mock("@/db", () => ({ db, schema }));
// Mock the singleton that was already loaded
vi.mock("@/lib/auth", () => ({
  getSession: vi.fn(async () => ({ userId: 1, username: "admin", exp: Date.now() + 60000, pv: 1 })),
  hashPassword: vi.fn(async (s: string) => `hashed-${s}`),
  verifyPassword: vi.fn(async () => true),
  createSession: vi.fn(async () => {}),
  destroySession: vi.fn(async () => {}),
}));

// #124: the capability gates resolve the session user's role ROW from the DB.
// Seed the admin (role text 'admin'; role_id NULL maps through the legacy
// text to ADMIN capabilities) so instance-level actions are authorized.
try {
  db.insert(schema.users).values({ username: "admin", passwordHash: "seed", role: "admin" }).run();
} catch {
  // already seeded (hot module reload)
}

// Re-export for use in tests
export { db, schema };

// ─── Seed helpers ─────────────────────────────────────────

export function seedPage(overrides: Partial<typeof schema.pages.$inferInsert> = {}) {
  return db
    .insert(schema.pages)
    .values({
      slug: "test-page",
      title: "Test Page",
      bio: "Test bio",
      isDefault: true,
      isPublished: true,
      socialLinks: "[]",
      ...overrides,
    })
    .returning()
    .get();
}

export function seedTheme(overrides: Partial<typeof schema.themes.$inferInsert> = {}) {
  return db
    .insert(schema.themes)
    .values({
      name: "Test Theme",
      isActive: true,
      isPreset: false,
      ...overrides,
    })
    .returning()
    .get();
}

export function seedLink(
  overrides: Partial<typeof schema.links.$inferInsert> & { productConfig?: string | null } = {},
) {
  // Block system foundation (0061): links live in `blocks` — seed a
  // link-family block (kind -> block type, full content_json) and return the
  // projected LinkRow, exactly what createLink produces. Callers keep their
  // pre-blocks row shape.
  const values = {
    pageId: 1,
    title: "Test Link",
    url: "https://example.com",
    type: "url",
    orderIndex: 0,
    isActive: true,
    ...overrides,
  };
  const kind = String(values.type);
  const lifted = ["embed", "divider", "calendar", "product"];
  const contentJson = JSON.stringify({
    type: kind,
    title: values.title,
    description: values.description ?? null,
    url: values.url,
    icon: values.icon ?? null,
    iconUrl: values.iconUrl ?? null,
    customIconUrl: values.customIconUrl ?? null,
    iconMode: values.iconMode ?? "auto",
    autoIcon: values.autoIcon ?? true,
    imageUrl: values.imageUrl ?? null,
    isHighlighted: values.isHighlighted ?? false,
    cardStyle: values.cardStyle ?? "compact",
    popupText: values.popupText ?? null,
    ctaLabel: values.ctaLabel ?? null,
    popupFooterSource: values.popupFooterSource ?? null,
    popupFooterText: values.popupFooterText ?? null,
    ctaScheduleStart: values.ctaScheduleStart ?? null,
    ctaScheduleEnd: values.ctaScheduleEnd ?? null,
    ctaConfig: values.ctaConfig ?? null,
    abConfig: values.abConfig ?? null,
    vcardConfig: values.vcardConfig ?? null,
    calendarConfig: values.calendarConfig ?? null,
    productConfig: values.productConfig ?? null,
  });
  const block = db
    .insert(schema.blocks)
    .values({
      pageId: values.pageId ?? 1,
      type: lifted.includes(kind) ? kind : "link",
      contentJson,
      sectionId: values.sectionId ?? null,
      orderIndex: values.orderIndex ?? 0,
      zone: "flow",
      isActive: values.isActive ?? true,
      scheduleStart: values.scheduleStart ?? null,
      scheduleEnd: values.scheduleEnd ?? null,
      clicksCount: values.clicksCount ?? 0,
      redirectSlug: values.redirectSlug ?? null,
      healthStatus: values.healthStatus ?? null,
      healthCheckedAt: values.healthCheckedAt ?? null,
      healthChanged: values.healthChanged ?? false,
      guardianFallback: values.guardianFallback ?? false,
      guardianSnapshot: values.guardianSnapshot ?? null,
      guardianPrevSnapshot: values.guardianPrevSnapshot ?? null,
      certExpiresAt: values.certExpiresAt ?? null,
    })
    .returning()
    .get();
  // Structural mirror of the legacy links row (schema.links.$inferSelect).
  return blockToLinkRow(block);
}
