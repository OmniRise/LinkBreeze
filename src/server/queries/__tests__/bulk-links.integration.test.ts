/**
 * Integration tests: bulk link operations over real SQLite (sql.js).
 * Gates: session, demo, per-page ownership; effects: pause, schedule, tag
 * add/replace, move (section cleared, appended), UTM strip+append.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import "./integration-setup";

// revalidatePath needs a request context the harness doesn't provide.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { seedPage, seedLink, db } from "./integration-setup";
import * as schema from "@/db/schema";
import { getTagsForLinks } from "@/server/queries/tags";
import {
  bulkSetLinkActive,
  bulkSetSchedule,
  bulkSetTags,
  bulkMoveLinks,
  bulkSetUtm,
} from "@/server/actions/bulk-links";

function fd(data: Record<string, unknown>): FormData {
  const out = new FormData();
  for (const [k, v] of Object.entries(data)) {
    out.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  return out;
}

describe("[integration] bulk link operations", () => {
  let pageId: number;

  beforeEach(() => {
    db.delete(schema.analyticsClicks).run();
    db.delete(schema.linkTags).run();
    db.delete(schema.blocks).run();
    db.delete(schema.pages).run();
    pageId = seedPage().id;
  });

  it("pauses and resumes a selection", async () => {
    const a = seedLink({ pageId, title: "A" });
    const b = seedLink({ pageId, title: "B", orderIndex: 1 });
    const res = await bulkSetLinkActive(fd({ ids: [a.id, b.id], active: false }));
    expect(res.success).toBe(true);
    const rows = db.select({ id: schema.blocks.id, isActive: schema.blocks.isActive }).from(schema.blocks).all();
    expect(rows.every((r) => r.isActive === false)).toBe(true);
    await bulkSetLinkActive(fd({ ids: [b.id], active: true }));
    expect(
      db.select({ isActive: schema.blocks.isActive }).from(schema.blocks).where(eq(schema.blocks.id, b.id)).get()
        ?.isActive,
    ).toBe(true);
    expect(
      db.select({ isActive: schema.blocks.isActive }).from(schema.blocks).where(eq(schema.blocks.id, a.id)).get()
        ?.isActive,
    ).toBe(false);
  });

  it("rejects unknown ids with no partial application", async () => {
    const a = seedLink({ pageId, title: "A" });
    const res = await bulkSetLinkActive(fd({ ids: [a.id, 999999], active: false }));
    expect(res.success).toBe(false);
    // a stays untouched
    expect(
      db.select({ isActive: schema.blocks.isActive }).from(schema.blocks).where(eq(schema.blocks.id, a.id)).get()
        ?.isActive,
    ).toBe(true);
  });

  it("applies a schedule window", async () => {
    const a = seedLink({ pageId, title: "A" });
    const start = "2027-01-01T00:00:00.000Z";
    const end = "2027-02-01T00:00:00.000Z";
    const res = await bulkSetSchedule(fd({ ids: [a.id], start, end }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    const row = db
      .select({ s: schema.blocks.scheduleStart, e: schema.blocks.scheduleEnd })
      .from(schema.blocks)
      .where(eq(schema.blocks.id, a.id))
      .get();
    expect(row?.s).toBe(start);
    expect(row?.e).toBe(end);

    const bad = await bulkSetSchedule(fd({ ids: [a.id], start: end, end: start }));
    expect(bad.success).toBe(false);
  });

  it("adds and replaces tags", async () => {
    const a = seedLink({ pageId, title: "A" });
    await bulkSetTags(fd({ ids: [a.id], tags: ["launch", "beta"], mode: "add" }));
    let tags = (await getTagsForLinks([a.id])).get(a.id) ?? [];
    expect(tags.sort()).toEqual(["beta", "launch"]);
    await bulkSetTags(fd({ ids: [a.id], tags: ["launch"], mode: "add" }));
    tags = (await getTagsForLinks([a.id])).get(a.id) ?? [];
    expect(tags.sort()).toEqual(["beta", "launch"]); // no duplicates
    await bulkSetTags(fd({ ids: [a.id], tags: ["launch"], mode: "replace" }));
    tags = (await getTagsForLinks([a.id])).get(a.id) ?? [];
    expect(tags).toEqual(["launch"]);
  });

  it("moves links to the target page, clearing sections and appending order", async () => {
    const target = seedPage({ slug: `target-${pageId}` });
    const a = seedLink({ pageId, title: "A" });
    const b = seedLink({ pageId, title: "B", orderIndex: 1 });
    seedLink({ pageId: target.id, title: "Existing", orderIndex: 0 });
    const res = await bulkMoveLinks(fd({ ids: [a.id, b.id], targetPageId: target.id }));
    expect(res.success, JSON.stringify(res)).toBe(true);
    const rows = db
      .select({ id: schema.blocks.id, pageId: schema.blocks.pageId, sectionId: schema.blocks.sectionId, orderIndex: schema.blocks.orderIndex })
      .from(schema.blocks)
      .where(inArray(schema.blocks.id, [a.id, b.id]))
      .all()
      .sort((x, y) => x.orderIndex - y.orderIndex);
    expect(rows.every((r) => r.pageId === target.id)).toBe(true);
    expect(rows.every((r) => r.sectionId === null)).toBe(true);
    // Appended AFTER the existing link (order 0): 1 and 2.
    expect(rows.map((r) => r.orderIndex)).toEqual([1, 2]);
  });

  it("strips and appends UTM on url links only", async () => {
    const a = seedLink({ pageId, title: "A", url: "https://example.com/page?ref=x" });
    const divider = seedLink({ pageId, title: "D", type: "divider", orderIndex: 1 });
    const res = await bulkSetUtm(
      fd({ ids: [a.id, divider.id], source: "newsletter", campaign: "launch" }),
    );
    expect(res.success, JSON.stringify(res)).toBe(true);
    expect((res as { updated?: number }).updated).toBe(1);
    const url = JSON.parse(
      db.select({ c: schema.blocks.contentJson }).from(schema.blocks).where(eq(schema.blocks.id, a.id)).get()?.c ?? "{}",
    ).url as string;
    // appendUTM merges without clobbering existing params (documented).
    expect(url).toBe("https://example.com/page?ref=x&utm_source=newsletter&utm_campaign=launch");
  });
});
