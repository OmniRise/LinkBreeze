import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getVisitorHash, stripReferrer } from "@/lib/visitor";
import { rateLimit } from "@/lib/rate-limit";
import { isBot } from "@/lib/bot-detect";
import { getSession } from "@/lib/auth";
import { findCtaButtonBySlug, getLinkByRef, getPageById, getThemeById, getActiveTheme, recordClick } from "@/server/queries";
import { isNumericRef } from "@/lib/link-slug";
import { getShortLinkBySlug, incrementShortLinkClicks } from "@/server/queries/short-links";
import { maybeRunScheduledBackup } from "@/server/backup-scheduler";
import { maybeRunScheduledGuardian } from "@/server/guardian-scheduler";
import { isWithinScheduleWindow } from "@/lib/schedule";
import { ctaButtonTarget, parseCtaConfig, type CtaButton } from "@/lib/cta-config";
import { maybeAutoPromoteAbTests } from "@/server/ab-auto-promote";
import { buildUnavailablePage } from "@/lib/guardian-unavailable";
import type { ThemeInput } from "@/lib/theme-tokens";
import {
  parseAbConfig,
  isAbActive,
  assignVariant,
  resolveVariantUrl,
  type AbVariant,
} from "@/lib/ab-test";
import { clientIp } from "@/lib/rate-limit-ip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * JS-free click tracking redirect.
 *
 * The ref is the link's numeric id (behavior unchanged) or its custom
 * redirect slug (#96) — case-insensitive, resolved via getLinkByRef.
 * Records a click for the given link, then 302-redirects to the link's URL.
 * Works without client-side JS (crawlers, in-app browsers that block
 * sendBeacon, JS-disabled browsers). The public page uses /go/:ref as the
 * href for http(s) links so clicks are always counted.
 *
 * A DEACTIVATED link that has a custom slug redirects to its public page
 * instead of a bare 404: the slug is a shareable printed/embedded URL and
 * should degrade to the page, never die silently. Links without a slug
 * keep the plain 404.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: rawRef } = await params;
  let link = await getLinkByRef(rawRef);
  // A button vanity slug (/go/<slug>) lives in the same ref namespace but is
  // resolved second: a link ref always wins.
  let slugIndex: number | null = null;
  if (!link) {
    const hit = await findCtaButtonBySlug(rawRef);
    if (hit) {
      link = hit.link;
      slugIndex = hit.index;
    }
  }

  // Standalone short links (roadmap): slug namespace LAST — after block
  // links and CTA buttons, so an existing /go/<slug> keeps its target and
  // a short link can never hijack it. Numeric refs never reach this
  // namespace (they are block ids), which is also why short slugs may
  // safely carry digits. Redirects 302 to the target and counts an
  // aggregate click (rate-limited per IP; no visitor rows on this
  // surface — aggregate-only privacy posture).
  if (!link) {
    const shortHit = isNumericRef(rawRef) ? null : await getShortLinkBySlug(rawRef);
    if (shortHit) {
      // Defense-in-depth parity with the block path: only http(s) targets,
      // even for a stale or hand-edited row.
      try {
        const parsed = new URL(shortHit.url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return NextResponse.json({ error: "Invalid link URL" }, { status: 400 });
        }
      } catch {
        return NextResponse.json({ error: "Invalid link URL" }, { status: 400 });
      }
      try {
        const h = await headers();
        const rl = rateLimit(`go-short:${clientIp(h)}`, 60, 60_000);
        if (rl.ok) await incrementShortLinkClicks(shortHit.id);
      } catch (err) {
        console.error("[/go/:id] failed to count short-link click", err);
      }
      return NextResponse.redirect(shortHit.url, {
        status: 302,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return NextResponse.json({ error: "Link not found" }, { status: 404 });
  }

  if (!link.isActive) {
    if (link.redirectSlug) {
      const page = await getPageById(link.pageId);
      if (page) {
        return NextResponse.redirect(new URL(`/${page.slug}`, request.url), {
          status: 302,
          headers: { "Cache-Control": "no-store" },
        });
      }
    }
    return NextResponse.json({ error: "Link not found" }, { status: 404 });
  }

  // Schedule windows: the link's own window hides the whole card on the
  // public page (getActiveLinks); the CTA window hides only the popup
  // button. Both bound the /go/ target - an expired action must not keep
  // redirecting through a URL the operator already took offline. Same
  // degrade as a deactivated link: back to the page when a shareable slug
  // exists, otherwise 404.
  //
  // Multi-CTA: ?b=<id> addresses one button of cta_config (stable id, not
  // position - reordering never retargets) and a button slug addresses it
  // directly. That button's OWN window applies instead of the legacy CTA
  // window (which mirrors button 0 only); an unknown/expired button
  // degrades exactly like an expired CTA. Without ?b the legacy behavior
  // is unchanged.
  const degrade = async () => {
    if (link.redirectSlug) {
      const page = await getPageById(link.pageId);
      if (page) {
        return NextResponse.redirect(new URL(`/${page.slug}`, request.url), {
          status: 302,
          headers: { "Cache-Control": "no-store" },
        });
      }
    }
    return NextResponse.json({ error: "Link not found" }, { status: 404 });
  };

  const bParam = request.nextUrl.searchParams.get("b");
  const ctaButtons = parseCtaConfig(link.ctaConfig);
  let button: CtaButton | null = null;
  if (slugIndex !== null) {
    button = ctaButtons[slugIndex] ?? null;
  } else if (bParam !== null && /^\d+$/.test(bParam)) {
    // Strict decimal only: "1abc" or "1.5" must never address a button.
    button = ctaButtons.find((btn) => btn.id === Number(bParam)) ?? null;
  }
  const wantsButton = slugIndex !== null || bParam !== null;

  if (
    !isWithinScheduleWindow(link.scheduleStart, link.scheduleEnd) ||
    (!wantsButton &&
      !isWithinScheduleWindow(link.ctaScheduleStart, link.ctaScheduleEnd))
  ) {
    return degrade();
  }

  let buttonTarget: string | null = null;
  if (wantsButton) {
    if (!button || !isWithinScheduleWindow(button.scheduleStart, button.scheduleEnd)) {
      return degrade();
    }
    buttonTarget = ctaButtonTarget(link.url, button, ctaButtons.indexOf(button));
    if (!buttonTarget) return degrade();
  }

  const linkId = link.id;

  // Link guardian (v1.7): per-link opt-in SAFE FALLBACK — a confirmed-dead
  // link (health_status 'broken') with the fallback enabled serves a themed
  // "temporarily unavailable" page instead of redirecting visitors into a
  // dead destination. Bot-wall and unknown states NEVER trigger it.
  if (link.guardianFallback && link.healthStatus === "broken") {
    // Opportunistic guardian trigger (throttled inside; fire-and-forget).
    maybeRunScheduledGuardian();
    const page = await getPageById(link.pageId);
    const theme = page?.themeId
      ? await getThemeById(page.themeId)
      : await getActiveTheme();
    const html = buildUnavailablePage({
      link: { title: link.title },
      pageSlug: page?.slug ?? null,
      theme: (theme as unknown as ThemeInput) ?? null,
      origin: new URL(request.url).origin,
    });
    return new NextResponse(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  // #81 A/B test: parse the config once; only a RUNNING test splits traffic.
  // Only URL-type links may split (a restored backup could carry ab_config
  // on a converted link — see restore sanitization; belt and braces here).
  const abConfig = link.type === "url" ? parseAbConfig(link.abConfig ?? null) : null;
  // Assignment is deterministic (visitor hash + link id), needs no JS and no
  // cookie, and the same visitor keeps the same variant across visits. Bots,
  // rate-limited and non-recording visitors still get a fair split — the
  // variant is computed for EVERYONE, only the analytics write is gated.
  const abActive = isAbActive(abConfig);
  let variant: AbVariant | null = null;
  let targetUrl = buttonTarget ?? link.url;
  // A/B splits the link's own target only - a popup CTA button is a fixed
  // destination and never participates in the test.
  if (abActive && abConfig && buttonTarget === null) {
    try {
      const h0 = await headers();
      const ip0 = clientIp(h0);
      variant = assignVariant(
        getVisitorHash(ip0, (h0.get("user-agent") || "").toString()),
        linkId,
        abConfig.weightA,
        abConfig.weightB,
      );
      targetUrl = resolveVariantUrl(abConfig, variant, link.url);
    } catch {
      // Never let assignment break the redirect — fall back to A.
      variant = null;
      targetUrl = link.url;
    }
  }

  // Defense-in-depth: only redirect to http(s) URLs. The create/update
  // validators already block javascript:/data: schemes, but a stale or
  // tampered DB row could bypass that. Never 302 to a non-http protocol.
  // Checks the CHOSEN target (variant B included) — a config smuggled in
  // via a hand-edited DB or an old backup still cannot escape http(s).
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return NextResponse.json({ error: "Invalid link URL" }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "Invalid link URL" }, { status: 400 });
  }

  // Record the click — same visitor hash logic as /api/track.
  // Rate-limited per IP to prevent click-inflation attacks (a bot
  // hammering /go/:id to inflate a competitor's or victim's counts).
  // Matches the throttle on /api/track: 60 events/min/IP.
  try {
    const h = await headers();
    const ip = clientIp(h);

    const rl = rateLimit(`go:${ip}`, 60, 60_000);
    if (rl.ok) {
      const userAgent = (h.get("user-agent") || "").toString();

      // Skip analytics outside production — dev/preview traffic is the owner.
      // Issue #41: Don't record clicks for known bots/crawlers.
      // Issue #40: Don't record clicks for the owner (authenticated admin).
      // Cookie-first: avoids DB query on every anonymous click.
      const isCrawler = isBot(userAgent);
      const hasSessionCookie = !!h.get("cookie")?.includes("lb_session");
      const isOwner = hasSessionCookie ? await getSession() : null;
      if (process.env.NODE_ENV === "production" && !isCrawler && !isOwner) {
        const visitorHash = getVisitorHash(ip, userAgent);
        const referrer = stripReferrer(
          (h.get("referer") || h.get("referrer") || "").toString(),
        );
        // #81: attribute the click to its variant (null = no running test).
        await recordClick(linkId, visitorHash, referrer, "click", variant, button?.id ?? null);
        // #83: opportunistic scheduled-backup trigger (throttled inside the
        // scheduler; must never delay the redirect — fire-and-forget).
        maybeRunScheduledBackup();
        // Link guardian (v1.7): same opportunistic contract, own throttle.
        maybeRunScheduledGuardian();
        // #81 E.1: auto-promotion scan (settings-KV gated, default off;
        // throttled inside the scanner — same fire-and-forget contract).
        maybeAutoPromoteAbTests();
      }
    }
    // If rate-limited, we still redirect the user to their destination —
    // we just don't count the click. Real users never hit the limit;
    // only bots/loops do.
  } catch (err) {
    // Don't block the redirect if analytics fails — the user should still
    // reach their destination.
    console.error("[/go/:id] failed to record click", err);
  }

  return NextResponse.redirect(targetUrl, {
    status: 302,
    headers: { "Cache-Control": "no-store" },
  });
}
