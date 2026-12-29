import { getAllPages, getCapabilitiesForUser, getOidcIdentitiesForUser, type SocialLink } from "@/server/queries";
import { getSession } from "@/lib/auth";
import { redirect } from "next/navigation";
import { resolveVisiblePage } from "@/lib/ownership";
import { oidcAccountLinkingSupported } from "@/server/actions/oidc";
import { ProfileForm } from "./profile-form";
import { SsoIdentitiesCard } from "./sso-identities-card";

export const dynamic = "force-dynamic";

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: pageParam } = await searchParams;

  // #124: resolve the active page ONLY within the actor's visible pages —
  // a member passing another user's page id falls back to their own page
  // instead of rendering that user's profile data.
  const session = await getSession();
  if (!session) redirect("/login");
  const { caps } = await getCapabilitiesForUser(session.userId);
  const [allPages] = await Promise.all([getAllPages()]);
  const activePage = resolveVisiblePage(allPages, caps, session.userId, pageParam);
  // A member without any page of their own has nothing to edit here.
  if (!activePage && !caps.manageInstance) redirect("/dashboard");

  let socialLinks: SocialLink[] = [];
  try {
    socialLinks = JSON.parse(activePage?.socialLinks || "[]");
  } catch {
    socialLinks = [];
  }

  const [identities, linkingSupported] = await Promise.all([
    getOidcIdentitiesForUser(session.userId),
    oidcAccountLinkingSupported(),
  ]);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <ProfileForm
      pageId={activePage?.id}
      profile={
        activePage
          ? {
              displayName: activePage.title,
              bio: activePage.bio,
              badgeText: activePage.badgeText ?? "",
              avatarUrl: activePage.avatarUrl ?? "",
              bannerUrl: activePage.bannerUrl ?? "",
              socialLinks,
              avatarFit: activePage.avatarFit,
              avatarPosX: activePage.avatarPosX,
              avatarPosY: activePage.avatarPosY,
              avatarZoom: activePage.avatarZoom,
              bannerFit: activePage.bannerFit,
              bannerPosX: activePage.bannerPosX,
              bannerPosY: activePage.bannerPosY,
              bannerZoom: activePage.bannerZoom,
            }
          : null
      }
      />
      <SsoIdentitiesCard identities={identities} linkingSupported={linkingSupported} />
    </div>
  );
}
