import { redirect } from "next/navigation";
import {
  getAllLinks,
  getAllPages,
  getCapabilitiesForUser,
  getSectionsByPage,
  getThemeById,
  getActiveTheme,
} from "@/server/queries";
import { getSession } from "@/lib/auth";
import { resolveVisiblePage } from "@/lib/ownership";
import { LinksManager } from "./links-manager";

export const dynamic = "force-dynamic";

export default async function LinksPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: pageParam } = await searchParams;

  // #124: resolve the active page ONLY within the actor's visible pages.
  // A member passing another user's page id in ?page= falls back to their
  // own page — they can never read someone else's links here (mutations
  // were already action-gated; this closes the read path too).
  const session = await getSession();
  if (!session) redirect("/login");
  const { caps } = await getCapabilitiesForUser(session.userId);
  const activePage = resolveVisiblePage(
    await getAllPages(),
    caps,
    session.userId,
    pageParam,
  );
  // LinksManager needs a concrete page; nobody (member or admin) has one —
  // dashboard, which owns the onboarding flow.
  if (!activePage) redirect("/dashboard");

  // The add/edit link sheet renders a live card preview with the page's REAL
  // theme — same resolution order as the public page: page themeId → global
  // active theme.
  const [links, sections, pageTheme] = await Promise.all([
    getAllLinks(activePage.id),
    getSectionsByPage(activePage.id),
    activePage.themeId ? getThemeById(activePage.themeId) : getActiveTheme(),
  ]);
  return (
    <LinksManager
      initialLinks={links}
      sections={sections}
      pageId={activePage.id}
      pageTheme={pageTheme}
      pageSlug={activePage.slug}
      pageFooterText={activePage.footerText}
    />
  );
}
