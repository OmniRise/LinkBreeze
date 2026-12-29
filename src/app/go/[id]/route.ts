import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getVisitorHash, stripReferrer } from "@/lib/visitor";
import { rateLimit } from "@/lib/rate-limit";
import { isBot } from "@/lib/bot-detect";
import { getSession } from "@/lib/auth";
import {
  findCtaButtonBySlug,
  findContainerItemBySlug,
  getLinkByRef,
  getPageById,
  recordClick,
} from "@/server/queries";
import { maybeRunScheduledBackup } from "@/server/backup-scheduler";
import { isWithinScheduleWindow } from "@/lib/schedule";
import { ctaButtonTarget, parseCtaConfig, type CtaButton } from "@/lib/cta-config";
import { parseContainerConfig, type ContainerItem } from "@/lib/container-config";
import { maybeAutoPromoteAbTests } from "@/server/ab-auto-promote";
import {
  parseAbConfig,
  isAbActive,
  assignVariant,
  resolveVariantUrl,
  type AbVariant,
} from "@/lib/ab-test";
import { clientIp } from "@/lib/rate-limit-ip";
import {
  LOCK_COOKIE,
  createUnlockToken,
  resolveUnlockMaxAge,
  lockState,
  publicOrigin,
  verifyLockSecret,
  verifyUnlockToken,
} from "@/lib/lock";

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
  // A container item vanity slug is resolved LAST: a link ref wins, then a
  // CTA button slug, then a container item slug (one /go namespace).
  let containerSlugIndex: number | null = null;
  if (!link) {
    const hit = await findContainerItemBySlug(rawRef);
    if (hit) {
      link = hit.link;
      containerSlugIndex = hit.index;
    }
  }

  if (!link) {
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

  // Container: ?c=<id> addresses one item of container_config (stable id,
  // not position - reordering never retargets) and an item slug addresses
  // it directly. That item's OWN time window applies; an unknown/expired
  // item degrades exactly like an expired CTA. A container card opens a
  // dialog instead of navigating, so the link row itself has no outbound
  // url: plain /go/<ref> (or ?b=) on a container has no target to serve
  // and degrades too.
  const containerItems =
    link.type === "container" ? parseContainerConfig(link.containerConfig) : [];
  const cParam = request.nextUrl.searchParams.get("c");
  let containerItem: ContainerItem | null = null;
  if (link.type === "container") {
    if (containerSlugIndex !== null) {
      containerItem = containerItems[containerSlugIndex] ?? null;
    } else if (cParam !== null && /^\d+$/.test(cParam)) {
      // Strict decimal only: "1abc" or "1.5" must never address an item.
      containerItem = containerItems.find((it) => it.id === Number(cParam)) ?? null;
    }
    if (!containerItem) return degrade();
    if (!isWithinScheduleWindow(containerItem.scheduleStart, containerItem.scheduleEnd)) {
      return degrade();
    }
  }

  // FAQ cards open a dialog (the Q&A list lives in faq_config) — the link
  // row has no outbound url, so plain /go/<ref> has no target to serve and
  // degrades like a container without an item.
  if (link.type === "faq") {
    return degrade();
  }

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
  if (containerItem) {
    const itemTarget = (containerItem.url ?? "").trim();
    if (!itemTarget) return degrade();
    buttonTarget = itemTarget;
  }

  const linkId = link.id;

  // Link-Lock: every outbound redirect of a locked link first passes its
  // gate (own URL, popup CTA button and container item targets alike — the
  // gate sits in front of the redirect, not the card). Unlocked visitors
  // carry a signed httpOnly cookie; clicks are only counted after unlock.
  const lock = lockState(link.lockMode, link.lockSecretHash, link.lockMinAge);
  if (lock && !verifyUnlockToken(request.cookies.get(LOCK_COOKIE)?.value, linkId, lock.secretHash)) {
    return renderGate(request, link, lock);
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
        await recordClick(
          linkId,
          visitorHash,
          referrer,
          "click",
          variant,
          button?.id ?? containerItem?.id ?? null,
        );
        // #83: opportunistic scheduled-backup trigger (throttled inside the
        // scheduler; must never delay the redirect — fire-and-forget).
        maybeRunScheduledBackup();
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

// ─── Link-Lock gate (src/lib/lock.ts) ────────────────────────────────────────

const GATE_STYLES = `
  * { box-sizing: border-box; margin: 0; }
  body { min-height: 100dvh; display: grid; place-items: center; background: #0f1117;
         color: #e7e9ee; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; padding: 24px; }
  form { width: min(360px, 100%); background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12);
         border-radius: 16px; padding: 28px 24px; }
  h1 { font-size: 1.05rem; margin-bottom: 8px; }
  p { font-size: 0.9rem; line-height: 1.45; color: #aab0bd; margin-bottom: 18px; }
  input[type="password"], input[type="text"] { width: 100%; padding: 10px 12px; border-radius: 10px;
         border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.08); color: #e7e9ee;
         font-size: 1rem; margin-bottom: 14px; }
  input:focus { outline: 2px solid #8b5cf6; border-color: transparent; }
  button { width: 100%; padding: 11px 12px; border: 0; border-radius: 999px; cursor: pointer;
           background: #8b5cf6; color: #fff; font-size: 0.95rem; font-weight: 600; }
  .err { color: #f87171; font-size: 0.85rem; margin: -6px 0 12px; }
  .back { display: block; margin-top: 14px; text-align: center; color: #8f96a3;
          font-size: 0.82rem; text-decoration: none; }
`;

function esc(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Public origin of THIS request: Host / x-forwarded-host header first —
 * request.url would leak the internal bind address (0.0.0.0:port) on the
 * standalone `next start` server, which must never appear in a visitor's
 * Location header behind a reverse proxy.
 */
function publicOriginOf(request: NextRequest): string {
  return publicOrigin(request.headers) || request.nextUrl.origin;
}

type GateLink = NonNullable<Awaited<ReturnType<typeof getLinkByRef>>>;
type GateLock = NonNullable<ReturnType<typeof lockState>>;

/**
 * The JS-free gate page. POSTs the secret back to the same /go ref (query
 * string preserved so ?b=/ ?c= button targets survive the round-trip); a
 * wrong secret re-renders with `?e=1`. Bots and locked-out visitors see no
 * hint whether the link itself exists beyond this gate.
 */
async function renderGate(
  request: NextRequest,
  link: GateLink,
  lock: GateLock,
): Promise<NextResponse> {
  const url = new URL(request.url);
  const errored = url.searchParams.get("e") === "1";

  const defaults: Record<string, string> = {
    password: "This link is protected. Enter the password to continue.",
    code: "This link is protected. Enter your access code to continue.",
    age: "This content is intended for adults only. Please confirm to continue.",
  };
  const title: Record<string, string> = {
    password: "Password required",
    code: "Access code required",
    age: "Age confirmation",
  };
  const prompt =
    (link.lockPrompt ?? "").trim() || (defaults[lock.mode] ?? defaults.password);

  const back = link.redirectSlug
    ? await getPageById(link.pageId)
    : null;
  const backLink = back
    ? `<a class="back" href="/${esc(back.slug)}">Back to the page</a>`
    : "";

  const body =
    lock.mode === "age"
      ? `<h1>${esc(title[lock.mode])}</h1><p>${esc(prompt)}</p>
         <button type="submit">Continue</button>`
      : `<h1>${esc(title[lock.mode])}</h1><p>${esc(prompt)}</p>
         ${errored ? `<p class="err">Incorrect ${lock.mode}. Please try again.</p>` : ""}
         <input type="${lock.mode === "code" ? "text" : "password"}" name="secret"
                autocomplete="off" required aria-label="${esc(title[lock.mode])}" />
         <button type="submit">Continue</button>`;

  const post = new URL(url);
  post.searchParams.delete("e");

  return new NextResponse(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title[lock.mode])}</title><style>${GATE_STYLES}</style></head>
<body><form method="post" action="${esc(post.pathname + post.search)}">${body}${backLink}</form></body></html>`,
    {
      status: errored ? 401 : 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    },
  );
}

/**
 * Gate submission: validates the secret for THIS link and sets the signed
 * unlock cookie, then bounces back to the GET (which re-checks every window
 * and records the click). Wrong or missing secret: back to the gate with
 * ?e=1 — rate-limited per visitor + link, no user enumeration anywhere.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: rawRef } = await params;
  let link = await getLinkByRef(rawRef);
  if (!link) {
    const ctaHit = await findCtaButtonBySlug(rawRef);
    if (ctaHit) link = ctaHit.link;
  }
  if (!link) {
    const containerHit = await findContainerItemBySlug(rawRef);
    if (containerHit) link = containerHit.link;
  }
  if (!link) return NextResponse.json({ error: "Link not found" }, { status: 404 });

  const lock = lockState(link.lockMode, link.lockSecretHash, link.lockMinAge);
  if (!lock) {
    // Unlocked link: nothing to submit — continue through the normal GET.
    return NextResponse.redirect(
      new URL(request.nextUrl.pathname + request.nextUrl.search, publicOriginOf(request)),
      303,
    );
  }

  const origin = publicOriginOf(request);
  const back = new URL(request.nextUrl.pathname + request.nextUrl.search, origin);
  back.searchParams.set("e", "1");

  let secret = "";
  try {
    const form = await request.formData();
    secret = String(form.get("secret") ?? "");
  } catch {
    return NextResponse.redirect(back, 303);
  }

  const h = await headers();
  const ip = clientIp(h);
  const rl = rateLimit(`lock:${ip}:${link.id}`, 10, 60_000);
  if (!rl.ok) return NextResponse.redirect(back, 303);

  if (!(await verifyLockSecret(lock, secret))) {
    return NextResponse.redirect(back, 303);
  }

  const secure =
    (h.get("x-forwarded-proto") || "").split(",").pop()!.trim().toLowerCase() === "https";
  const done = new URL(request.nextUrl.pathname + request.nextUrl.search, origin);
  done.searchParams.delete("e");
  const res = NextResponse.redirect(done, 303);
  res.cookies.set(LOCK_COOKIE, createUnlockToken(link.id, lock.secretHash), {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    // Default: 30-min hard expiry — uniform for all gate modes.
    // Admin-controlled persistence (lock_ttl_min), uniform for all modes.
    maxAge: resolveUnlockMaxAge(link.lockTtlMin),
  });
  return res;
}
