"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isAllowedLinkUrl } from "@/lib/link-url";
import { getSession } from "@/lib/auth";
import { demoGuard } from "@/lib/demo-guard";
import { ActionResult, forbiddenError, unauthorizedError, validationError } from "@/lib/errors";
import { requireInstanceAdminOrThrow } from "@/server/access";
import {
  createShortLink,
  deleteShortLink,
  isShortSlugTaken,
  validateShortSlug,
} from "@/server/queries/short-links";

/**
 * Shortener actions (roadmap "Next").
 *
 * Creation is gated to instance admins (the shortener mints public
 * /s/<slug> URLs on the instance's domain — a member-level surface would
 * let tenants mint links on someone else's brand). Deletion likewise.
 */

const urlField = z
  .string()
  .min(1)
  .max(800)
  .refine((v) => isAllowedLinkUrl("url", v), { message: "Target must be an http(s) URL" });

const createSchema = z.object({
  slug: z.string().min(1).max(80),
  url: urlField,
  title: z.string().max(120).optional(),
  channel: z.string().max(60).optional(),
});

export async function createShortLinkAction(
  formData: FormData,
): Promise<ActionResult<{ id: number; slug: string }>> {
  const demoBlock = demoGuard();
  if (demoBlock) return demoBlock;
  try {
    await requireInstanceAdminOrThrow();
  } catch {
    return forbiddenError("Only instance admins can manage short links");
  }
  const session = await getSession();
  if (!session) return unauthorizedError();

  let slug: string;
  let url: string;
  let title: string;
  let channel: string;
  try {
    const parsed = createSchema.parse({
      slug: String(formData.get("slug") ?? "").trim(),
      url: String(formData.get("url") ?? "").trim(),
      title: String(formData.get("title") ?? "").trim() || undefined,
      channel: String(formData.get("channel") ?? "").trim() || undefined,
    });
    slug = parsed.slug;
    url = parsed.url;
    title = parsed.title ?? "";
    channel = parsed.channel ?? "";
  } catch (err) {
    return validationError(
      err instanceof z.ZodError ? err.issues[0]?.message ?? "Invalid input" : "Invalid input",
    );
  }

  const validated = validateShortSlug(slug);
  if (!validated.ok) return validationError(validated.error);
  slug = validated.slug;
  if (await isShortSlugTaken(slug)) {
    return validationError("That slug is already taken");
  }

  const row = await createShortLink({ slug, url, title, channel });
  revalidatePath("/shortener");
  return { success: true, id: row.id, slug: row.slug };
}

const deleteSchema = z.object({ id: z.number().int().positive() });

export async function deleteShortLinkAction(
  formData: FormData,
): Promise<ActionResult> {
  const demoBlock = demoGuard();
  if (demoBlock) return demoBlock;
  try {
    await requireInstanceAdminOrThrow();
  } catch {
    return forbiddenError("Only instance admins can manage short links");
  }
  const session = await getSession();
  if (!session) return unauthorizedError();

  let id: number;
  try {
    id = deleteSchema.parse({ id: Number(formData.get("id")) }).id;
  } catch {
    return validationError("Invalid short link");
  }

  const ok = await deleteShortLink(id);
  if (!ok) return validationError("Short link not found");
  revalidatePath("/shortener");
  return { success: true };
}
