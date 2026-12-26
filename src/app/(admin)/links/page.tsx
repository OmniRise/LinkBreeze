import {
  getAllLinks,
  getAllPages,
  getDefaultPage,
  getSectionsByPage,
  getThemeById,
  getActiveTheme,
} from "@/server/queries";
import { getTagsForLinks } from "@/server/queries/tags";
import { getSavedFilters } from "@/server/queries/saved-filters";
import { listPageSnapshots } from "@/server/queries/page-snapshots";
import { parseSavedFilterQuery } from "@/lib/link-tags";
import { getSession } from "@/lib/auth";
import { getFormsForPageWithFields } from "@/server/queries/forms";
import { getSubmissionCount } from "@/server/queries/forms";
import { LinksManager } from "./links-manager";

export const dynamic = "force-dynamic";

export default async function LinksPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: pageParam } = await searchParams;

  // Resolve active page from ?page= query param, default page, or first page.
  const [allPages, defaultPage] = await Promise.all([
    getAllPages(),
    getDefaultPage(),
  ]);
  let activePage = defaultPage;
  if (pageParam) {
    const found = allPages.find((p) => p.id === Number(pageParam));
    if (found) activePage = found;
  }

  // The add/edit link sheet renders a live card preview with the page's REAL
  // theme — same resolution order as the public page: page themeId → global
  // active theme.
  const [links, sections, pageTheme] = await Promise.all([
    getAllLinks(activePage.id),
    getSectionsByPage(activePage.id),
    activePage.themeId ? getThemeById(activePage.themeId) : getActiveTheme(),
  ]);

  // #125: flow-placement forms render as draggable rows between the links.
  const formsWithFields = await getFormsForPageWithFields(activePage.id);
  const flowForms = formsWithFields.filter((f) => f.form.placement !== "footer");
  const forms = await Promise.all(
    flowForms.map(async ({ form }) => ({
      id: form.id,
      title: form.title,
      sectionId: form.sectionId,
      orderIndex: form.orderIndex,
      submissionCount: await getSubmissionCount(form.id),
    })),
  );

  // v1.7 link tags: one map for the chip filter row + the dialog's editor.
  const tagsMap = await getTagsForLinks(links.map((l) => l.id));
  const tagsByLink: Record<string, string[]> = {};
  for (const [linkId, tags] of tagsMap) tagsByLink[String(linkId)] = tags;

  // v1.7 saved filters: PRIVATE per admin account — only the session
  // user's rows are read, and their query JSON degrades safely.
  const session = await getSession();
  const savedFilters = session
    ? (await getSavedFilters(session.userId)).map((row) => ({
        id: row.id,
        name: row.name,
        tags: parseSavedFilterQuery(row.query).tags,
      }))
    : [];

  // Page versioning: the active page's snapshot metadata for the history
  // sheet (metadata only — payloads stay server-side).
  const snapshots = await listPageSnapshots(activePage.id);

  return (
    <LinksManager
      initialLinks={links}
      sections={sections}
      forms={forms}
      tagsByLink={tagsByLink}
      savedFilters={savedFilters}
      snapshots={snapshots}
      pageId={activePage.id}
      pageTheme={pageTheme}
      pageSlug={activePage.slug}
      pageFooterText={activePage.footerText}
    />
  );
}
