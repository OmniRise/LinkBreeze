"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { blocks } from "@/db/schema";
import { getSession } from "@/lib/auth";
import { demoGuard } from "@/lib/demo-guard";
import { canEditPage } from "@/lib/ownership";
import {
  ActionResult,
  ActionError,
  forbiddenError,
  unauthorizedError,
  validationError,
} from "@/lib/errors";
import {
  getCapabilitiesForUser,
  getPageById,
} from "@/server/queries";
import { getTagsForLinks, setLinkTags } from "@/server/queries/tags";
import { LINK_FAMILY_BLOCK_TYPES } from "@/server/blocks";
import { appendUTM, stripUTM, type UTMParams } from "@/lib/utm";

/**
 * Bulk link operations (roadmap "Next"): multi-select pause, schedule, tag,
 * move between pages, and UTM updates in one action.
 *
 * Gate model mirrors the single-link actions: session required, demo blocked,
 * and EVERY selected link must resolve to a page the caller can edit — one
 * forbidden id rejects the whole batch (no partial application surprises).
 */

const idsSchema = z.array(z.number().int().positive()).min(1).max(100);

/** Resolve + gate the id batch. Returns the verified link ids or an error. */
async function gateIds(
  session: { userId: number; role?: string },
  ids: number[],
): Promise<number[] | ActionError> {
  const unique = [...new Set(ids)];
  const rows = await db
    .select({ id: blocks.id, pageId: blocks.pageId })
    .from(blocks)
    .where(
      and(
        inArray(blocks.id, unique),
        inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
      ),
    );
  if (rows.length !== unique.length) {
    return validationError("Some selected links no longer exist");
  }
  const byPage = new Map<number, number[]>();
  for (const row of rows) {
    const list = byPage.get(row.pageId) ?? [];
    list.push(row.id);
    byPage.set(row.pageId, list);
  }
  const { caps } = await getCapabilitiesForUser(session.userId);
  for (const [pageId] of byPage) {
    const page = await getPageById(pageId);
    if (!page) return forbiddenError("Page not found");
    if (!canEditPage(caps, session, page)) {
      return forbiddenError("You do not have access to all selected links");
    }
  }
  return unique;
}

function isActionError(v: unknown): v is ActionError {
  return typeof v === "object" && v !== null && "success" in v && (v as { success: unknown }).success === false;
}

function revalidateLinks(): void {
  revalidatePath("/links");
}

// ─── pause / resume ──────────────────────────────────────────────────────────

const activeSchema = z.object({
  ids: idsSchema,
  active: z.boolean(),
});

export async function bulkSetLinkActive(formData: FormData): Promise<ActionResult<{ updated: number }>> {
  const demoBlock = demoGuard();
  if (demoBlock) return demoBlock;
  const session = await getSession();
  if (!session) return unauthorizedError();

  let ids: number[];
  let active: boolean;
  try {
    const parsed = activeSchema.parse({
      ids: JSON.parse(String(formData.get("ids") ?? "[]")),
      active: String(formData.get("active")) === "true",
    });
    ids = parsed.ids;
    active = parsed.active;
  } catch {
    return validationError("Invalid bulk selection");
  }

  const gated = await gateIds(session, ids);
  if (isActionError(gated)) return gated;

  db.update(blocks)
    .set({ isActive: active })
    .where(inArray(blocks.id, gated))
    .returning({ id: blocks.id })
    .all();
  revalidateLinks();
  return { success: true, updated: gated.length };
}

// ─── schedule ────────────────────────────────────────────────────────────────

const scheduleSchema = z
  .object({
    ids: idsSchema,
    start: z.string().datetime({ offset: true }).nullable(),
    end: z.string().datetime({ offset: true }).nullable(),
  })
  .refine(
    (v) =>
      !(v.start && v.end) || Date.parse(v.start) <= Date.parse(v.end),
    { message: "Schedule end must be after its start" },
  );

export async function bulkSetSchedule(formData: FormData): Promise<ActionResult<{ updated: number }>> {
  const demoBlock = demoGuard();
  if (demoBlock) return demoBlock;
  const session = await getSession();
  if (!session) return unauthorizedError();

  let start: string | null;
  let end: string | null;
  let ids: number[];
  try {
    const parsed = scheduleSchema.parse({
      ids: JSON.parse(String(formData.get("ids") ?? "[]")),
      start: String(formData.get("start") || "") || null,
      end: String(formData.get("end") || "") || null,
    });
    ids = parsed.ids;
    start = parsed.start;
    end = parsed.end;
  } catch (err) {
    return validationError(
      err instanceof z.ZodError
        ? err.issues[0]?.message ?? "Invalid schedule"
        : "Invalid schedule",
    );
  }

  const gated = await gateIds(session, ids);
  if (isActionError(gated)) return gated;

  db.update(blocks)
    .set({ scheduleStart: start, scheduleEnd: end })
    .where(inArray(blocks.id, gated))
    .returning({ id: blocks.id })
    .all();
  revalidateLinks();
  return { success: true, updated: gated.length };
}

// ─── tags ────────────────────────────────────────────────────────────────────

const tagSchema = z.object({
  ids: idsSchema,
  tags: z.array(z.string().min(1).max(40)).max(20),
  mode: z.enum(["add", "remove", "replace"]),
});

export async function bulkSetTags(formData: FormData): Promise<ActionResult<{ updated: number }>> {
  const demoBlock = demoGuard();
  if (demoBlock) return demoBlock;
  const session = await getSession();
  if (!session) return unauthorizedError();

  let ids: number[];
  let tags: string[];
  let mode: "add" | "remove" | "replace";
  try {
    const parsed = tagSchema.parse({
      ids: JSON.parse(String(formData.get("ids") ?? "[]")),
      tags: JSON.parse(String(formData.get("tags") ?? "[]")),
      mode: String(formData.get("mode") ?? "add"),
    });
    ids = parsed.ids;
    tags = parsed.tags;
    mode = parsed.mode;
  } catch {
    return validationError("Invalid tag selection");
  }

  const gated = await gateIds(session, ids);
  if (isActionError(gated)) return gated;

  for (const id of gated) {
    if (mode === "replace") {
      await setLinkTags(id, tags);
      continue;
    }
    const current = (await getTagsForLinks([id])).get(id) ?? [];
    const set = new Set(current);
    if (mode === "add") for (const t of tags) set.add(t);
    else for (const t of tags) set.delete(t);
    await setLinkTags(id, [...set]);
  }
  revalidateLinks();
  return { success: true, updated: gated.length };
}

// ─── move between pages ──────────────────────────────────────────────────────

const moveSchema = z.object({
  ids: idsSchema,
  targetPageId: z.number().int().positive(),
});

export async function bulkMoveLinks(formData: FormData): Promise<ActionResult<{ updated: number }>> {
  const demoBlock = demoGuard();
  if (demoBlock) return demoBlock;
  const session = await getSession();
  if (!session) return unauthorizedError();

  let ids: number[];
  let targetPageId: number;
  try {
    const parsed = moveSchema.parse({
      ids: JSON.parse(String(formData.get("ids") ?? "[]")),
      targetPageId: Number(formData.get("targetPageId")),
    });
    ids = parsed.ids;
    targetPageId = parsed.targetPageId;
  } catch {
    return validationError("Invalid move selection");
  }

  const gated = await gateIds(session, ids);
  if (isActionError(gated)) return gated;

  // The target page needs edit access too (it may belong to someone else).
  const targetGate: ActionError | null = await (async () => {
    const page = await getPageById(targetPageId);
    if (!page) return forbiddenError("Target page not found");
    const { caps } = await getCapabilitiesForUser(session.userId);
    if (!canEditPage(caps, session, page)) {
      return forbiddenError("You do not have access to the target page");
    }
    return null;
  })();
  if (targetGate) return targetGate;

  // Append at the end of the target page's top-level flow.
  const maxRow = db
    .select({ m: sql<number>`max(${blocks.orderIndex})` })
    .from(blocks)
    .where(
      and(
        eq(blocks.pageId, targetPageId),
        inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
        isNull(blocks.sectionId),
      ),
    )
    .get();
  let nextOrder = (maxRow?.m ?? -1) + 1;

  db.transaction((tx) => {
    for (const id of gated) {
      // Section membership is page-scoped: moving clears it.
      const res = tx
        .update(blocks)
        .set({ pageId: targetPageId, sectionId: null, orderIndex: nextOrder })
        .where(and(eq(blocks.id, id), inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES])))
        .returning({ id: blocks.id })
        .all();
      if (res.length > 0) nextOrder += 1;
    }
  });
  revalidateLinks();
  return { success: true, updated: gated.length };
}

// ─── UTM parameters ──────────────────────────────────────────────────────────

const utmSchema = z.object({
  ids: idsSchema,
  source: z.string().max(120).optional(),
  medium: z.string().max(120).optional(),
  campaign: z.string().max(120).optional(),
  term: z.string().max(120).optional(),
  content: z.string().max(120).optional(),
});

export async function bulkSetUtm(formData: FormData): Promise<ActionResult<{ updated: number }>> {
  const demoBlock = demoGuard();
  if (demoBlock) return demoBlock;
  const session = await getSession();
  if (!session) return unauthorizedError();

  let ids: number[];
  let utm: Partial<UTMParams>;
  try {
    const parsed = utmSchema.parse({
      ids: JSON.parse(String(formData.get("ids") ?? "[]")),
      source: String(formData.get("source") || "") || undefined,
      medium: String(formData.get("medium") || "") || undefined,
      campaign: String(formData.get("campaign") || "") || undefined,
      term: String(formData.get("term") || "") || undefined,
      content: String(formData.get("content") || "") || undefined,
    });
    ids = parsed.ids;
    utm = {
      source: parsed.source ?? "",
      medium: parsed.medium ?? "",
      campaign: parsed.campaign ?? "",
      term: parsed.term ?? "",
      content: parsed.content ?? "",
    };
  } catch {
    return validationError("Invalid UTM parameters");
  }
  if (!utm.source && !utm.medium && !utm.campaign && !utm.term && !utm.content) {
    return validationError("Set at least one UTM parameter");
  }

  const gated = await gateIds(session, ids);
  if (isActionError(gated)) return gated;

  // URL links only: strip existing UTM, append the new set. Non-URL kinds
  // (mailto:, tel:, vCard, popups…) keep their stored url untouched.
  let updated = 0;
  for (const id of gated) {
    const row = db
      .select({ contentJson: blocks.contentJson })
      .from(blocks)
      .where(and(eq(blocks.id, id), inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES])))
      .get();
    if (!row) continue;
    let content: Record<string, unknown> = {};
    try {
      const parsed: unknown = row.contentJson ? JSON.parse(row.contentJson) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        content = parsed as Record<string, unknown>;
      }
    } catch {
      continue; // unreadable content: never corrupt it
    }
    const url = typeof content.url === "string" ? content.url : "";
    if (!/^https?:\/\//i.test(url) || typeof content.type !== "string" || content.type !== "url") {
      continue;
    }
    const nextUrl = appendUTM(stripUTM(url), utm);
    if (nextUrl === url) continue;
    content.url = nextUrl;
    db.update(blocks)
      .set({ contentJson: JSON.stringify(content) })
      .where(eq(blocks.id, id))
      .returning({ id: blocks.id })
      .all();
    updated += 1;
  }
  revalidateLinks();
  return { success: true, updated };
}
