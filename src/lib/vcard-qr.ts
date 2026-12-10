import "server-only";
import * as QRCode from "qrcode";
import { buildStaticVCardPayload } from "@/lib/vcard-static";
import type { VCardInput } from "@/lib/wallet/vcard";

/**
 * Static vCard QR renderers (SVG/PNG). Payload + size guard live in the
 * pure lib/vcard-static.ts so client bundles (theme preview) can estimate
 * without pulling the qrcode package in.
 */

/** Generate the static-QR SVG (ECC "L": most capacity per module count). */
export async function generateStaticVCardQrSvg(
  input: VCardInput,
  fields?: ReadonlySet<string> | null,
): Promise<string> {
  const payload = buildStaticVCardPayload(input, fields);
  return QRCode.toString(payload, {
    type: "svg",
    errorCorrectionLevel: "L",
    margin: 2,
    width: 512,
  });
}

/** Generate the static-QR PNG (same payload guard applies upstream). */
export async function generateStaticVCardQrPng(
  input: VCardInput,
  fields?: ReadonlySet<string> | null,
): Promise<Buffer> {
  const payload = buildStaticVCardPayload(input, fields);
  return QRCode.toBuffer(payload, {
    type: "png",
    errorCorrectionLevel: "L",
    margin: 2,
    width: 512,
  });
}
