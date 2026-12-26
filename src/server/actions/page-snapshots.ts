"use server";

import { revalidatePath } from "next/cache";

import { demoGuard } from "@/lib/demo-guard";
import { getSession } from "@/lib/auth";
import { canEditPage } from "@/lib/ownership";
import { MAX_SNAPSHOT_LABEL_LENGTH } from "@/lib/page-snapshot";
import {
  type ActionError,
  type ActionResult,
  forbiddenError,
  notFoundError,
  unauthorizedError,
  validationError,
} from "@/lib/errors";
import { SNAPSHOT_REASONS, type SnapshotReason } from "@/lib/page-snapshot";
import { getCapabilitiesForUser, getPageById } from "@/server/queries";
import { rebuildCtaSlugMap } from "@/server/cta-slug-map";
import {
  createPageSnapshot,
  deletePageSnapshot,
  restorePageSnapshot,
} from "@/server/queries/page-snapshots";

/**
 * Page versioning actions (v2 arc). PAGE-level gates, never session-level:
 * every action resolves the page first and checks canEditPage on the
 * actor's role capabilities (same contract as the link actions), so
 * members can manage their own page's history and never anyone else's.
 * Mutations are demoGuard-blocked like every mutating action.
 */

/** Resolve a page id from FormData and assert the session may edit it.
 *  Returns the page id, or an error ActionResult the caller returns. */
async function assertSnapshotPageAccess(
  formData: FormData,
): Promise<{ pageId: number; userId: number } | ActionError> {
  const session = await getSession();
  if (!session) return unauthorizedError();

  const pageId = Number(formData.get("pageId"));
  if (!Number.isInteger(pageId) || pageId <= 0) {
    return validationError("Missing page id");
  }
  const page = await getPageById(pageId);
  // Not-found (not forbidden) for a missing page — no id enumeration.
  if (!page) return notFoundError("Page not found");
  const { caps } = await getCapabilitiesForUser(session.userId);
  if (!canEditPage(caps, session, page)) {
    return forbiddenError("You do not have access to this page");
  }
  return { pageId, userId: session.userId };
}

/**
 * Save a version of the page's current content ("Save version now" in
 * the history sheet, and the shared entry point future automatic hooks
 * wrap). The label is optional, trimmed, length-capped.
 */
export async function savePageSnapshot(formData: FormData): Promise<ActionResult<{ id: number }>> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const access = await assertSnapshotPageAccess(formData);
  if (!isPageAccess(access)) return access;

  const rawLabel = formData.has("label") ? String(formData.get("label") ?? "").trim() : "";
  if (rawLabel.length > MAX_SNAPSHOT_LABEL_LENGTH) {
    return validationError(`Label must be at most ${MAX_SNAPSHOT_LABEL_LENGTH} characters`);
  }

  // Reason: "manual" by default; the inline editor's first-mutation hook
  // sends "auto". Unknown values are a validation error, not a silent write.
  const rawReason = formData.has("reason") ? String(formData.get("reason")) : "manual";
  if (!(SNAPSHOT_REASONS as readonly string[]).includes(rawReason)) {
    return validationError("Invalid snapshot reason");
  }
  const reason = rawReason as SnapshotReason;

  try {
    const id = await createPageSnapshot(access.pageId, {
      reason,
      label: rawLabel || null,
      createdBy: access.userId,
    });
    revalidatePath("/links");
    return { success: true, id };
  } catch {
    return validationError("Couldn't save the version");
  }
}

/**
 * One-click restore. The CURRENT state is snapshotted first (reason
 * pre_restore), so a restore is itself undoable from the same list;
 * then the snapshot applies transactionally and the /go slug map is
 * rebuilt (slug claims may have shifted with the restored rows).
 */
export async function restorePageSnapshotAction(formData: FormData): Promise<ActionResult<{ id?: number }>> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const access = await assertSnapshotPageAccess(formData);
  if (!isPageAccess(access)) return access;

  const id = Number(formData.get("id"));
  if (!Number.isInteger(id) || id <= 0) {
    return validationError("Missing snapshot id");
  }

  // Undo point BEFORE anything changes (failure-tolerant: a failed
  // auto-save never blocks the restore itself — the instance backup
  // remains the outer safety net).
  let preRestoreId: number | null = null;
  try {
    preRestoreId = await createPageSnapshot(access.pageId, {
      reason: "pre_restore",
      label: null,
      createdBy: access.userId,
    });
  } catch {
    preRestoreId = null;
  }

  const result = await restorePageSnapshot(id, access.pageId);
  if (!result.ok) {
    return validationError(result.reason === "corrupt" ? "This version's data is damaged and can't be restored" : "Version not found");
  }

  await rebuildCtaSlugMap();
  revalidatePath("/links");
  revalidatePath("/", "layout");
  return { success: true, id: preRestoreId ?? undefined };
}

/** Delete one version from the history list. */
export async function deletePageSnapshotAction(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const access = await assertSnapshotPageAccess(formData);
  if (!isPageAccess(access)) return access;

  const id = Number(formData.get("id"));
  if (!Number.isInteger(id) || id <= 0) {
    return validationError("Missing snapshot id");
  }

  const deleted = await deletePageSnapshot(id, access.pageId);
  if (!deleted) return validationError("Version not found");

  revalidatePath("/links");
  return { success: true };
}

/** Type guard distinguishing the access result from an error ActionResult. */
function isPageAccess(value: { pageId: number; userId: number } | ActionError): value is { pageId: number; userId: number } {
  return (value as { pageId?: number }).pageId !== undefined;
}
