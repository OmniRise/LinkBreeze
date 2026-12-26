import "server-only";

import { and, eq, inArray, isNotNull, ne, notInArray, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  blocks,
  formFields,
  forms,
  linkSections,
  pageSnapshots,
  pages,
} from "@/db/schema";
import {
  MAX_SNAPSHOTS_PER_PAGE,
  PAGE_SNAPSHOT_VERSION,
  PAGE_SNAPSHOT_CONTENT_COLUMNS,
  parsePageSnapshotPayload,
  snapshotBlockIds,
  snapshotIdsOf,
  type PageSnapshotPayload,
  type SnapshotReason,
} from "@/lib/page-snapshot";

/**
 * Page snapshot capture + restore (page versioning, v2 arc).
 *
 * A snapshot is a same-instance, same-page point-in-time copy of the
 * page's CONTENT state: the page row's content columns (see
 * PAGE_SNAPSHOT_CONTENT_COLUMNS), the page's sections, blocks (every
 * type — form blocks included, unlike backups, because the forms engine
 * tables are captured alongside), forms and form_fields. Submissions,
 * subscribers and analytics are DATA, never snapshotted.
 *
 * Restore semantics (locked decisions, page-versioning session):
 * - UPSERT by preserved id, never delete+reinsert — deleting a block row
 *   cascades analytics_clicks/link_tags/cta_slug_map, so a delete+insert
 *   would wipe the click history of every surviving block. Upserts keep
 *   the row identity (and its dependents) alive.
 * - Content rolls back; live counters do not: clicks_count keeps the
 *   CURRENT value on conflict (the rows behind it were never deleted).
 *   Resurrected blocks (present in the snapshot, deleted since) come
 *   back with their snapshotted counter.
 * - Rows added AFTER the snapshot and absent from it are removed (extra
 *   blocks/sections/forms/fields), which is the point of restoring.
 *   A removed form carries its submissions (ON DELETE CASCADE) — content
 *   removal includes the data it collected, same as deleting it by hand.
 * - The page row's content columns roll back; slug, ownership
 *   (userId), isDefault, orderIndex, createdAt and domainScope never do
 *   (see PAGE_SNAPSHOT_CONTENT_COLUMNS for the exclusions and why).
 * - redirect_slug UNIQUE collisions against blocks of OTHER pages
 *   (claimed since the snapshot) resolve to NULL, first-wins within the
 *   payload — /go/<id> keeps working, the same contract as backup
 *   restore. cta_slug_map is rebuilt after the transaction.
 * - Restore snapshots the CURRENT state first (reason pre_restore), so
 *   every restore is itself undoable with one click.
 */

export interface PageSnapshotRow {
  id: number;
  pageId: number;
  reason: string;
  label: string | null;
  createdBy: number | null;
  createdAt: string;
}

const SNAPSHOT_LIST_COLUMNS = {
  id: pageSnapshots.id,
  pageId: pageSnapshots.pageId,
  reason: pageSnapshots.reason,
  label: pageSnapshots.label,
  createdBy: pageSnapshots.createdBy,
  createdAt: pageSnapshots.createdAt,
};

/** List a page's snapshots, newest first — never the payload column
 *  (it carries full row copies; the list ships ids and metadata only). */
export async function listPageSnapshots(pageId: number): Promise<PageSnapshotRow[]> {
  return db
    .select(SNAPSHOT_LIST_COLUMNS)
    .from(pageSnapshots)
    .where(eq(pageSnapshots.pageId, pageId))
    .orderBy(sql`${pageSnapshots.id} DESC`);
}

/** One snapshot's metadata, scoped to its page. */
export async function getPageSnapshot(id: number, pageId: number): Promise<PageSnapshotRow | null> {
  const rows = await db
    .select(SNAPSHOT_LIST_COLUMNS)
    .from(pageSnapshots)
    .where(and(eq(pageSnapshots.id, id), eq(pageSnapshots.pageId, pageId)))
    .limit(1);
  return rows[0] ?? null;
}

/** Delete one snapshot (scoped to its page). Returns false when the row
 *  does not exist for that page. */
export async function deletePageSnapshot(id: number, pageId: number): Promise<boolean> {
  const result = await db
    .delete(pageSnapshots)
    .where(and(eq(pageSnapshots.id, id), eq(pageSnapshots.pageId, pageId)))
    .returning({ id: pageSnapshots.id });
  return result.length > 0;
}

/** Capture the page's current content state into a new snapshot row and
 *  prune beyond MAX_SNAPSHOTS_PER_PAGE (newest kept). Returns the new
 *  snapshot id. Throws when the page does not exist (caller gates access
 *  first; a missing page here is a programming error, not user input). */
export async function createPageSnapshot(
  pageId: number,
  opts: { reason: SnapshotReason; label?: string | null; createdBy?: number | null } = { reason: "manual" },
): Promise<number> {
  const [page, pageSections, pageBlocks, pageForms] = await Promise.all([
    db.select().from(pages).where(eq(pages.id, pageId)).limit(1),
    db.select().from(linkSections).where(eq(linkSections.pageId, pageId)),
    db.select().from(blocks).where(eq(blocks.pageId, pageId)),
    db.select().from(forms).where(eq(forms.pageId, pageId)),
  ]);
  if (!page[0]) throw new Error(`createPageSnapshot: page ${pageId} does not exist`);

  const formIds = pageForms.map((f) => f.id);
  const pageFormFields = formIds.length
    ? db.select().from(formFields).where(inArray(formFields.formId, formIds)).all()
    : [];

  const content: Record<string, unknown> = {};
  const pageRecord = page[0] as unknown as Record<string, unknown>;
  for (const column of PAGE_SNAPSHOT_CONTENT_COLUMNS) {
    content[column] = pageRecord[column] ?? null;
  }

  const payload: PageSnapshotPayload = {
    version: PAGE_SNAPSHOT_VERSION,
    capturedAt: new Date().toISOString(),
    page: content,
    sections: pageSections as unknown as Record<string, unknown>[],
    blocks: pageBlocks as unknown as Record<string, unknown>[],
    forms: pageForms as unknown as Record<string, unknown>[],
    formFields: pageFormFields as unknown as Record<string, unknown>[],
  };

  return db.transaction((tx) => {
    const inserted = tx
      .insert(pageSnapshots)
      .values({
        pageId,
        reason: opts.reason,
        label: opts.label ?? null,
        createdBy: opts.createdBy ?? null,
        payload: JSON.stringify(payload),
      })
      .returning({ id: pageSnapshots.id })
      .all();
    const id = inserted[0].id;
    // Retention: keep the newest MAX_SNAPSHOTS_PER_PAGE rows for this page.
    const keepIds = tx
      .select({ id: pageSnapshots.id })
      .from(pageSnapshots)
      .where(eq(pageSnapshots.pageId, pageId))
      .orderBy(sql`${pageSnapshots.id} DESC`)
      .limit(MAX_SNAPSHOTS_PER_PAGE)
      .all()
      .map((r) => r.id);
    tx
      .delete(pageSnapshots)
      .where(and(eq(pageSnapshots.pageId, pageId), notInArray(pageSnapshots.id, keepIds)))
      .run();
    return id;
  });
}

export type SnapshotRestoreResult =
  | { ok: true }
  | { ok: false; reason: "missing" | "corrupt" };

/**
 * Restore one snapshot of `pageId` inside a single transaction. Returns
 * a typed failure (missing row / corrupt payload) instead of throwing so
 * the action layer can map both to user-facing validation errors.
 */
export async function restorePageSnapshot(snapshotId: number, pageId: number): Promise<SnapshotRestoreResult> {
  const rows = await db
    .select({ payload: pageSnapshots.payload })
    .from(pageSnapshots)
    .where(and(eq(pageSnapshots.id, snapshotId), eq(pageSnapshots.pageId, pageId)))
    .limit(1);
  if (!rows[0]) return { ok: false, reason: "missing" };
  const payload = parsePageSnapshotPayload(rows[0].payload);
  if (!payload) return { ok: false, reason: "corrupt" };

  const payloadBlockIds = snapshotBlockIds(payload);
  const payloadSectionIds = snapshotIdsOf(payload, "sections");
  const payloadFormIds = snapshotIdsOf(payload, "forms");
  const payloadFieldIds = snapshotIdsOf(payload, "formFields");

  // redirect_slug UNIQUE pre-check: slugs claimed by OTHER pages since the
  // snapshot drop to null instead of aborting the restore (first-wins
  // within the payload for the page's own rows, matching backup restore).
  const takenElsewhere = new Set(
    db
      .select({ slug: blocks.redirectSlug })
      .from(blocks)
      .where(and(ne(blocks.pageId, pageId), isNotNull(blocks.redirectSlug)))
      .all()
      .map((r) => r.slug)
      .filter((s): s is string => s !== null),
  );
  const seenInPayload = new Set<string>();
  const restoredBlocks = payload.blocks.map((raw) => {
    const row = { ...(raw as unknown as typeof blocks.$inferInsert), pageId };
    if (typeof row.redirectSlug === "string" && row.redirectSlug !== "") {
      if (takenElsewhere.has(row.redirectSlug) || seenInPayload.has(row.redirectSlug)) {
        row.redirectSlug = null;
      } else {
        seenInPayload.add(row.redirectSlug);
      }
    } else {
      row.redirectSlug = null;
    }
    return row;
  });

  const restoredSections = payload.sections.map(
    (raw) => ({ ...(raw as unknown as typeof linkSections.$inferInsert), pageId }),
  );
  const restoredForms = payload.forms.map(
    (raw) => ({ ...(raw as unknown as typeof forms.$inferInsert), pageId }),
  );
  const restoredFields = payload.formFields.map(
    (raw) => raw as unknown as typeof formFields.$inferInsert,
  );

  db.transaction((tx) => {
    // 1. Sections upsert first — restored blocks carry section_id FKs.
    for (const section of restoredSections) {
      const sectionSet: Partial<typeof linkSections.$inferInsert> = { ...section };
      delete sectionSet.id;
      tx.insert(linkSections).values(section).onConflictDoUpdate({ target: linkSections.id, set: sectionSet }).run();
    }

    // 2. Remove blocks created after the snapshot (extra rows).
    if (payloadBlockIds.length > 0) {
      tx.delete(blocks).where(
        and(eq(blocks.pageId, pageId), notInArray(blocks.id, payloadBlockIds)),
      ).run();
    } else {
      tx.delete(blocks).where(eq(blocks.pageId, pageId)).run();
    }

    // 3. Upsert payload blocks — id-preserving, so analytics_clicks,
    //    link_tags and cta_slug_map rows for surviving blocks stay put
    //    (no cascade). clicks_count keeps its CURRENT value on conflict:
    //    content rolls back, the live counter (backed by intact rows)
    //    does not. Resurrected blocks take the snapshotted counter.
    for (const row of restoredBlocks) {
      const blockSet: Partial<typeof blocks.$inferInsert> = { ...row };
      delete blockSet.id;
      // clicks_count stays at its CURRENT value on conflict (live counter,
      // backed by intact analytics rows); the insert value applies when the
      // block is being resurrected.
      tx.insert(blocks).values(row).onConflictDoUpdate({
        target: blocks.id,
        set: { ...blockSet, clicksCount: sql`clicks_count` },
      }).run();
    }

    // 4. Remove sections created after the snapshot (kept blocks never
    //    reference them — the payload was captured consistently, and the
    //    extra header blocks already went with step 2).
    if (payloadSectionIds.length > 0) {
      tx.delete(linkSections).where(
        and(eq(linkSections.pageId, pageId), notInArray(linkSections.id, payloadSectionIds)),
      ).run();
    } else {
      tx.delete(linkSections).where(eq(linkSections.pageId, pageId)).run();
    }

    // 5. Forms engine: forms removed since the snapshot go first (their
    //    fields and submissions cascade — content removal), then payload
    //    rows upsert, then fields added after the snapshot to KEPT forms
    //    drop (id not in payload, form id in payload).
    if (payloadFormIds.length > 0) {
      tx.delete(forms).where(
        and(eq(forms.pageId, pageId), notInArray(forms.id, payloadFormIds)),
      ).run();
    } else {
      tx.delete(forms).where(eq(forms.pageId, pageId)).run();
    }
    for (const row of restoredForms) {
      const formSet: Partial<typeof forms.$inferInsert> = { ...row };
      delete formSet.id;
      tx.insert(forms).values(row).onConflictDoUpdate({ target: forms.id, set: formSet }).run();
    }
    if (payloadFormIds.length > 0) {
      if (payloadFieldIds.length > 0) {
        tx.delete(formFields).where(
          and(
            inArray(formFields.formId, payloadFormIds),
            notInArray(formFields.id, payloadFieldIds),
          ),
        ).run();
      } else {
        tx.delete(formFields).where(inArray(formFields.formId, payloadFormIds)).run();
      }
    }
    for (const row of restoredFields) {
      const fieldSet: Partial<typeof formFields.$inferInsert> = { ...row };
      delete fieldSet.id;
      tx.insert(formFields).values(row).onConflictDoUpdate({ target: formFields.id, set: fieldSet }).run();
    }

    // 6. Page content columns roll back (never slug/ownership/isDefault/
    //    orderIndex/createdAt/domainScope — see PAGE_SNAPSHOT_CONTENT_COLUMNS).
    const pageSet: Record<string, unknown> = {};
    for (const column of PAGE_SNAPSHOT_CONTENT_COLUMNS) {
      const value = payload.page[column];
      if (value !== undefined) pageSet[column] = value;
    }
    if (Object.keys(pageSet).length > 0) {
      tx.update(pages).set(pageSet).where(eq(pages.id, pageId)).run();
    }

    // 7. Dual-write invariant: forms rows are canonical for placement —
    //    re-derive the form blocks' (section, order, zone) from them,
    //    healing any drift the snapshot preserved (same statement shape
    //    as the backup restore's re-sync).
    tx.run(sql`
      UPDATE blocks SET
        section_id = (SELECT f.section_id FROM forms f WHERE json_extract(blocks.content_json, '$.formId') = f.id),
        order_index = COALESCE((SELECT f.order_index FROM forms f WHERE json_extract(blocks.content_json, '$.formId') = f.id), blocks.order_index),
        zone = CASE
          WHEN (SELECT f.placement FROM forms f WHERE json_extract(blocks.content_json, '$.formId') = f.id) = 'footer' THEN 'footer'
          ELSE 'flow'
        END
      WHERE type IN ('intake_form', 'subscribe_form')
        AND page_id = ${pageId}
        AND EXISTS (SELECT 1 FROM forms f WHERE json_extract(blocks.content_json, '$.formId') = f.id)
    `);
  });

  return { ok: true };
}
