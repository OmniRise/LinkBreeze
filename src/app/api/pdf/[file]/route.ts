import { NextRequest, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { safeUploadPath } from "@/lib/uploads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Inline PDF serving for file links with preview enabled.
 *
 * Why a separate route from /api/uploads/[file]: the uploads path carries a
 * deliberate strict CSP (SVG hardening — see next.config.ts). Firefox's
 * built-in pdf.js viewer applies the SERVED file's CSP to its viewer, which
 * can blank the render. PDF is an inert format (no viewer executes embedded
 * scripts), so this route serves exactly that one content type with no CSP
 * at all; the next.config rule for /api/pdf pins cache + an explicit empty
 * CSP override. safeUploadPath keeps the path-traversal defense identical.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
  if (!file.toLowerCase().endsWith(".pdf")) {
    return new NextResponse("Not found", { status: 404 });
  }
  const resolved = safeUploadPath(file);
  if (!resolved) {
    return new NextResponse("Not found", { status: 404 });
  }

  let data: Buffer;
  try {
    data = await readFile(resolved);
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }

  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": "application/pdf",
      // Hex names, content-addressed: safe to cache forever.
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    },
  });
}
