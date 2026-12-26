"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth";
import { demoGuard } from "@/lib/demo-guard";
import { canEditPage } from "@/lib/ownership";
import { ActionResult, forbiddenError, unauthorizedError, validationError } from "@/lib/errors";
import {
  getCapabilitiesForUser,
  getLink,
  getPageById,
} from "@/server/queries";
import { applySmartOrderingMode, setLinkRankMode } from "@/server/smart-order-scheduler";
import { parseSmartOrderMode, type LinkRankMode } from "@/lib/smart-order";

/**
 * Smart ordering actions (roadmap "Next").
 *
 * Same gate shape as the link actions: session required, demo blocked,
 * page-ownership via canEditPage. The links toolbar toggle and the per-row
 * pin buttons both land here.
 */

async function requireSession(): Promise<
  { userId: number; role?: string } | ActionResult
> {
  const session = await getSession();
  if (!session) return unauthorizedError();
  return session;
}

/** Page-ownership gate shared by both actions (mirrors links.ts). */
async function assertPageAccess(
  session: { userId: number; role?: string },
  pageId: number,
): Promise<ActionResult | null> {
  const page = await getPageById(pageId);
  if (!page) return forbiddenError("Page not found");
  const { caps } = await getCapabilitiesForUser(session.userId);
  if (!canEditPage(caps, session, page)) {
    return forbiddenError("You do not have access to this page");
  }
  return null;
}

export async function setSmartOrdering(formData: FormData): Promise<ActionResult> {
  const demoBlock = demoGuard();
  if (demoBlock) return demoBlock;
  const session = await requireSession();
  if ("success" in session) return session;

  const pageId = Number(formData.get("pageId"));
  const mode = parseSmartOrderMode(String(formData.get("mode") ?? ""));
  if (!Number.isFinite(pageId) || pageId <= 0) {
    return validationError("A valid page is required");
  }
  const requested = String(formData.get("mode") ?? "");
  if (requested && requested !== mode) {
    return validationError("Unknown smart ordering mode");
  }

  const gate = await assertPageAccess(session, pageId);
  if (gate) return gate;

  await applySmartOrderingMode(pageId, mode);
  revalidatePath("/links");
  const slug = (await getPageById(pageId))?.slug;
  if (slug) revalidatePath(`/${slug}`);
  return { success: true };
}

export async function setLinkPinned(formData: FormData): Promise<ActionResult> {
  const demoBlock = demoGuard();
  if (demoBlock) return demoBlock;
  const session = await requireSession();
  if ("success" in session) return session;

  const linkId = Number(formData.get("linkId"));
  if (!Number.isFinite(linkId) || linkId <= 0) {
    return validationError("A valid link is required");
  }
  const pinned = String(formData.get("pinned")) === "true";
  const rankMode: LinkRankMode = pinned ? "pinned" : "auto";

  const link = await getLink(linkId);
  if (!link) return forbiddenError("Link not found");
  const gate = await assertPageAccess(session, link.pageId);
  if (gate) return gate;

  await setLinkRankMode(linkId, rankMode);
  revalidatePath("/links");
  return { success: true };
}
