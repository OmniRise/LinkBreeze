import { buildVCard, type VCardInput, type VCardVersion } from "@/lib/wallet/vcard";

/**
 * Static vCard QR payload + size/scan estimate — PURE module (no qrcode,
 * no server-only): the public modal builder renders inside client bundles
 * (theme live preview re-renders link cards), so everything it imports
 * must be client-safe.
 *
 * Hard truth: a QR grows with payload bytes and becomes unreadable for
 * phone cameras in the high versions — dense dot grids fail in glare /
 * off-angle scans long before the spec's theoretical max. We cap well
 * below that and drop photo/note/bio automatically (the space hogs) so a
 * static QR stays a MINI card. Everything bigger belongs on the dynamic
 * QR (encodes just the vCard URL, ~100 bytes).
 */

/** Hard cap — beyond this the static QR is refused (422), not degraded. */
export const VCARD_STATIC_QR_MAX_BYTES = 600;

/** Soft warn threshold surfaced in the admin QR tab. */
export const VCARD_STATIC_QR_WARN_BYTES = 400;

/**
 * Byte-mode payload capacities per QR version at ECC "L" (ISO/IEC
 * 18004 table). Version 40 tops out at 2953 bytes — the estimate maps
 * payload bytes to the minimum version that fits, purely informational
 * for the admin UI ("v17 at 600 bytes is already a dense grid").
 */
const BYTE_CAPACITY_L = [
  17, 32, 53, 78, 106, 134, 154, 192, 230, 271, 321, 367, 425, 458, 520, 586,
  644, 718, 792, 858, 929, 1003, 1091, 1171, 1273, 1367, 1465, 1528, 1628,
  1732, 1840, 1952, 2068, 2188, 2303, 2431, 2563, 2699, 2809, 2953,
];

/**
 * Build the static-QR payload from builder input: identity fields plus
 * the selected blocks, with photo and NOTE/bio stripped automatically.
 * `fields` semantics identical to the download route (null = full card).
 */
export function buildStaticVCardPayload(
  input: VCardInput,
  fields?: ReadonlySet<string> | null,
  version: VCardVersion = 3,
): string {
  return buildVCard({
    ...input,
    photoUrl: null, // PHOTO is the #1 space hog — never in the static QR
    bio: null,
    note: null, // NOTE is close second — keep the mini card scannable
    nickname: null, // page identity is noise on a printed mini card
    fields,
  }, version);
}

export interface StaticQrEstimate {
  bytes: number;
  /** Minimum QR version (1..40) that fits the payload at ECC "L",
      null when it exceeds the spec's max (guaranteed unscannable). */
  version: number | null;
  ok: boolean;
  warn: boolean;
}

/** Size/scan estimate for the admin QR tab + the route's hard guard. */
export function estimateStaticVCard(
  input: VCardInput,
  fields?: ReadonlySet<string> | null,
  version: VCardVersion = 3,
): StaticQrEstimate {
  const payload = buildStaticVCardPayload(input, fields, version);
  const bytes = new TextEncoder().encode(payload).length;
  let qrVersion: number | null = null;
  for (let v = 0; v < BYTE_CAPACITY_L.length; v += 1) {
    if (bytes <= BYTE_CAPACITY_L[v]) {
      qrVersion = v + 1;
      break;
    }
  }
  return {
    bytes,
    version: qrVersion,
    ok: bytes <= VCARD_STATIC_QR_MAX_BYTES && qrVersion !== null,
    warn: bytes > VCARD_STATIC_QR_WARN_BYTES,
  };
}
