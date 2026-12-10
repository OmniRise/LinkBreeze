import { NextRequest, NextResponse } from "next/server";
import { getPageBySlug, getLink } from "@/server/queries";
import { isSlugServedOnHost } from "@/server/domains";
import { pickRequestHost } from "@/lib/host-routing";
import { rateLimit } from "@/lib/rate-limit";
import { buildVCard, vcardFilename, pageToVCardInput, photoProperty, foldVCardLine } from "@/lib/wallet/vcard";
import { parseVCardLinkConfig, buildCustomVCard } from "@/lib/vcard-link";
import { clientIp } from "@/lib/rate-limit-ip";
import { parseVCardFieldsParam } from "@/lib/vcard-fields";
import { photoToEmbeddedDataUri } from "@/lib/vcard-photo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Absolute origin — BASE_URL when set (anti host-header spoofing, same as /api/qr). */
function getOrigin(request: NextRequest): string {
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

/**
 * vCard download for a public page. Read-only GET, no demoGuard (the demo
 * instance should show the full share feature). Content-Disposition is
 * attachment so browsers hand the file to the contacts app instead of
 * rendering text.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const ip = clientIp(request.headers);
  const rl = rateLimit(`vcard:${ip}`, 10, 60_000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many requests" },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil((rl.resetAt - Date.now()) / 1000)),
        },
      },
    );
  }

  const { slug } = await params;
  // Exclusive-scope domains serve only their own page's vCard — an exclusive
  // bound host IS one page, so it must not hand out other pages' artifacts.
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

  // Block selection (?fields=phone.1,address.2 — see lib/vcard-fields).
  // Malformed values degrade to the full card, never a partial leak.
  const fields = parseVCardFieldsParam(request.nextUrl.searchParams.get("fields"));

  // vCard 3.0 is the default; ?v=4 opts into 4.0 for testing (its parser
  // on some phones intermittently mis-decodes UTF-8, see buildVCard).
  const version = request.nextUrl.searchParams.get("v") === "4" ? 4 : 3;

  // Custom per-link card: ?link=<id> selects a vcard link on THIS page whose
  // vcard_config carries a full-replace custom contact card. Any mismatch
  // (unknown id, other page, non-vcard type, malformed config) degrades to
  // the page's default card — the URL shape never 500s or leaks rows.
  let vcard: string;
  const linkParam = request.nextUrl.searchParams.get("link");
  if (linkParam && /^\d+$/.test(linkParam)) {
    const link = await getLink(Number(linkParam));
    const config = link && link.pageId === page.id && link.type === "vcard"
      ? parseVCardLinkConfig(link.vcardConfig)
      : null;
    vcard = config
      ? buildCustomVCard(link!, config, page, origin, fields, version)
      : buildVCard({ ...pageToVCardInput(page, origin), fields }, version);
  } else {
    vcard = buildVCard({ ...pageToVCardInput(page, origin), fields }, version);
  }

  // Embed a locally-stored avatar as base64 so the SAVED contact actually
  // carries the face (URI-only photos are skipped by many contacts apps).
  // Match the whole LOGICAL line (folded continuations included), recover
  // the URL by unfolding, and rebuild the line for the requested version
  // (the embedded payload is long and must be folded again).
  const photoLine = vcard.match(/^PHOTO[^\r\n]*(?:\r\n[ \t][^\r\n]*)*/m)?.[0] ?? null;
  const photoUrl = photoLine
    ? photoLine.replace(/\r\n[ \t]/g, "").replace(/^PHOTO[^:]*:/, "")
    : null;
  const embedded = photoUrl ? await photoToEmbeddedDataUri(photoUrl) : null;
  if (photoLine && embedded) {
    vcard = vcard.replace(photoLine, foldVCardLine(photoProperty(embedded, version)));
  }

  return new NextResponse(vcard, {
    status: 200,
    headers: {
      "Content-Type": "text/vcard; charset=utf-8",
      "Content-Disposition": `attachment; filename="${vcardFilename(page.slug, version)}"`,
      "Cache-Control": "no-store",
    },
  });
}
