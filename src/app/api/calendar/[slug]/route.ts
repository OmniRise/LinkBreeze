import { NextRequest, NextResponse } from "next/server";
import { getPageBySlug, getLink } from "@/server/queries";
import { isSlugServedOnHost } from "@/server/domains";
import { pickRequestHost } from "@/lib/host-routing";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/rate-limit-ip";
import {
  parseCalendarLinkConfig,
  buildIcs,
  icsFilename,
  icsUid,
} from "@/lib/calendar-ics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Calendar (.ics) download for a public page — v1.7 calendar links.
 * Read-only GET, no demoGuard (the demo instance should show the full
 * feature, same as /api/vcard). Content-Disposition is attachment so the
 * browser hands the file to the calendar app instead of rendering text.
 *
 * ?link=<id> selects a calendar link on THIS page; the route re-verifies
 * ownership, so an unknown id, other page, non-calendar type or malformed
 * config 404s — the URL shape never 500s or leaks rows.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const ip = clientIp(request.headers);
  const rl = rateLimit(`calendar:${ip}`, 10, 60_000);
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
  // Exclusive-scope domains serve only their own page's artifacts — an
  // exclusive bound host IS one page (same rule as /api/vcard/<slug>).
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

  const linkParam = request.nextUrl.searchParams.get("link");
  if (!linkParam || !/^\d+$/.test(linkParam)) {
    return NextResponse.json({ error: "Link not found" }, { status: 404 });
  }
  const link = await getLink(Number(linkParam));
  const config =
    link && link.pageId === page.id && link.type === "calendar"
      ? parseCalendarLinkConfig(link.calendarConfig)
      : null;
  if (!link || !config) {
    return NextResponse.json({ error: "Link not found" }, { status: 404 });
  }

  const ics = buildIcs({
    uid: icsUid(link, page.slug),
    title: link.title,
    start: config.start,
    end: config.end,
    timezone: config.timezone,
    description: link.description,
    location: config.location,
  });
  if (!ics) {
    return NextResponse.json({ error: "Link not found" }, { status: 404 });
  }

  return new NextResponse(ics, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${icsFilename(link)}"`,
      "Cache-Control": "no-store",
    },
  });
}
