import * as React from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPageBySlug, getActiveLinks, getAnalyticsRetentionDays, getSetting } from "@/server/queries";
import { getThemeById, getActiveTheme, getCustomFontById } from "@/server/queries";
import { getFormsForPageWithFields } from "@/server/queries/forms";
import { generatePrivacyPolicy } from "@/lib/privacy-template";
import { parseStoredAnalyticsConfig } from "@/lib/analytics-providers";
import { MarkdownLite } from "@/components/public/MarkdownLite";
import { AuroraBackground } from "@/components/aurora/AuroraBackground";
import { truthy } from "@/lib/utils";
import {
  resolveBackground,
  isAnimatedAurora,
  buildThemeStyleBlock,
  type ThemeInput,
} from "@/lib/theme-tokens";
import { parseCustomFontId, buildFontFaceCss } from "@/lib/custom-fonts";
import { decodeSlugParam } from "@/lib/link-slug";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug: rawSlug } = await params;
  const slug = decodeSlugParam(rawSlug);
  const page = await getPageBySlug(slug);
  if (!page) return { title: "Privacy Policy" };
  return {
    title: `Privacy Policy — ${page.title || page.slug}`,
    robots: { index: false, follow: true },
  };
}

// Known embed provider domains — used to detect if the page has embeds.
const EMBED_DOMAINS = [
  "youtube.com",
  "youtu.be",
  "m.youtube.com",
  "youtube-nocookie.com",
  "open.spotify.com",
  "spotify.com",
  "vimeo.com",
  "soundcloud.com",
  "bandcamp.com",
];

function hasEmbedLink(links: { url: string }[]): boolean {
  return links.some((l) => {
    try {
      const host = new URL(l.url).hostname.replace(/^www\./, "");
      return EMBED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
    } catch {
      return false;
    }
  });
}

/** True when a stored analytics selection resolves to the custom provider in
 * raw-snippet mode (third-party script injected on the page). */
function isCustomSnippetProvider(
  provider: string | null | undefined,
  configRaw: string | null | undefined,
): boolean {
  if (provider !== "custom") return false;
  const config = parseStoredAnalyticsConfig("custom", configRaw);
  return config !== null && "script" in config;
}

export default async function PrivacyPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug: rawSlug } = await params;
  const slug = decodeSlugParam(rawSlug);
  const page = await getPageBySlug(slug);
  if (!page) notFound();

  const [links, retentionDays, pageForms] = await Promise.all([
    getActiveLinks(page.id),
    getAnalyticsRetentionDays(),
    getFormsForPageWithFields(page.id),
  ]);

  // Resolve the same theme the public page uses.
  const pageTheme = page.themeId ? await getThemeById(page.themeId) : null;
  const fallbackTheme = await getActiveTheme();
  const theme = pageTheme ?? fallbackTheme;
  const themeInput: ThemeInput = theme ?? {};

  const useAurora = isAnimatedAurora(themeInput);
  const background = resolveBackground(themeInput);

  // Uploaded fonts (#82): same resolution as the public page — both the
  // site font and the card font may reference uploaded fonts; missing
  // rows fall back to the default font via the resolver.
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

  const themeStyleBlock = buildThemeStyleBlock(themeInput, {
    customFonts: customFontLookup,
    fontFaceCss,
  });

  // Determine what content to render.
  let content: string;

  if (page.privacyPolicy && page.privacyPolicy.trim()) {
    content = page.privacyPolicy;
  } else {
    content = generatePrivacyPolicy({
      displayName: page.title,
      slug: page.slug,
      hasAnalytics: true,
      hasEmailCapture: page.emailCapture ?? false,
      hasForms: pageForms.length > 0,
      hasFormFileUploads: pageForms.some((f) =>
        f.fields.some((field) => field.type === "file"),
      ),
      hasEmbeds: hasEmbedLink(links),
      // External analytics disclosure: the legacy free-script field OR a
      // structured provider that injects third-party script. Migrated rows
      // (0051) carry their old snippet in the custom provider's config, so
      // the flag follows it instead of going dark with the legacy column.
      hasExternalAnalytics:
        Boolean(page.analyticsScript?.trim()) ||
        isCustomSnippetProvider(page.analyticsProvider, page.analyticsProviderConfig) ||
        isCustomSnippetProvider(
          (await getSetting("analyticsDefaultProvider")) ?? "",
          await getSetting("analyticsDefaultConfig"),
        ),
      analyticsRetentionDays: retentionDays,
    });
  }

  return (
    <>
      {useAurora ? <AuroraBackground /> : null}
      {truthy(themeInput.noise) ? <div aria-hidden className="lb-noise" /> : null}
      <style dangerouslySetInnerHTML={{ __html: themeStyleBlock }} />
      <main
        style={{
          background: useAurora ? undefined : background,
          color: "var(--lb-text)",
          fontFamily: "var(--lb-font)",
          minHeight: "100vh",
          boxSizing: "border-box",
        }}
      >
        <div
          className="w-full px-5 py-12 sm:py-16"
          style={{ maxWidth: "640px", margin: "0 auto" }}
        >
          <div
            style={{
              background: "var(--lb-card-bg)",
              border: `${themeInput.borderWidth ?? "1px"} solid var(--lb-card-border)`,
              borderRadius: "var(--lb-card-radius)",
              backdropFilter: "blur(var(--lb-blur))",
              WebkitBackdropFilter: "blur(var(--lb-blur))",
              padding: "32px 28px",
            }}
          >
            <MarkdownLite content={content} />
          </div>

          <div style={{ textAlign: "center", marginTop: "24px" }}>
            <a
              href={`/${slug}`}
              style={{
                display: "inline-block",
                padding: "var(--lb-btn-padding-y) var(--lb-btn-padding-x)",
                background: "var(--lb-card-bg)",
                border: `${themeInput.borderWidth ?? "1px"} solid var(--lb-card-border)`,
                borderRadius: "var(--lb-card-radius)",
                color: "var(--lb-text)",
                textDecoration: "none",
                fontSize: "calc(var(--lb-font-size))",
                fontWeight: "var(--lb-font-weight)",
                backdropFilter: "blur(var(--lb-blur))",
                WebkitBackdropFilter: "blur(var(--lb-blur))",
                transition: "transform .15s ease, border-color .15s ease",
              }}
            >
              ← Back to {page.title || page.slug}
            </a>
          </div>
        </div>
      </main>
    </>
  );
}
