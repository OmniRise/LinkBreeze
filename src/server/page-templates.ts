import { createLink, createSection } from "@/server/queries";
import {
  getPageTemplate,
  type PageTemplate,
} from "@/lib/page-templates";

/**
 * Seed a page template onto an existing page (ROADMAP #15).
 *
 * Rides the canonical block-system seams — createSection (link_sections row
 * + section_header block, one transaction) and createLink (link-family block
 * with full content_json defaults, /go CTA map sync). Seeded rows are plain
 * editable blocks: reorder, edit, delete all keep working.
 *
 * NOT exported from a "use server" file on purpose: seeding must stay
 * unreachable from the network. Callers are the gated server action
 * (new page from template) and the instance-admin-gated onboarding API
 * (wizard step applying to the default page).
 *
 * Sequential inserts, no wrapping transaction: the driver is a synchronous
 * local SQLite connection and each seam maintains its own invariants. A
 * mid-seed failure leaves partial content on the page (visible, editable,
 * deletable) — callers log and report; the page itself is untouched.
 */
export async function seedPageTemplate(
  templateId: string,
  pageId: number,
): Promise<{ sections: number; links: number }> {
  const template: PageTemplate | null = getPageTemplate(templateId);
  if (!template) {
    throw new Error(`Unknown page template: ${templateId}`);
  }

  let linkCount = 0;
  for (const section of template.sections) {
    const created = await createSection({
      pageId,
      title: section.title,
      icon: section.icon ?? null,
    });
    for (const link of section.links) {
      await createLink({
        pageId,
        sectionId: created.id,
        type: "url",
        title: link.title,
        url: link.url,
        description: link.description ?? null,
        isHighlighted: link.isHighlighted ?? false,
        cardStyle: "compact",
      });
      linkCount += 1;
    }
  }

  return { sections: template.sections.length, links: linkCount };
}
