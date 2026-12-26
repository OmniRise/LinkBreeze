/**
 * Integration tests: page snapshot capture + restore (page versioning).
 *
 * Real SQLite (sql.js) through the mocked @/db. Covers the locked restore
 * semantics: upsert-by-id (analytics rows survive for kept blocks), live
 * click counters never roll back, extra rows are removed, resurrected
 * blocks come back with their snapshotted counter, redirect_slug UNIQUE
 * collisions with other pages resolve to null, forms engine round-trips
 * with its fields, and retention prunes beyond MAX per page.
 */
import { describe, it, expect } from "vitest";
import { eq, sql } from "drizzle-orm";
import "./integration-setup"; // sets up temp DB, runs migrations, seeds helpers
import { seedPage, seedLink, db } from "./integration-setup";
import * as schema from "@/db/schema";

// Import queries AFTER integration-setup has mocked @/db
import {
  createPageSnapshot,
  listPageSnapshots,
  getPageSnapshot,
  deletePageSnapshot,
  restorePageSnapshot,
} from "@/server/queries/page-snapshots";
import { MAX_SNAPSHOTS_PER_PAGE } from "@/lib/page-snapshot";

function resetPageContent(): number {
  // pages delete cascades blocks/sections/forms (+ analytics via blocks);
  // page_snapshots cascade with the page as well. AUTOINCREMENT keeps
  // rising, so every caller takes the FRESH page id from the return.
  db.delete(schema.pages).run();
  db.delete(schema.pageSnapshots).run();
  return seedPage().id;
}

describe("[integration] snapshot capture + list", () => {
  it("captures page content, sections, blocks, forms and fields", async () => {
    const pageId = resetPageContent();
    const link = seedLink({ pageId, title: "Capture me" });
    const form = db
      .insert(schema.forms)
      .values({ pageId, title: "Contact", placement: "flow" })
      .returning()
      .get();
    db.insert(schema.formFields)
      .values({ formId: form.id, type: "text", label: "Name", orderIndex: 0 })
      .run();
    db.insert(schema.blocks)
      .values({
        pageId,
        type: "intake_form",
        contentJson: JSON.stringify({ formId: form.id }),
        orderIndex: 1,
      })
      .run();

    const id = await createPageSnapshot(pageId, { reason: "manual", label: "Before edits" });
    expect(id).toBeGreaterThan(0);

    const rows = await listPageSnapshots(pageId);
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe("Before edits");
    expect(rows[0].reason).toBe("manual");
    // Metadata only — the payload never rides the list.
    expect((rows[0] as unknown as Record<string, unknown>).payload).toBeUndefined();

    const stored = db
      .select()
      .from(schema.pageSnapshots)
      .where(eq(schema.pageSnapshots.id, id))
      .get();
    const payload = JSON.parse(stored!.payload) as {
      blocks: { id: number }[];
      forms: { id: number }[];
      formFields: { id: number }[];
      page: Record<string, unknown>;
    };
    expect(payload.blocks.map((b) => b.id).sort()).toEqual([link.id, form.id + 1].sort());
    expect(payload.forms).toHaveLength(1);
    expect(payload.formFields).toHaveLength(1);
    expect(payload.page.title).toBe("Test Page");
  });

  it("lists newest first and prunes beyond MAX_SNAPSHOTS_PER_PAGE", async () => {
    const pageId = resetPageContent();
    for (let i = 0; i < MAX_SNAPSHOTS_PER_PAGE + 5; i++) {
      await createPageSnapshot(pageId, { reason: "manual" });
    }
    const rows = await listPageSnapshots(pageId);
    expect(rows).toHaveLength(MAX_SNAPSHOTS_PER_PAGE);
    // Newest first: ids strictly descending, and the OLDEST five are gone.
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1].id).toBeGreaterThan(rows[i].id);
    }
    expect(rows[0].id).toBeGreaterThan(MAX_SNAPSHOTS_PER_PAGE);
  });

  it("getPageSnapshot scopes to the page and deletePageSnapshot removes one row", async () => {
    const pageId = resetPageContent();
    const other = seedPage({ slug: "other-page", isDefault: false });
    const a = await createPageSnapshot(pageId, { reason: "manual" });
    const b = await createPageSnapshot(pageId, { reason: "pre_restore" });
    await createPageSnapshot(other.id, { reason: "manual" });

    expect((await getPageSnapshot(a, pageId))!.id).toBe(a);
    // Cross-page id does not resolve.
    expect(await getPageSnapshot(b, other.id)).toBeNull();

    expect(await deletePageSnapshot(b, pageId)).toBe(true);
    expect(await deletePageSnapshot(b, pageId)).toBe(false);
    expect(await listPageSnapshots(pageId)).toHaveLength(1);
  });
});

describe("[integration] restore semantics", () => {
  it("round-trips content, removes additions, keeps live counters, resurrects deletes", async () => {
    const pageId = resetPageContent();
    const linkA = seedLink({ pageId, title: "Link A", url: "https://a.example" });
    const linkB = seedLink({ pageId, title: "Link B", url: "https://b.example", orderIndex: 1 });
    const snapshotId = await createPageSnapshot(pageId, { reason: "manual" });

    // Mutations after the snapshot:
    // 1. Edit A's content (title in content_json).
    db.update(schema.blocks)
      .set({ contentJson: sql`json_set(blocks.content_json, '$.title', 'Renamed A')` })
      .where(eq(schema.blocks.id, linkA.id))
      .run();
    // 2. Delete B (frees its id from the page).
    db.delete(schema.blocks).where(eq(schema.blocks.id, linkB.id)).run();
    // 3. Add C.
    const linkC = seedLink({ pageId, title: "Link C", url: "https://c.example", orderIndex: 2 });
    // 4. Roll page-level content.
    db.update(schema.pages).set({ title: "Renamed Page", bio: "New bio" }).where(eq(schema.pages.id, pageId)).run();
    // 5. Real clicks land on A after the snapshot (rows + live counter).
    db.insert(schema.analyticsClicks).values({ linkId: linkA.id, visitorHash: "v1" }).run();
    db.update(schema.blocks)
      .set({ clicksCount: sql`${schema.blocks.clicksCount} + 3` })
      .where(eq(schema.blocks.id, linkA.id))
      .run();

    expect(await restorePageSnapshot(snapshotId, pageId)).toEqual({ ok: true });

    const blocks = db.select().from(schema.blocks).where(eq(schema.blocks.pageId, pageId)).all();
    const byId = new Map(blocks.map((b) => [b.id, b]));
    // B resurrected with its ORIGINAL id; C removed.
    expect(byId.has(linkB.id)).toBe(true);
    expect(byId.has(linkC.id)).toBe(false);
    // A's content rolled back, but its LIVE counter did not (rows intact).
    const blockA = byId.get(linkA.id)!;
    expect(JSON.parse(blockA.contentJson!).title).toBe("Link A");
    expect(blockA.clicksCount).toBe(3);
    expect(db.select().from(schema.analyticsClicks).where(eq(schema.analyticsClicks.linkId, linkA.id)).all()).toHaveLength(1);
    // Resurrected B carries its snapshotted counter.
    expect(byId.get(linkB.id)!.clicksCount).toBe(0);
    // Page content columns rolled back.
    const page = db.select().from(schema.pages).where(eq(schema.pages.id, pageId)).get()!;
    expect(page.title).toBe("Test Page");
    expect(page.bio).toBe("Test bio");
    // The restore created a pre_restore undo point in OTHER tests — not here;
    // this restore was called directly, so the list is untouched.
    expect(await listPageSnapshots(pageId)).toHaveLength(1);
  });

  it("resolves redirect_slug collisions with other pages to null", async () => {
    const pageId = resetPageContent();
    const other = seedPage({ slug: "claimer", isDefault: false });
    const slugLink = seedLink({ pageId, title: "Slugged", redirectSlug: "shared" });
    const snapshotId = await createPageSnapshot(pageId, { reason: "manual" });

    // The slug frees up, another page claims it.
    db.delete(schema.blocks).where(eq(schema.blocks.id, slugLink.id)).run();
    const claimer = seedLink({ pageId: other.id, title: "Claimer", redirectSlug: "shared" });
    expect(claimer.redirectSlug).toBe("shared");

    expect(await restorePageSnapshot(snapshotId, pageId)).toEqual({ ok: true });
    const restored = db.select().from(schema.blocks).where(eq(schema.blocks.id, slugLink.id)).get()!;
    expect(restored.redirectSlug).toBeNull();
    // The other page's claim is untouched.
    expect(db.select().from(schema.blocks).where(eq(schema.blocks.id, claimer.id)).get()!.redirectSlug).toBe("shared");
  });

  it("round-trips the forms engine: field additions drop, kept forms keep submissions", async () => {
    const pageId = resetPageContent();
    const form = db
      .insert(schema.forms)
      .values({ pageId, title: "Original", placement: "flow", orderIndex: 0 })
      .returning()
      .get();
    const field = db
      .insert(schema.formFields)
      .values({ formId: form.id, type: "text", label: "Name", orderIndex: 0 })
      .returning()
      .get();
    db.insert(schema.blocks)
      .values({
        pageId,
        type: "intake_form",
        contentJson: JSON.stringify({ formId: form.id }),
        orderIndex: 0,
      })
      .run();
    const snapshotId = await createPageSnapshot(pageId, { reason: "manual" });

    // Mutations: retitle the form, add a field, add a second form with a
    // submission, and retitle the form block's placement block order.
    db.update(schema.forms).set({ title: "Edited" }).where(eq(schema.forms.id, form.id)).run();
    db.insert(schema.formFields)
      .values({ formId: form.id, type: "email", label: "Email", orderIndex: 1 })
      .run();
    const form2 = db
      .insert(schema.forms)
      .values({ pageId, title: "Second", placement: "flow", orderIndex: 5 })
      .returning()
      .get();
    db.insert(schema.blocks)
      .values({
        pageId,
        type: "intake_form",
        contentJson: JSON.stringify({ formId: form2.id }),
        orderIndex: 5,
      })
      .run();
    db.insert(schema.formSubmissions)
      .values({ formId: form2.id, data: JSON.stringify({}) })
      .run();

    expect(await restorePageSnapshot(snapshotId, pageId)).toEqual({ ok: true });

    expect(db.select().from(schema.forms).where(eq(schema.forms.id, form.id)).get()!.title).toBe("Original");
    expect(db.select().from(schema.formFields).where(eq(schema.formFields.formId, form.id)).all()).toHaveLength(1);
    expect(db.select().from(schema.formFields).where(eq(schema.formFields.id, field.id)).all()).toHaveLength(1);
    // The added form is gone — with its collected submission (content removal).
    expect(db.select().from(schema.forms).where(eq(schema.forms.id, form2.id)).all()).toHaveLength(0);
    expect(db.select().from(schema.formSubmissions).where(eq(schema.formSubmissions.formId, form2.id)).all()).toHaveLength(0);
    // The form block for form2 is gone too; form's block placement re-synced
    // from the canonical forms rows.
    const formBlocks = db.select().from(schema.blocks).where(eq(schema.blocks.pageId, pageId)).all();
    expect(formBlocks).toHaveLength(1);
    expect(JSON.parse(formBlocks[0].contentJson!).formId).toBe(form.id);
    expect(formBlocks[0].orderIndex).toBe(0);
    expect(formBlocks[0].zone).toBe("flow");
  });

  it("reports missing and corrupt payloads as typed failures", async () => {
    const pageId = resetPageContent();
    expect(await restorePageSnapshot(99999, pageId)).toEqual({ ok: false, reason: "missing" });

    const id = await createPageSnapshot(pageId, { reason: "manual" });
    db.update(schema.pageSnapshots)
      .set({ payload: "{not json" })
      .where(eq(schema.pageSnapshots.id, id))
      .run();
    expect(await restorePageSnapshot(id, pageId)).toEqual({ ok: false, reason: "corrupt" });
  });

  it("restore from an empty-page snapshot clears all content (and is undoable via the pre_restore capture)", async () => {
    const pageId = resetPageContent();
    // Snapshot the TRULY empty page, then add content after it.
    const emptySnapshot = await createPageSnapshot(pageId, { reason: "manual" });
    seedLink({ pageId, title: "Only link" });

    // The action layer captures the CURRENT state first (pre_restore); do the
    // same dance here to prove the undo point holds the later content.
    const undoPoint = await createPageSnapshot(pageId, { reason: "pre_restore" });
    expect(await restorePageSnapshot(emptySnapshot, pageId)).toEqual({ ok: true });
    expect(db.select().from(schema.blocks).where(eq(schema.blocks.pageId, pageId)).all()).toHaveLength(0);

    // Undo the restore: back to the pre_restore state (one link).
    expect(await restorePageSnapshot(undoPoint, pageId)).toEqual({ ok: true });
    const blocks = db.select().from(schema.blocks).where(eq(schema.blocks.pageId, pageId)).all();
    expect(blocks).toHaveLength(1);
  });
});
