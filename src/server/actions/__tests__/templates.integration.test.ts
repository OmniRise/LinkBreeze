/**
 * Integration test: applyTemplateAction against a REAL SQLite engine.
 *
 * Verifies the full gallery path — page creation through the gated
 * createPageAction plus template seeding through the canonical block-system
 * seams (createSection + createLink) — lands the expected rows: pages row,
 * link_sections rows, section_header blocks at order_index -1, link-family
 * blocks with complete content_json and per-section ordering.
 *
 * Follows backup-restore.integration.test.ts: import
 * "../../queries/__tests__/integration-setup" BEFORE anything that touches
 * @/db (mocks @/db with sql.js + runs migrations + seeds the admin user).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";

import "../../queries/__tests__/integration-setup";
import { db, schema } from "../../queries/__tests__/integration-setup";
import { LINK_FAMILY_BLOCK_TYPES } from "@/server/blocks";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/demo-guard", () => ({
  demoGuard: vi.fn(() => null),
}));

// Import AFTER the mocks are registered.
import { applyTemplateAction } from "@/server/actions/templates";

function fd(data: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(data)) f.set(k, v);
  return f;
}

describe("[integration] applyTemplateAction seeds a real page", () => {
  let pageId: number;

  beforeAll(async () => {
    const res = await applyTemplateAction(
      fd({ slug: "templated", title: "Templated", bio: "", templateId: "creator" }),
    );
    expect(res.success).toBe(true);
    if (res.success) pageId = res.pageId;
  });

  it("creates the page row", () => {
    const page = db.select().from(schema.pages).where(eq(schema.pages.id, pageId)).get();
    expect(page?.slug).toBe("templated");
    expect(page?.title).toBe("Templated");
  });

  it("seeds the creator template's three sections with header blocks", () => {
    const sections = db
      .select()
      .from(schema.linkSections)
      .where(eq(schema.linkSections.pageId, pageId))
      .orderBy(asc(schema.linkSections.orderIndex))
      .all();
    expect(sections.map((s) => s.title)).toEqual(["Watch", "Follow", "Support"]);
    expect(sections.map((s) => s.icon)).toEqual(["play", "at-sign", "heart"]);

    const headers = db
      .select()
      .from(schema.blocks)
      .where(and(eq(schema.blocks.pageId, pageId), eq(schema.blocks.type, "section_header")))
      .all();
    expect(headers.length).toBe(3);
    // Section header blocks sit at order_index -1 inside their own section
    // (block system contract) with null content_json.
    for (const header of headers) {
      const section = sections.find((s) => s.id === header.sectionId);
      expect(section).toBeDefined();
      expect(header.orderIndex).toBe(-1);
      expect(header.contentJson).toBeNull();
    }
  });

  it("seeds eight url-kind link blocks with complete content_json", () => {
    const sections = db
      .select()
      .from(schema.linkSections)
      .where(eq(schema.linkSections.pageId, pageId))
      .orderBy(asc(schema.linkSections.orderIndex))
      .all();
    const linkBlocks = db
      .select()
      .from(schema.blocks)
      .where(
        and(
          eq(schema.blocks.pageId, pageId),
          inArray(schema.blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
        ),
      )
      .orderBy(asc(schema.blocks.orderIndex))
      .all();

    expect(linkBlocks.length).toBe(8);
    for (const block of linkBlocks) {
      expect(block.type).toBe("link");
      expect(block.zone).toBe("flow");
      const content = JSON.parse(block.contentJson ?? "{}") as Record<string, unknown>;
      expect(content.type).toBe("url");
      expect(String(content.title).length).toBeGreaterThan(0);
      expect(String(content.url)).toMatch(/^https:\/\/example\.com/);
      // Full content_json: every LINK_CONTENT_KEYS default lands even when
      // the template only specifies title/url.
      expect(content.cardStyle).toBe("compact");
      expect(content.autoIcon).toBe(true);
    }

    // Per-section membership + ordering: Watch(3) → Follow(3) → Support(2)
    // in section order, orderIndex ascending within each section.
    const bySection = sections.map((s) =>
      linkBlocks
        .filter((b) => b.sectionId === s.id)
        .sort((a, b) => a.orderIndex - b.orderIndex)
        .map((b) => (JSON.parse(b.contentJson ?? "{}") as { title: string }).title),
    );
    expect(bySection[0]).toEqual(["Latest video", "Full videos", "Behind the scenes"]);
    expect(bySection[1]).toEqual(["Instagram", "TikTok", "Newsletter"]);
    expect(bySection[2]).toEqual(["Membership", "Tip jar"]);
    // The template's single highlighted CTA rides through to content_json.
    const membership = linkBlocks.find(
      (b) => (JSON.parse(b.contentJson ?? "{}") as { title: string }).title === "Membership",
    );
    expect((JSON.parse(membership!.contentJson ?? "{}") as { isHighlighted: boolean }).isHighlighted).toBe(true);
  });

  it("blank templateId creates a page with zero content rows", async () => {
    const res = await applyTemplateAction(fd({ slug: "empty-page", templateId: "" }));
    expect(res.success).toBe(true);
    if (!res.success) return;
    const blocks = db
      .select()
      .from(schema.blocks)
      .where(eq(schema.blocks.pageId, res.pageId))
      .all();
    expect(blocks.length).toBe(0);
    const sections = db
      .select()
      .from(schema.linkSections)
      .where(eq(schema.linkSections.pageId, res.pageId))
      .all();
    expect(sections.length).toBe(0);
  });

  it("rejects a duplicate slug like createPageAction does", async () => {
    const res = await applyTemplateAction(fd({ slug: "templated", templateId: "event" }));
    expect(res.success).toBe(false);
  });
});
