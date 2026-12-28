import * as React from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { LucideIcon } from "@/components/public/LucideIcon";
import { countTitle, formatCount, isSocialProofMode, isSocialProofPlacement, shouldShowBadge } from "@/lib/social-proof";
import { buildElementNode } from "@/components/public/elements/registry";
import type { ElementRenderContext } from "@/components/public/elements/contract";
import {
  emailCaptureToElement,
  formToElement,
  linkToElement,
  messageFormToElement,
  sectionToHeaderElement,
} from "@/components/public/elements/adapters";
import {
  getPageBySlug,
  getActiveLinks,
  getSectionsByPage,
  getActiveTheme,
  getThemeById,
  getCustomFontById,
  recordPageview,
  type SocialLink,
} from "@/server/queries";
import { getVisitorHash, getDeviceType, stripReferrer } from "@/lib/visitor";
import { MESSAGE_FORM_ENABLED_KEY } from "@/lib/inbox-message";
import { rateLimit } from "@/lib/rate-limit";
import { getCountry } from "@/lib/geo";
import { isBot } from "@/lib/bot-detect";
import { getSession } from "@/lib/auth";
import { buildAnalyticsSnippet, resolveAnalyticsSelection } from "@/lib/analytics-providers";
import { getDomainPolicy, getServingBindingForHost } from "@/server/domains";
import { normalizeHost } from "@/lib/host-routing";
import { maybeRunScheduledBackup } from "@/server/backup-scheduler";
import { maybeRunScheduledGuardian } from "@/server/guardian-scheduler";
import { ProfileHeader } from "@/components/public/ProfileHeader";
import { getFormsForPageWithFields } from "@/server/queries/forms";
import { getSetting } from "@/server/queries";
import { SocialIcons } from "@/components/public/SocialIcons";
import { ShareBlock } from "@/components/public/ShareBlock";
import { parseGoogleCreds } from "@/lib/wallet/google-pass";
import { parseAppleCreds } from "@/lib/wallet/apple-pass";
import { AuroraBackground } from "@/components/aurora/AuroraBackground";
import { VideoBackground } from "@/components/public/VideoBackground";
import { groupLinksBySection, sectionStaggerDelays } from "@/lib/link-sections";
import { truthy } from "@/lib/utils";
import {
  resolveBackground,
  isAnimatedAurora,
  buildThemeStyleBlock,
  revealAnimationStyle,
  type ThemeInput,
} from "@/lib/theme-tokens";
import { parseCustomFontId, buildFontFaceCss } from "@/lib/custom-fonts";
import { decodeSlugParam } from "@/lib/link-slug";
import { trustedForwardedHost } from "@/lib/host-routing";

export const revalidate = 60;

// Force dynamic rendering so cookies() and headers() are read at request
// time. Without this, ISR caches the page and getSession() can't see the
// owner's session cookie — so owner views get counted in analytics.
export const dynamic = "force-dynamic";

/** Build the public origin for absolute URLs in metadata. */
async function getOrigin(): Promise<string> {
  // If BASE_URL is set, always use it — prevents host-header injection.
  if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/$/, "");
  const h = await headers();
  const host =
    (trustedForwardedHost(h) || h.get("host") || "localhost").toString();
  const proto = (h.get("x-forwarded-proto") || "http").toString();
  return `${proto}://${host}`;
}

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { slug: rawSlug } = await params;
  const slug = decodeSlugParam(rawSlug);
  const page = await getPageBySlug(slug);
  if (!page) return { title: "Page not found" };

  const title =
    page.seoTitle || page.title || "LinkBreeze";
  const description = page.seoDescription || page.bio || "My links";
  const origin = await getOrigin();
  const url = `${origin}/${slug}`;

  // Custom domains (#85): when this request arrives on a host bound to a
  // page, the page's identity URL is the domain ROOT — not /slug, and not
  // whatever host the crawler happened to reach. With the default '301'
  // canonical strategy crawlers are redirected before this renders; the
  // 'tag' strategy exists precisely for setups where the redirect is
  // impossible (edge proxies), so it relies on this block.
  let canonicalUrl = url;
  if ((await getDomainPolicy()).canonical !== "off") {
    const hostHeader = normalizeHost(
      (await headers()).get("x-forwarded-host") || (await headers()).get("host"),
    );
    if (await getServingBindingForHost(hostHeader)) {
      canonicalUrl = `https://${hostHeader}/`;
    }
  }

  // Custom OG image (per-page): when the page has an uploaded image AND the
  // mode is custom, point og:image at the file directly (scaled to the
  // crop the user picked); crawlers never hit the dynamic renderer.
  // Custom mode WITHOUT an upload (or any URL problem) falls back to auto.
  const useCustomOg =
    page.ogImageMode === "custom" && !!page.ogImageUrl;
  const ogImage = useCustomOg
    ? page.ogImageUrl!.startsWith("http")
      ? page.ogImageUrl!
      : `${origin}${page.ogImageUrl!.startsWith("/") ? "" : "/"}${page.ogImageUrl!}`
    : `${origin}/${slug}/opengraph-image`;

  // Search-engine visibility (#94): when the operator hides the page from
  // settings, it stays crawlable (see robots.ts for why) but sends a
  // noindex directive — the actual de-listing mechanism — and the sitemap
  // drops it. Follow stays true: blocking outbound link discovery isn't
  // the goal, de-listing this page is.
  const hidden = (await getSetting("searchEngineHidden")) === "true";

  // Build icons: use page-specific favicon if set, else default LinkBreeze icons.
  let icons: Metadata["icons"] = {
    icon: [
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16.png", sizes: "16x16", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  };

  if (page.faviconUrl) {
    const ext = page.faviconUrl.split(".").pop()?.toLowerCase();
    const typeMap: Record<string, string> = {
      ico: "image/x-icon",
      png: "image/png",
      svg: "image/svg+xml",
      gif: "image/gif",
      webp: "image/webp",
    };
    const favType = typeMap[ext || ""] || "image/x-icon";
    const isSvg = ext === "svg";
    const sizes = isSvg ? "any" : "16x16 32x32 48x48 96x96 150x150 192x192";
    icons = {
      icon: [{ url: page.faviconUrl, sizes, type: favType }],
      apple: { url: page.faviconUrl, sizes: "180x180", type: favType },
    };
  }

  return {
    title,
    description,
    alternates: { canonical: canonicalUrl },
    ...(hidden ? { robots: { index: false, follow: true } } : {}),
    icons,
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      type: "profile",
      siteName: title,
      images: useCustomOg
        ? [{ url: ogImage }] // uploaded file: real dimensions unknown, omit
        : [{ url: ogImage, width: 1200, height: 630 }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImage],
    },
  };
}

export default async function PublicPage({ params, searchParams }: PageProps) {
  const { slug: rawSlug } = await params;
  const sp = await searchParams;
  const slug = decodeSlugParam(rawSlug);
  const page = await getPageBySlug(slug);

  if (!page) {
    notFound();
  }

  // ── Server-side pageview recording (best-effort) ───────────────────────
  // Real-pageview gating, shared by the recording below AND the structured
  // analytics injection: bots and the owner's authenticated views are
  // skipped for both (no provider beacons beyond what recordPageview sees).
  const h = await headers();
  const userAgent = (h.get("user-agent") || "").toString();
  const isCrawler = isBot(userAgent);
  const hasSessionCookie = !!h.get("cookie")?.includes("lb_session");
  const isOwner = hasSessionCookie ? await getSession() : null;
  try {
    const ip =
      (h.get("x-forwarded-for")?.split(",")[0] || "").trim() ||
      (h.get("x-real-ip") || "").toString() ||
      "0.0.0.0";
    const referrer = stripReferrer(
      (h.get("referer") || h.get("referrer") || "").toString(),
    );

    // Skip analytics outside production — dev/preview traffic is the owner.
    // Issue #41: Skip known bots/crawlers.
    // Issue #40: Skip the owner (authenticated admin).
    if (process.env.NODE_ENV === "production" && !isCrawler && !isOwner) {
      const visitorHash = getVisitorHash(ip, userAgent);
      const deviceType = getDeviceType(userAgent);
      const country = getCountry(h);
      const viewRl = rateLimit(`view:${ip}`, 1, 30_000);
      if (viewRl.ok) {
        await recordPageview(visitorHash, referrer, deviceType, country, page.id);
        // #83: opportunistic scheduled-backup trigger (fire-and-forget,
        // throttled to one settings-read per minute inside the scheduler).
        maybeRunScheduledBackup();
        // Link guardian (v1.7): same opportunistic contract, own throttle.
        maybeRunScheduledGuardian();
      }
    }
  } catch {
    // Never let analytics break the page render.
  }

  // ── Structured analytics injection (v1.7) ────────────────────────────────
  // The page's provider (or the instance-wide default) injects its canonical
  // snippet — but ONLY for real pageviews: bots and the owner's session are
  // skipped (same gate as recordPageview above). The provider's hosts ride
  // in the CSP via the proxy; corrupt configs resolve to nothing. The legacy
  // analyticsScript field below keeps its existing always-render contract.
  let analyticsSnippetHtml: string | null = null;
  try {
    if (!isCrawler && !isOwner) {
      const [globalProvider, globalConfig] = await Promise.all([
        getSetting("analyticsDefaultProvider"),
        getSetting("analyticsDefaultConfig"),
      ]);
      const resolved = resolveAnalyticsSelection(
        page.analyticsProvider,
        page.analyticsProviderConfig,
        globalProvider,
        globalConfig,
      );
      if (resolved) {
        analyticsSnippetHtml = buildAnalyticsSnippet(resolved.provider, resolved.config);
      }
    }
  } catch {
    analyticsSnippetHtml = null;
  }

  // Resolve theme: page-specific themeId → fallback to global active theme.
  const pageTheme = page.themeId ? await getThemeById(page.themeId) : null;
  const fallbackTheme = await getActiveTheme();
  const theme = pageTheme ?? fallbackTheme;

  const activeLinks = await getActiveLinks(page.id);
  const sections = await getSectionsByPage(page.id);
  // Intake forms (#125): positioned elements in the same (section, order)
  // flow as links. Forms whose section has no rendered group (empty section
  // or no links at all) fall back to the trailing uncategorized area.
  const allForms = await getFormsForPageWithFields(page.id);
  // Email capture V2: the subscribe-kind form IS the footer email capture —
  // the emailCapture toggle stays its on/off switch, so a subscribe form on
  // a capture-disabled page renders nowhere (flow or footer). The legacy
  // EmailCapture element returns only as the edge fallback (capture on, form
  // row missing).
  const visibleForms = page.emailCapture
    ? allForms
    : allForms.filter((f) => f.form.kind !== "subscribe");
  const hasSubscribeForm = allForms.some((f) => f.form.kind === "subscribe");

  // Async messaging inbox (#10): the footer message form is toggled
  // instance-level through the settings KV (messageFormEnabled).
  const messageFormEnabled =
    (await getSetting(MESSAGE_FORM_ENABLED_KEY)) === "true";
  // Footer placement renders in the footer zone (after email capture),
  // ordered within the zone; the flow ignores these forms entirely.
  const footerForms = visibleForms
    .filter((f) => f.form.placement === "footer")
    .sort((a, b) => a.form.orderIndex - b.form.orderIndex);

  // Social proof (opt-in public badges): real numbers only, hidden below the
  // page's configured minimum. Views come from the retention-proof
  // pages.views_count counter; clicks are the same links.clicks_count the
  // dashboard shows (outbound clicks, popup opens excluded).
  const spMode = isSocialProofMode(page.socialProofMode) ? page.socialProofMode : "off";
  const spPlacement = isSocialProofPlacement(page.socialProofPlacement)
    ? page.socialProofPlacement
    : "header";
  const spMin = page.socialProofMin;
  const spShowLinks = spMode === "links" || spMode === "both";
  const pageViews = page.viewsCount;
  const pageClicks = activeLinks.reduce((sum, l) => sum + (l.clicksCount ?? 0), 0);
  const spShowViews = spMode === "page" || spMode === "both" ? shouldShowBadge(pageViews, spMin) : false;
  const spShowClicks = spMode === "page" || spMode === "both" ? shouldShowBadge(pageClicks, spMin) : false;
  const spSocialProofForCards = { showLinks: spShowLinks, min: spMin };

  // Group links: uncategorized first, then each section in order. Empty
  // sections are dropped so no orphan headers render.
  const groups = groupLinksBySection(activeLinks, sections);
  const delays = sectionStaggerDelays(groups);
  const animate = theme?.animationType !== "none";
  // Socials enter at 240ms, continuing the profile stagger
  // (avatar 0 → name 80 → bio 160 → socials 240 → sections 300+).
  const socialsReveal = revealAnimationStyle(animate ? theme?.animationType : "none", 240);

  // Parse social links from page JSON.
  let socialLinks: SocialLink[] = [];
  try {
    socialLinks = JSON.parse(page.socialLinks || "[]");
  } catch {
    socialLinks = [];
  }

  const themeInput: ThemeInput = theme ?? {};

  // Twitch embeds require parent=<visitor-visible host>, which varies per
  // page (custom domains) — resolve once per request, pass down to widgets.
  const requestHost =
    normalizeHost(
      (await headers()).get("x-forwarded-host") || (await headers()).get("host"),
    ) || undefined;

  // Uploaded fonts (#82): resolve "custom:<id>" refs to @font-face rules +
  // a lookup map so the token resolver emits the right family stacks.
  // Both the site font AND the card font may reference uploaded fonts.
  // Missing rows → resolver falls back to the default font (never a
  // broken stack).
  const customFontIds = [
    parseCustomFontId(themeInput.fontFamily),
    parseCustomFontId(themeInput.cardFontFamily),
  ].filter((id): id is number => id !== null);
  let fontFaceCss: string | undefined;
  let customFontLookup: Map<number, { family: string }> | undefined;
  if (customFontIds.length > 0) {
    const rows = await Promise.all(
      [...new Set(customFontIds)].map((id) => getCustomFontById(id)),
    );
    const found = rows.filter((r): r is NonNullable<typeof r> => r !== null);
    if (found.length > 0) {
      fontFaceCss = found.map((r) => buildFontFaceCss(r)).join("\n");
      customFontLookup = new Map(found.map((r) => [r.id, { family: r.family }]));
    }
  }

  const useAurora = isAnimatedAurora(themeInput);
  const useVideo = themeInput.backgroundType === "video" && !!themeInput.backgroundImageUrl;
  // Per-upload background adjustment override (Spec: Image-Positioning).
  // Zoom applies to IMAGE backgrounds only; video gets fit + position via
  // the VideoBackground prop and never scales.
  const bgAdjustment = {
    fit: page.backgroundFitOverride,
    posX: page.backgroundPosX,
    posY: page.backgroundPosY,
    zoom: page.backgroundZoom,
  };
  const themeInputWithBg: ThemeInput =
    useVideo || (themeInput.backgroundType !== "image" && themeInput.backgroundType !== "gif")
      ? themeInput
      : {
          ...themeInput,
          backgroundFit:
            bgAdjustment.fit === "contain" || bgAdjustment.fit === "cover" || bgAdjustment.fit === "tile"
              ? bgAdjustment.fit
              : themeInput.backgroundFit ?? null,
          backgroundPosition:
            typeof bgAdjustment.posX === "number" || typeof bgAdjustment.posY === "number"
              ? `${(bgAdjustment.posX ?? 0.5) * 100}% ${(bgAdjustment.posY ?? 0.5) * 100}%`
              : themeInput.backgroundPosition ?? null,
          // Zoom rides as an extra field consumed by mediaBackgroundCss.
          ...(typeof bgAdjustment.zoom === "number" && bgAdjustment.zoom > 1
            ? { backgroundZoom: bgAdjustment.zoom }
            : {}),
        } as ThemeInput;
  const background = resolveBackground(themeInputWithBg);

  const themeStyleBlock = buildThemeStyleBlock(themeInput, {
    customFonts: customFontLookup,
    fontFaceCss,
  });

  // Map page row → ProfileRow-compatible object for ProfileHeader.
  // Unfinished-page fallbacks (#8): a page with no name yet renders the slug
  // as the display name (which also feeds ProfileHeader's letter-avatar
  // fallback), so a fresh page looks deliberate instead of showing a bare
  // "?" placeholder. Empty bio renders nothing (ProfileHeader already
  // conditions on it).
  const profileCompat = {
    displayName: page.title?.trim() || slug,
    bio: page.bio,
    avatarUrl: page.avatarUrl,
    bannerUrl: page.bannerUrl,
    badgeText: page.badgeText,
    socialLinks: page.socialLinks,
    // Per-upload image adjustments (Spec: Image-Positioning)
    avatarFit: page.avatarFit,
    avatarPosX: page.avatarPosX,
    avatarPosY: page.avatarPosY,
    avatarZoom: page.avatarZoom,
    bannerFit: page.bannerFit,
    bannerPosX: page.bannerPosX,
    bannerPosY: page.bannerPosY,
    bannerZoom: page.bannerZoom,
  };

  // Share/wallet exports — opt-in per page (share_enabled, default off).
  // Wallet buttons additionally require the operator's BYO credentials.
  const googleWalletEnabled =
    page.shareEnabled === true &&
    !!parseGoogleCreds(
      process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_JSON,
      process.env.GOOGLE_WALLET_ISSUER_ID,
    );
  const appleWalletEnabled =
    page.shareEnabled === true && !!parseAppleCreds(process.env);

  // JSON-LD structured data.
  const origin = await getOrigin();
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    name: page.title || undefined,
    description: page.bio || undefined,
    url: `${origin}/${slug}`,
    image: page.avatarUrl || undefined,
    mainEntity: {
      "@type": "Person",
      name: page.title || undefined,
      description: page.bio || undefined,
      image: page.avatarUrl || undefined,
      sameAs: socialLinks.flatMap((s) => (s.url ? [s.url] : [])),
    },
  };

  // Element contract (src/components/public/elements/): every flow and
  // footer element renders through the registry. The stagger delay resolves
  // per item at JSX-construction time, so the renderers see the exact delay
  // the pre-contract flow computed for the same slot.
  const elementDelay = { value: 0 };
  const elementContext: ElementRenderContext = {
    theme: themeInput,
    animationType: theme?.animationType || "lift",
    animate,
    requestHost,
    pageSlug: slug,
    page,
    origin,
    pageFooterText: page.footerText,
    socialProof: spSocialProofForCards,
    autoOpenFormId: typeof sp.fs === "string" ? sp.fs : null,
    delayFor: () => elementDelay.value,
  };

  return (
    <>
      {useAurora ? <AuroraBackground /> : null}
      {useVideo ? (
        <VideoBackground
          theme={themeInput}
          adjustment={{
            fit: page.backgroundFitOverride,
            posX: page.backgroundPosX,
            posY: page.backgroundPosY,
          }}
        />
      ) : null}
      {truthy(themeInput.noise) ? <div aria-hidden className="lb-noise" /> : null}
      {page.analyticsScript ? (
        <div dangerouslySetInnerHTML={{ __html: page.analyticsScript }} />
      ) : null}
      {analyticsSnippetHtml ? (
        <div dangerouslySetInnerHTML={{ __html: analyticsSnippetHtml }} />
      ) : null}
      {page.customCss ? (
        <style dangerouslySetInnerHTML={{ __html: page.customCss }} />
      ) : null}
      <style dangerouslySetInnerHTML={{ __html: themeStyleBlock }} />
      <a
        href="#lb-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg"
      >
        Skip to content
      </a>
      <main
        id="lb-main"
        style={{
          background: useAurora || useVideo ? undefined : background,
          color: "var(--lb-text)",
          fontFamily: "var(--lb-font)",
          minHeight: "100vh",
          boxSizing: "border-box",
        }}
        className={`relative flex w-full flex-col${themeInput.linkStyle === "pixel" ? " lb-pixel-mode" : ""}${themeInput.linkStyle === "gel" ? " lb-gel-mode" : ""}`}
        data-alignment={themeInput.alignment || "center"}
      >
      <div
        className="lb-container w-full px-5 pt-12 pb-6 sm:pt-16 sm:pb-8"
        style={{
          maxWidth: "var(--lb-container-width)",
          margin: "0 auto",
          textAlign: "var(--lb-alignment)" as React.CSSProperties["textAlign"],
        }}
      >
        <ProfileHeader profile={profileCompat as never} theme={themeInput} />

        {/* Social proof page-level stats row (header placement) */}
        {spPlacement === "header" && (spShowViews || spShowClicks) ? (
        <div
          className="lb-social-proof-row"
          style={{
            margin: "calc(var(--lb-spacing) * 1.25) 0 calc(var(--lb-spacing))",
            ...(socialsReveal as React.CSSProperties),
          }}
          aria-label="Page statistics"
        >
          {spShowViews ? (
          <span className="lb-sp-chip" title={countTitle(pageViews)}>
            <LucideIcon name="eye" size={14} />
            {formatCount(pageViews)}
          </span>
          ) : null}
          {spShowClicks ? (
          <span className="lb-sp-chip" title={countTitle(pageClicks)}>
            <LucideIcon name="mouse-pointer-click" size={14} />
            {formatCount(pageClicks)}
          </span>
          ) : null}
        </div>
        ) : null}

        {socialLinks.length > 0 ? (
          <div className="mb-8 mt-6" style={socialsReveal as React.CSSProperties}>
            <SocialIcons socialLinks={socialLinks} theme={themeInput} />
          </div>
        ) : null}

        {sp.ferr ? (
          <p
            className="mb-6 text-center text-xs"
            style={{ color: "var(--lb-accent)" }}
            role="alert"
          >
            {String(sp.ferr)}
          </p>
        ) : null}

        <div style={{ marginTop: "var(--lb-spacing)" }}>
          {(() => {
            // Flow forms only — footer forms render in the footer zone below.
            const pageForms = visibleForms.filter((f) => f.form.placement !== "footer");
            const formsFor = (sectionId: number | null) =>
              pageForms
                .filter((f) => (f.form.sectionId ?? null) === sectionId)
                .sort((a, b) => a.form.orderIndex - b.form.orderIndex);
            const renderForm = (f: (typeof pageForms)[number]) =>
              buildElementNode(formToElement(f), elementContext);
            const hasContent = activeLinks.length > 0 || pageForms.length > 0;
            if (!hasContent) {
              return (
                <div
                  className="lb-pixel-input-wrap lb-pixel-clip lb-pixel-shadow lb-gel-btn flex flex-col items-center gap-1 border px-4 py-8 text-center"
                  style={{
                    borderRadius: "var(--lb-card-radius)",
                    borderColor: "var(--lb-card-border)",
                    borderWidth: "var(--lb-border-width)",
                    background: "color-mix(in srgb, var(--lb-accent) 14%, transparent)",
                    color: "var(--lb-accent)",
                  }}
                >
                  <LucideIcon name="link" size={20} />
                  <p className="text-sm font-medium" style={{ color: "var(--lb-text)" }}>
                    No links yet.
                  </p>
                  <p className="text-xs" style={{ color: "var(--lb-text-muted)" }}>
                    Check back soon.
                  </p>
                </div>
              );
            }

            const uncategorized = formsFor(null);
            const orphanForms = pageForms.filter((f) => {
              const sid = f.form.sectionId;
              return sid !== null && !groups.some((g) => g.section?.id === sid);
            });

            return (
              <>
                {groups.map((group, gi) => {
                  const groupForms = formsFor(group.section?.id ?? null);
                  const items = [
                    ...group.links.map((link, li) => {
                      const el = linkToElement(link);
                      return { order: el.position.orderIndex, delay: delays[gi]?.links[li] ?? 0, el };
                    }),
                    ...groupForms.map((f) => {
                      const el = formToElement(f);
                      return { order: el.position.orderIndex, delay: 0, el };
                    }),
                  ].sort((a, b) => a.order - b.order);

                  return (
                    <section
                      key={group.section?.id ?? "uncategorized"}
                      style={{ marginBottom: "calc(var(--lb-spacing) * 1.5)" }}
                    >
                      {group.section
                        ? (() => {
                            elementDelay.value = delays[gi]?.header ?? 0;
                            return buildElementNode(sectionToHeaderElement(group.section), elementContext);
                          })()
                        : null}
                      {items.map((item, ii) => (
                        <React.Fragment key={ii}>
                          {(() => {
                            elementDelay.value = item.delay;
                            return buildElementNode(item.el, elementContext);
                          })()}
                        </React.Fragment>
                      ))}
                    </section>
                  );
                })}
                {orphanForms.length > 0 ? (
                  <section style={{ marginBottom: "calc(var(--lb-spacing) * 1.5)" }}>
                    {orphanForms.map((f) => renderForm(f))}
                  </section>
                ) : null}
                {activeLinks.length === 0 && uncategorized.length > 0 ? (
                  <section style={{ marginBottom: "calc(var(--lb-spacing) * 1.5)" }}>
                    {uncategorized.map((f) => renderForm(f))}
                  </section>
                ) : null}
              </>
            );
          })()}
        </div>

        {page.emailCapture ||
        page.shareEnabled ||
        footerForms.length > 0 ||
        messageFormEnabled ? (
          <div className="lb-footer-zone" data-lb-footer-zone>
            {/* Async messaging inbox (#10): the optional visitor message
                form (instance-level toggle); replies go by email (#130). */}
            {messageFormEnabled
              ? buildElementNode(
                  messageFormToElement({
                    pageId: page.id,
                    success: String(sp.fs ?? "") === "message",
                  }),
                  elementContext,
                )
              : null}

            {/* Legacy capture element = edge fallback only: capture is on but
                the page's subscribe-kind form row is missing (never migrated
                or deleted). When the form exists it renders below through the
                kind-aware subscribe_form path. */}
            {page.emailCapture && !hasSubscribeForm
              ? buildElementNode(
                  emailCaptureToElement(await getSetting("consentText")),
                  elementContext,
                )
              : null}

            {footerForms.map((f) => buildElementNode(formToElement(f), elementContext))}

            {page.shareEnabled ? (
              <ShareBlock
                slug={page.slug}
                theme={themeInput}
                appleWalletEnabled={appleWalletEnabled}
                googleWalletEnabled={googleWalletEnabled}
              />
            ) : null}
          </div>
        ) : null}

        <footer
          className="lb-footer"
        >
          {spPlacement === "footer" && (spShowViews || spShowClicks) ? (
            <div
              className="lb-social-proof-row"
              style={{ margin: "0 0 calc(var(--lb-spacing))" }}
              aria-label="Page statistics"
            >
              {spShowViews ? (
              <span className="lb-sp-chip" title={countTitle(pageViews)}>
                <LucideIcon name="eye" size={14} />
                {formatCount(pageViews)}
              </span>
              ) : null}
              {spShowClicks ? (
              <span className="lb-sp-chip" title={countTitle(pageClicks)}>
                <LucideIcon name="mouse-pointer-click" size={14} />
                {formatCount(pageClicks)}
              </span>
              ) : null}
            </div>
          ) : null}
          {page.footerText ? <p className="lb-footer-text">{page.footerText}</p> : null}
          <a
            href={`/${page.slug}/privacy`}
            className="lb-footer-link underline-offset-2 hover:underline"
          >
            Privacy
          </a>
        </footer>
      </div>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c"),
        }}
      />
    </main>
    </>
  );
}
