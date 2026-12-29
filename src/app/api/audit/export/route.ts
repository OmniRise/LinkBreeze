import { NextResponse, type NextRequest } from "next/server";
import { requireInstanceAdminOrThrow } from "@/server/access";
import { csvCell } from "@/lib/csv";
import {
  AUDIT_ACTIONS,
  AUDIT_EXPORT_LIMIT,
  listAuditEntries,
  recordAudit,
  type AuditAction,
} from "@/server/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CSV_HEADER = ["when", "actor", "action", "target", "ip", "detail"];

function filterParam(params: URLSearchParams, key: string): string | undefined {
  const v = params.get(key)?.trim();
  return v ? v : undefined;
}

/**
 * Export the audit log under the SAME filters the page shows, as CSV or JSON.
 * Instance-admin-only (the log spans every account and every member's login
 * IPs). Hard-capped at AUDIT_EXPORT_LIMIT rows — the page paginates for
 * anything beyond that; the retention sweep is the real ceiling. The export
 * itself is audited: "who dumped the audit log" is exactly the question the
 * page answers, so the answer must land in the log too.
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

  const params = request.nextUrl.searchParams;
  const format = params.get("format") === "json" ? "json" : "csv";
  const actionParam = filterParam(params, "action");
  const action = AUDIT_ACTIONS.find((a) => a === actionParam) as AuditAction | undefined;
  const rangeParam = filterParam(params, "range");
  const sinceDays = rangeParam && /^\d+$/.test(rangeParam) ? Number(rangeParam) : undefined;
  const actorParam = filterParam(params, "actor");

  const { entries } = await listAuditEntries({
    actorUserId: actorParam && /^\d+$/.test(actorParam) ? Number(actorParam) : undefined,
    action,
    target: filterParam(params, "target"),
    ip: filterParam(params, "ip"),
    sinceDays,
    limit: AUDIT_EXPORT_LIMIT,
  });

  const today = new Date().toISOString().slice(0, 10);
  await recordAudit("log.exported", `${entries.length} entries`, {
    format,
    filters: Object.fromEntries(params.entries()),
  });

  if (format === "json") {
    return new NextResponse(JSON.stringify(entries, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="linkbreeze-audit-${today}.json"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const lines = entries.map((e) =>
    [
      e.createdAt,
      e.actorUsername ?? "system",
      e.action,
      e.target ?? "",
      e.ip ?? "",
      e.detail ?? "",
    ]
      .map(csvCell)
      .join(","),
  );
  const csv = [CSV_HEADER.join(","), ...lines].join("\n");

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="linkbreeze-audit-${today}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
