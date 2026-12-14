import {
  getAllThemes,
  getActiveTheme,
  getThemeById,
  seedThemesIfEmpty,
  getAllPages,
  getAllCustomFonts,
} from "@/server/queries";
import { getSession } from "@/lib/auth";
import { getCapabilitiesForUser } from "@/server/queries";
import { resolveThemePage } from "./resolve-theme-page";
import { redirect } from "next/navigation";
import type { CustomFontMeta } from "@/lib/custom-fonts";
import { ThemeManager } from "./theme-manager";

export const dynamic = "force-dynamic";

export default async function ThemePage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  // Ensure presets exist, then load.
  await seedThemesIfEmpty();

  const { page: pageParam } = await searchParams;

  const session = await getSession();
  if (!session) redirect("/login");
  const { caps } = await getCapabilitiesForUser(session.userId);
  const activePage = resolveThemePage(await getAllPages(), caps, session.userId, pageParam);
  // Never fall back to instance-wide activation for a member without a page.
  if (!activePage && !caps.manageInstance) redirect("/dashboard");

  const [themes, active, fontRows] = await Promise.all([
    getAllThemes(),
    getActiveTheme(),
    getAllCustomFonts(),
  ]);

  // Uploaded fonts (#82) — serialisable metadata for the client customizer.
  const customFonts: CustomFontMeta[] = fontRows.map((f) => ({
    id: f.id,
    name: f.name,
    family: f.family,
    filename: f.filename,
    url: f.url,
    sizeBytes: f.sizeBytes,
    format: f.format,
  }));

  // The theme the customizer edits: the page's own theme when set, else the
  // globally active theme. This is what the public page renders for this
  // page, so this is what "Customise" and "Duplicate" must target.
  const pageTheme = activePage?.themeId
    ? await getThemeById(activePage.themeId)
    : null;
  const effective = pageTheme ?? active;

  return (
    <div className="flex flex-col gap-8">
      <ThemeManager
        canManageInstance={caps.manageInstance}
        themes={themes}
        activeId={active?.id ?? null}
        active={effective}
        pageId={activePage?.id}
        pageThemeId={activePage?.themeId ?? null}
        customFonts={customFonts}
        pageBgAdjustment={{
          fit: activePage?.backgroundFitOverride ?? null,
          posX: activePage?.backgroundPosX ?? null,
          posY: activePage?.backgroundPosY ?? null,
          zoom: activePage?.backgroundZoom ?? null,
        }}
      />
    </div>
  );
}
