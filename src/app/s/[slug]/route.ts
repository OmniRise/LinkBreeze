import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * /s/<slug> — the shareable short-link URL printed on QR codes and social
 * bios (roadmap link shortener). Pure alias: it hands the ref to the shared
 * /go/<slug> pipeline, where resolution precedence, the http(s) target
 * guard, rate limiting and the aggregate click count live — this route
 * never touches the DB. 302 + no-store so a deleted-and-recreated slug is
 * corrected on the very next scan of an old QR code.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  return NextResponse.redirect(
    new URL(`/go/${encodeURIComponent(slug)}`, request.url),
    {
      status: 302,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
