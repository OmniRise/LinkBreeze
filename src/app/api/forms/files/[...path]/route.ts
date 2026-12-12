import { NextRequest, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { getSession } from "@/lib/auth";
import { canEditPage } from "@/lib/ownership";
import { contentTypeFor, UPLOADS_DIR } from "@/lib/uploads";
import { getForm } from "@/server/queries/forms";
import { getPageById, getCapabilitiesForUser } from "@/server/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Owner-gated download for intake-form submission files (#125). Unlike
 * /api/uploads/* (public assets: avatars, favicons), submission uploads are
 * visitor data — served only to a session that can edit the owning page.
 * URL shape: /api/forms/files/<formId>/form-submissions/<token>/<file>
 */

function resolveInsideUploads(segments: string[]): string | null {
  for (const s of segments) {
    if (!s || s === "." || s === ".." || s.includes("/") || s.includes("\\")) {
      return null;
    }
  }
  const resolved = path.resolve(UPLOADS_DIR, ...segments);
  if (resolved !== UPLOADS_DIR && !resolved.startsWith(UPLOADS_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const session = await getSession();
  if (!session) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const { path: parts } = await params;
  // /api/forms/files/<formId>/form-submissions/<token>/<name>
  if (parts.length < 3 || parts[1] !== "form-submissions") {
    return new NextResponse("Not found", { status: 404 });
  }
  const formId = Number(parts[0]);
  if (!Number.isInteger(formId) || formId <= 0) {
    return new NextResponse("Not found", { status: 404 });
  }

  const form = await getForm(formId);
  if (!form) {
    return new NextResponse("Not found", { status: 404 });
  }
  const page = await getPageById(form.pageId);
  if (!page) {
    return new NextResponse("Not found", { status: 404 });
  }
  const { caps } = await getCapabilitiesForUser(session.userId);
  if (!canEditPage(caps, session, page)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const resolved = resolveInsideUploads(parts.slice(1));
  if (!resolved) {
    return new NextResponse("Not found", { status: 404 });
  }

  let data: Buffer;
  try {
    data = await readFile(resolved);
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }

  const filename = parts[parts.length - 1]!;
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": contentTypeFor(filename),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename="${filename.replace(/["\\]/g, "")}"`,
    },
  });
}
