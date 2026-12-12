"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth";
import { requireInstanceAdmin } from "@/server/access";
import { demoGuard } from "@/lib/demo-guard";
import { z } from "zod";
import { getLink } from "@/server/queries";
import {
  checkLink,
  performGuardianCheckNow,
} from "@/server/guardian-scheduler";
import { GUARDIAN_SCHEDULES, GUARDIAN_SETTING_KEYS } from "@/lib/guardian-schedule";
import { updateSetting } from "@/server/queries";
import {
  type ActionResult,
  validationError,
  unauthorizedError,
  notFoundError,
  forbiddenError,
  ErrorCode,
  logError,
} from "@/lib/errors";
import { getCapabilitiesForUser } from "@/server/queries";
import { canEditPage } from "@/lib/ownership";
import { getPageById } from "@/server/queries";

const scheduleSchema = z.enum(GUARDIAN_SCHEDULES);

/** Fresh per-link guardian facts returned to the dialog after a check. */
export interface GuardianCheckInfo {
  /** DB text column — kept as string|null (matches LinkRow.healthStatus). */
  healthStatus: string | null;
  healthCheckedAt: string | null;
  healthChanged: boolean;
  certExpiresAt: string | null;
  guardianSnapshot: string | null;
  guardianPrevSnapshot: string | null;
}

/**
 * Link-guardian actions (v1.7 wave 1).
 *
 * - saveGuardianSettings: settings-card autosave (schedule off/daily/weekly).
 * - runGuardianNow: the card's "check all links now" button.
 * - checkLinkNow: per-link "Check now" from the link dialog — page-ownership
 *   gated like every link mutation (the check WRITES the link's health row).
 */

export async function saveGuardianSettings(
  formData: FormData,
): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  // Instance-level setting — the role ROW decides, same as backups.
  const denied = await requireInstanceAdmin();
  if (denied) return denied;

  const parsed = scheduleSchema.safeParse(String(formData.get("guardianSchedule") ?? ""));
  if (!parsed.success) {
    return validationError("Invalid guardian schedule");
  }
  await updateSetting(GUARDIAN_SETTING_KEYS.schedule, parsed.data);
  revalidatePath("/settings");
  return { success: true };
}

export async function runGuardianNow(): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const denied = await requireInstanceAdmin();
  if (denied) return denied;

  try {
    const res = await performGuardianCheckNow();
    if (!res.ok) {
      return {
        success: false,
        error: "Another check is already running.",
        errorCode: ErrorCode.VALIDATION,
      };
    }
    revalidatePath("/links");
    revalidatePath("/settings");
    return { success: true };
  } catch (err) {
    logError("runGuardianNow", err);
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    };
  }
}

export async function checkLinkNow(id: number): Promise<ActionResult<GuardianCheckInfo>> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return unauthorizedError();

  const link = await getLink(id);
  if (!link) return notFoundError("Link not found");

  // The check writes this link's health row — gate at the PAGE level,
  // exactly like updateLink (the session-check-is-not-a-gate rule).
  const page = await getPageById(link.pageId);
  if (!page) return notFoundError("Page not found");
  const { caps } = await getCapabilitiesForUser(session.userId);
  if (!canEditPage(caps, session, page)) {
    return forbiddenError("You do not have access to this page");
  }

  try {
    const outcome = await checkLink(link);
    revalidatePath("/links");
    revalidatePath("/");
    // checkLink never throws; a null outcome means the link was not
    // checkable (non-http URL) — surface that as a validation error.
    if (outcome === null) {
      return validationError(
        "This link cannot be checked (no http(s) destination).",
      ) as ActionResult<GuardianCheckInfo>;
    }
    // Fresh facts for the dialog panel (it renders them without waiting
    // for the router refresh). Intersection shape: data at TOP level.
    const fresh = await getLink(id);
    return {
      success: true,
      healthStatus: fresh?.healthStatus ?? outcome.health ?? null,
      healthCheckedAt: fresh?.healthCheckedAt ?? null,
      healthChanged: fresh?.healthChanged ?? outcome.changed,
      certExpiresAt: fresh?.certExpiresAt ?? null,
      guardianSnapshot: fresh?.guardianSnapshot ?? null,
      guardianPrevSnapshot: fresh?.guardianPrevSnapshot ?? null,
    } as ActionResult<GuardianCheckInfo>;
  } catch (err) {
    logError("checkLinkNow", err, { id });
    return {
      success: false,
      error: "Something went wrong. Please try again.",
      errorCode: ErrorCode.INTERNAL,
    } as ActionResult<GuardianCheckInfo>;
  }
}

