import { NextRequest, NextResponse } from "next/server";
import { requireInstanceAdminOrThrow } from "@/server/access";
import { db } from "@/db";
import { analyticsPageviews, analyticsClicks, blocks } from "@/db/schema";
import { eq, gt, sql } from "drizzle-orm";
import { parseRange, sinceExpr } from "@/lib/analytics-range";
import { csvCell } from "@/lib/csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * CSV export of raw analytics rows for the chosen range/metric. Auth-required
 * AND instance-admin-only (#124): the export is instance-wide, includes
 * visitor hashes, and is exactly the surface a member must not read.
 */
export async function GET(request: NextRequest) {
  try {
    await requireInstanceAdminOrThrow();
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unauthorized" },
      { status: err instanceof Error && err.message === "Forbidden" ? 403 : 401 },
    );
  }

  const sp = new URL(request.url).searchParams;
  const range = parseRange(sp.get("range"));
  const metric = sp.get("metric") === "clicks" ? "clicks" : "views";
  const since = sinceExpr(range);

  let header: string[];
  let lines: string[];

  if (metric === "views") {
    const rows = await db
      .select({
        createdAt: analyticsPageviews.createdAt,
        visitorHash: analyticsPageviews.visitorHash,
        referrer: analyticsPageviews.referrer,
        country: analyticsPageviews.country,
        deviceType: analyticsPageviews.deviceType,
      })
      .from(analyticsPageviews)
      .where(gt(analyticsPageviews.createdAt, since));
    header = ["timestamp", "visitor_hash", "referrer", "country", "device"];
    lines = rows.map((r) =>
      [r.createdAt, r.visitorHash, r.referrer, r.country, r.deviceType]
        .map(csvCell)
        .join(","),
    );
  } else {
    const rows = await db
      .select({
        createdAt: analyticsClicks.createdAt,
        visitorHash: analyticsClicks.visitorHash,
        referrer: analyticsClicks.referrer,
        title: sql<string>`coalesce(json_extract(${blocks.contentJson}, '$.title'), '')`,
        url: sql<string>`coalesce(json_extract(${blocks.contentJson}, '$.url'), '')`,
        // #81: which A/B variant the click landed on ("" = no test active).
        variant: analyticsClicks.variant,
      })
      .from(analyticsClicks)
      .leftJoin(blocks, eq(blocks.id, analyticsClicks.linkId))
      .where(gt(analyticsClicks.createdAt, since));
    header = ["timestamp", "visitor_hash", "referrer", "link_title", "link_url", "variant"];
    lines = rows.map((r) =>
      [r.createdAt, r.visitorHash, r.referrer, r.title, r.url, r.variant ?? ""]
        .map(csvCell)
        .join(","),
    );
  }

  const csv = [header.join(","), ...lines].join("\n");
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="linkbreeze-${metric}-${range}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
