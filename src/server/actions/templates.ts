"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createPageAction } from "@/server/actions/pages";
import { seedPageTemplate } from "@/server/page-templates";
import {
  type ActionResult,
  logError,
} from "@/lib/errors";

/**
 * Create a page from a gallery template (ROADMAP #15).
 *
 * Page creation DELEGATES to createPageAction so every gate stays in one
 * place: demoGuard, session, capabilities, the 2B pagesLimit, slug
 * validation + uniqueness, owner binding, its revalidations. This wrapper
 * then seeds the chosen template's sections + links onto the fresh page.
 *
 * templateId contract: present + non-empty = seed that template; absent or
 * empty = behave EXACTLY like a blank createPageAction call (the gallery
 * always submits the field, "Blank" sends "").
 *
 * Seed failure contract: the page creation already succeeded, so the result
 * stays success:true with the pageId (the operator lands on a usable, if
 * partially seeded, page) and the failure is logged. The template registry
 * is static data and the seams are local SQLite inserts, so this path is
 * not expected in practice.
 */
const templateIdSchema = z.string().max(40);

export async function applyTemplateAction(
  formData: FormData,
): Promise<ActionResult<{ pageId: number }>> {
  const parsedTemplate = templateIdSchema.safeParse(
    formData.get("templateId"),
  );
  const templateId =
    parsedTemplate.success && parsedTemplate.data.trim().length > 0
      ? parsedTemplate.data.trim()
      : null;

  const created = await createPageAction(formData);
  if (!created.success) return created;

  if (templateId !== null) {
    try {
      await seedPageTemplate(templateId, created.pageId);
    } catch (err) {
      logError("applyTemplateAction", err, {
        templateId,
        pageId: created.pageId,
      });
    }
    revalidatePath("/links");
    revalidatePath("/dashboard");
    revalidatePath("/");
  }

  return created;
}
