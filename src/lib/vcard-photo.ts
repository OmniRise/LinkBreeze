import { safeUploadPath, contentTypeFor } from "@/lib/uploads";
import { readFile } from "node:fs/promises";

/**
 * Embed a locally-stored avatar into the VCF as a base64 data URI.
 *
 * Why: PHOTO;VALUE=URI with an http URL requires the contacts app to
 * fetch the image — iOS/Android often skip that, so the saved contact has
 * no face. Embedded base64 survives offline and is read by all major
 * apps. Remote http(s) URLs stay URIs (we never fetch third-party hosts);
 * oversized local files (>1 MB) stay URIs too, so a huge avatar cannot
 * bloat the .vcf.
 */
export async function photoToEmbeddedDataUri(
  photoUrl: string | null | undefined,
): Promise<string | null> {
  if (!photoUrl) return null;
  // photoUrl may be site-relative or absolute (origin + path) — only the
  // /api/uploads/ tail matters; anything else is remote and stays a URI.
  const marker = "/api/uploads/";
  const at = photoUrl.indexOf(marker);
  if (at === -1) return null;
  try {
    const resolved = safeUploadPath(decodeURIComponent(photoUrl.slice(at + marker.length)));
    if (!resolved) return null;
    const buf = await readFile(resolved);
    if (buf.length > 1024 * 1024) return null;
    return `data:${contentTypeFor(photoUrl)};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}
