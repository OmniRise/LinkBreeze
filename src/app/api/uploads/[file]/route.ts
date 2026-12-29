import { NextRequest, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { safeUploadPath, contentTypeFor } from "@/lib/uploads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public GET for uploaded assets (avatars, etc.). Path-traversal-safe. */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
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

  // PDFs ride the file-preview dialog (<object type="application/pdf">).
  // The blanket default-src 'none' policy breaks Firefox's pdf.js viewer —
  // it applies the SERVED document's CSP to the viewer itself. PDF is an
  // inert format (viewers don't run embedded scripts); correct Content-Type
  // + nosniff already pin what the browser may do with these bytes.
  const isPdf = file.toLowerCase().endsWith(".pdf");

  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": contentTypeFor(file),
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      ...(isPdf
        ? {}
        : { "Content-Security-Policy": "default-src 'none'; img-src 'self'" }),
    },
  });
}
