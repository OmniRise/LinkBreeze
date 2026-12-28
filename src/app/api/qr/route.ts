import { NextRequest, NextResponse } from "next/server";
import { pickRequestHost } from "@/lib/host-routing";
import {
  generateQrSvg,
  generateQrPng,
  parseQrStyle,
  type QrStyle,
} from "@/lib/qr";
import { getSetting, getPageBySlug, getLink } from "@/server/queries";
import { isSlugServedOnHost } from "@/server/domains";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/rate-limit-ip";
import { parseVCardLinkConfig, layoutToArrays } from "@/lib/vcard-link";
import { parseVCardFieldsParam } from "@/lib/vcard-fields";
import { estimateStaticVCard, VCARD_STATIC_QR_MAX_BYTES } from "@/lib/vcard-static";
import {
  generateStaticVCardQrSvg,
  generateStaticVCardQrPng,
} from "@/lib/vcard-qr";
import { pageToVCardInput } from "@/lib/wallet/vcard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getOrigin(request: NextRequest): string {
  // If BASE_URL is set, always use it — prevents host-header injection
  // (X-Forwarded-Host spoofing → QR phishing, OG/canonical spoofing).
  if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/$/, "");
  const proto = request.headers.get("x-forwarded-proto") || "http";
  // Host-deciding rule matches the domain-routing proxy: only trust
  // X-Forwarded-Host behind LINKBREEZE_TRUST_X_FORWARDED_HOST (a proxy
  // that overwrites it) — otherwise a spoofed header would steer the
  // encoded URL (QR phishing).
  const host =
    pickRequestHost(
      request.headers.get("x-forwarded-host"),
      request.headers.get("host"),
      process.env.LINKBREEZE_TRUST_X_FORWARDED_HOST === "true",
    ) || "localhost";
  return `${proto}://${host}`;
}

/** Merge saved page style with per-request overrides from the query string. */
function mergeStyle(saved: QrStyle, params: URLSearchParams): QrStyle {
  const fg = params.get("fg");
  const bg = params.get("bg");
  const logo = params.get("logo");
  const size = params.get("size");
  return {
    fg: fg && /^#[0-9a-fA-F]{6}$/.test(fg) ? fg : saved.fg,
    bg: bg && /^#[0-9a-fA-F]{6}$/.test(bg) ? bg : saved.bg,
    logo:
      logo === "avatar" || logo === "favicon" || logo === "none"
        ? logo
        : saved.logo,
    size: size && !Number.isNaN(Number(size))
      ? Math.min(Math.max(Math.round(Number(size)), 64), 1024)
      : saved.size,
  };
}


/**
 * vCard QR sub-handler (data=vcard | data=vcard-static). Same host-scope
 * rule as /api/vcard: an exclusive bound host only ever exposes its own
 * page's artifacts. `c` (base64url JSON) replaces the stored link config
 * for ADMIN previews of unsaved dialogs — schema-validated, so tampered
 * payloads degrade to 400, never a crash or a leaked card.
 */
async function handleVcardQr(
  request: NextRequest,
  slug: string,
  mode: string,
  searchParams: URLSearchParams,
  format: string,
  download: boolean,
): Promise<NextResponse> {
  const requestHost = pickRequestHost(
    request.headers.get("x-forwarded-host"),
    request.headers.get("host"),
    process.env.LINKBREEZE_TRUST_X_FORWARDED_HOST === "true",
  );
  if (!(await isSlugServedOnHost(requestHost, slug))) {
    return NextResponse.json({ error: "Page not found" }, { status: 404 });
  }
  const page = await getPageBySlug(slug);
  if (!page) {
    return NextResponse.json({ error: "Page not found" }, { status: 404 });
  }

  const origin = getOrigin(request);
  const linkParam = searchParams.get("link");
  const fields = parseVCardFieldsParam(searchParams.get("fields"));
  // vCard version for both QR flavors: 3.0 default, ?v=4 opt-in (same
  // contract as the .vcf download route).
  const version: 3 | 4 = searchParams.get("v") === "4" ? 4 : 3;

  let vcardUrl = `${origin}/api/vcard/${slug}`;
  let staticInput: Parameters<typeof estimateStaticVCard>[0] | null = null;

  const previewParam = searchParams.get("c");
  if (previewParam) {
    // Admin preview of an UNSAVED dialog config (static QR only — the
    // dynamic QR encodes a URL that only exists once the link is saved).
    if (mode !== "vcard-static") {
      return NextResponse.json({ error: "Preview needs data=vcard-static" }, { status: 400 });
    }
    let decoded: unknown;
    try {
      const json = Buffer.from(previewParam, "base64url").toString("utf8");
      decoded = JSON.parse(json);
    } catch {
      return NextResponse.json({ error: "Bad preview config" }, { status: 400 });
    }
    const config = parseVCardLinkConfig(JSON.stringify(decoded));
    if (!config) {
      return NextResponse.json({ error: "Bad preview config" }, { status: 400 });
    }
    const arrays = layoutToArrays(config.layout);
    staticInput = {
      title: searchParams.get("t") || slug,
      slug,
      origin,
      organization: config.organization,
      jobTitle: config.jobTitle,
      birthday: config.birthday,
      ...arrays,
      nickname: null,
    };
  } else {
    const linkId = linkParam && /^\d+$/.test(linkParam) ? Number(linkParam) : null;
    let usingCustom = false;
    if (linkId) {
      const link = await getLink(linkId);
      const config =
        link && link.pageId === page.id && link.type === "vcard"
          ? parseVCardLinkConfig(link.vcardConfig)
          : null;
      if (config) {
        usingCustom = true;
        if (mode === "vcard") vcardUrl += `?link=${linkId}`;
        const arrays = layoutToArrays(config.layout);
        staticInput = {
          title: link!.title,
          slug,
          origin,
          organization: config.organization,
          jobTitle: config.jobTitle,
          birthday: config.birthday,
          ...arrays,
          socials: arrays.socials.length > 0 ? arrays.socials : pageToVCardInput(page, origin).socials,
          nickname: null,
        };
      }
    }
    if (!usingCustom) {
      staticInput = pageToVCardInput(page, origin);
    }
  }
  if (!staticInput) staticInput = pageToVCardInput(page, origin);

  // The dynamic QR must deliver the same version the admin asked for.
  if (version === 4) vcardUrl += `${vcardUrl.includes("?") ? "&" : "?"}v=4`;

  const style = mergeStyle(parseQrStyle(page?.qrSettings), searchParams);

  if (mode === "vcard") {
    // Dynamic: the QR encodes just the URL — no size concern.
    const logoUrl =
      style.logo === "avatar"
        ? page?.avatarUrl
        : style.logo === "favicon"
          ? page?.faviconUrl
          : null;
    try {
      if (format === "png") {
        const png = await generateQrPng(vcardUrl, style, logoUrl);
        return new NextResponse(new Uint8Array(png), {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=3600, s-maxage=86400",
            ...(download
              ? { "Content-Disposition": `attachment; filename="linkbreeze-vcard-${slug}.png"` }
              : {}),
          },
        });
      }
      const svg = await generateQrSvg(vcardUrl, style, logoUrl);
      return new NextResponse(svg, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "public, max-age=3600, s-maxage=86400",
          ...(download
            ? { "Content-Disposition": `attachment; filename="linkbreeze-vcard-${slug}.svg"` }
            : {}),
        },
      });
    } catch (err) {
      console.error("[qr] error", err);
      return NextResponse.json({ error: "Failed to generate QR code" }, { status: 500 });
    }
  }

  // Static: hard guard BEFORE rendering — too big means 422, never a
  // silently unreadable QR. The payload IS the QR content, so the page
  // style pipeline (logo overlay etc.) does not apply here.
  const estimate = estimateStaticVCard(staticInput, fields, version);
  if (!estimate.ok) {
    return NextResponse.json(
      {
        error: "vcard_too_large",
        bytes: estimate.bytes,
        maxBytes: VCARD_STATIC_QR_MAX_BYTES,
        hint: "Deselect blocks or use the dynamic QR.",
      },
      { status: 422 },
    );
  }
  try {
    if (format === "png") {
      const png = await generateStaticVCardQrPng(staticInput, fields, version);
      return new NextResponse(new Uint8Array(png), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "public, max-age=3600, s-maxage=86400",
          ...(download
            ? { "Content-Disposition": `attachment; filename="linkbreeze-vcard-static-${slug}.png"` }
            : {}),
        },
      });
    }
    const svg = await generateStaticVCardQrSvg(staticInput, fields, version);
    return new NextResponse(svg, {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "public, max-age=3600, s-maxage=86400",
        ...(download
          ? { "Content-Disposition": `attachment; filename="linkbreeze-vcard-static-${slug}.svg"` }
          : {}),
      },
    });
  } catch (err) {
    console.error("[qr] error", err);
    return NextResponse.json({ error: "Failed to generate QR code" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  // Rate limit: 30 QR generations per minute per IP
  const ip = clientIp(request.headers);
  const rl = rateLimit(`qr:${ip}`, 30, 60_000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(Math.ceil((rl.resetAt - Date.now()) / 1000)) } },
    );
  }

  const { searchParams } = new URL(request.url);
  const slugParam = searchParams.get("slug");
  const format = (searchParams.get("format") || "svg").toLowerCase();
  const download = searchParams.get("download") === "1";

  // Resolve the slug from settings if not provided.
  let slug = slugParam;
  if (!slug) {
    slug = (await getSetting("slug")) || "u";
  }
  if (!slug) {
    return NextResponse.json({ error: "Missing slug" }, { status: 400 });
  }

  // ─── vCard QR modes ───
  //   data=vcard         → dynamic: QR encodes the vCard URL (tiny, always
  //                        current — the payload is fetched on scan)
  //   data=vcard-static  → static: QR encodes a MINI vCard itself (photo/
  //                        note stripped, hard byte cap — see lib/vcard-qr)
  const dataMode = searchParams.get("data");
  if (dataMode === "vcard" || dataMode === "vcard-static") {
    return await handleVcardQr(request, slug, dataMode, searchParams, format, download);
  }

  // Short-link QR mode (roadmap link shortener): data=short&slug=<short-slug>
  // encodes /s/<slug> with the shared customizer params (fg/bg/logo/size),
  // default page style — short links carry no page theme.
  if (dataMode === "short") {
    const targetUrl = `${getOrigin(request)}/s/${slug}`;
    const style = mergeStyle(parseQrStyle(null), searchParams);
    const dlHeaders: Record<string, string> = download
      ? { "Content-Disposition": `attachment; filename="linkbreeze-${slug}.svg"` }
      : {};
    try {
      if (format === "png") {
        const png = await generateQrPng(targetUrl, style, null);
        return new NextResponse(new Uint8Array(png), {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=3600, s-maxage=86400",
            ...(download
              ? { "Content-Disposition": `attachment; filename="linkbreeze-${slug}.png"` }
              : {}),
          },
        });
      }
      const svg = await generateQrSvg(targetUrl, style, null);
      return new NextResponse(svg, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "public, max-age=3600, s-maxage=86400",
          ...dlHeaders,
        },
      });
    } catch (err) {
      console.error("[qr] short-link error", err);
      return NextResponse.json({ error: "Failed to generate QR code" }, { status: 500 });
    }
  }

  const targetUrl = `${getOrigin(request)}/${slug}`;

  // Saved per-page style (absent/garbage → defaults), then query overrides.
  const page = await getPageBySlug(slug);
  const style = mergeStyle(parseQrStyle(page?.qrSettings), searchParams);
  const logoUrl =
    style.logo === "avatar"
      ? page?.avatarUrl
      : style.logo === "favicon"
        ? page?.faviconUrl
        : null;

  const downloadHeaders: Record<string, string> = download
    ? { "Content-Disposition": `attachment; filename="linkbreeze-${slug}.svg"` }
    : {};

  try {
    if (format === "png") {
      const png = await generateQrPng(targetUrl, style, logoUrl);
      return new NextResponse(new Uint8Array(png), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "public, max-age=3600, s-maxage=86400",
          ...(download
            ? { "Content-Disposition": `attachment; filename="linkbreeze-${slug}.png"` }
            : {}),
        },
      });
    }

    // Default: SVG
    const svg = await generateQrSvg(targetUrl, style, logoUrl);
    return new NextResponse(svg, {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "public, max-age=3600, s-maxage=86400",
        ...downloadHeaders,
      },
    });
  } catch (err) {
    console.error("[qr] error", err);
    return NextResponse.json({ error: "Failed to generate QR code" }, { status: 500 });
  }
}
