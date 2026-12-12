"use server";

import { revalidatePath } from "next/cache";

import { demoGuard } from "@/lib/demo-guard";
import { getSession } from "@/lib/auth";
import { MAX_SAVED_FILTERS, MAX_TAG_LENGTH, normalizeTags } from "@/lib/link-tags";
import {
  type ActionResult,
  unauthorizedError,
  validationError,
} from "@/lib/errors";
import {
  countSavedFilters,
  createSavedFilter,
  deleteSavedFilter,
} from "@/server/queries/saved-filters";

const MAX_NAME_LENGTH = 80;

/**
 * Save the links page's CURRENT filter selection (v1.7: the tag-chip
 * selection; the query shape gains fields if more filters land on the page).
 * PRIVATE per admin account — rows are keyed by the session user and never
 * shared. The one-click toolbar affordance derives the name from the
 * selection; the server validates it like any user input.
 */
export async function saveCurrentFilter(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return unauthorizedError();

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return validationError("Filter name is required");
  if (name.length > MAX_NAME_LENGTH) {
    return validationError(`Filter name must be at most ${MAX_NAME_LENGTH} characters`);
  }

  // The query payload: canonical tag list. A malformed payload is a
  // validation error, not a silent empty filter.
  let tags: string[];
  try {
    const parsed: unknown = JSON.parse(String(formData.get("query") ?? "null"));
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { tags?: unknown }).tags)) {
      return validationError("Filter query must be a JSON object with a tags array");
    }
    tags = normalizeTags((parsed as { tags: unknown[] }).tags);
    if (tags.some((t) => t.length > MAX_TAG_LENGTH)) {
      return validationError(`Tags must be at most ${MAX_TAG_LENGTH} characters`);
    }
  } catch {
    return validationError("Filter query must be valid JSON");
  }

  if ((await countSavedFilters(session.userId)) >= MAX_SAVED_FILTERS) {
    return validationError(`You can save up to ${MAX_SAVED_FILTERS} filters`);
  }

  try {
    await createSavedFilter(session.userId, name, JSON.stringify({ tags } satisfies { tags: string[] }));
    revalidatePath("/links");
    return { success: true };
  } catch {
    return validationError("Couldn't save the filter");
  }
}

/**
 * Delete one of THIS account's saved filters. The ownership check lives in
 * the query (WHERE id AND user_id), so another account's row id simply
 * reports not-found instead of deleting.
 */
export async function deleteSavedFilterAction(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return unauthorizedError();

  const idStr = formData.get("id");
  const id = Number(idStr);
  if (!idStr || !Number.isInteger(id) || id <= 0) {
    return validationError("Missing filter id");
  }

  const deleted = await deleteSavedFilter(id, session.userId);
  if (!deleted) return validationError("Saved filter not found");

  revalidatePath("/links");
  return { success: true };
}
