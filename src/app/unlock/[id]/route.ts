import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { rateLimit } from "@/lib/rate-limit";
import {
  LOCK_COOKIE,
  publicOrigin,
  createUnlockToken,
  lockState,
  resolveUnlockMaxAge,
  verifyLockSecret,
} from "@/lib/lock";
import { getLinkByRef, getPageById } from "@/server/queries";
import { clientIp } from "@/lib/rate-limit-ip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Link types whose content is a dialog on the page (gate returns to it). */
const DIALOG_TYPES = new Set(["text", "location", "vcard", "container"]);

/**
 * On-page gate submission (/unlock/<ref>).
 *
 * Verifies the secret the visitor typed into the gate dialog, sets the
 * signed unlock cookie, and sends the visitor ON:
 *  - dialog links (popup, vCard, container): back to the page with
 *    ?lock=<id> — the page auto-opens the now-unlocked real dialog;
 *  - redirect targets: straight through /go/<ref> (cookie lets the GET
 *    pass; the click is recorded there).
 *
 * Wrong secrets bounce back to the page with ?lock=<id>&e=1 (the gate
 * dialog re-opens with the error), rate-limited per visitor + link.
 * Same secret rules and cookie as the /go gate — the two are interchangeable
 * proofs, whichever surface the visitor used.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: rawRef } = await params;
  const link = await getLinkByRef(rawRef);
  if (!link) return NextResponse.json({ error: "Link not found" }, { status: 404 });

  const h = await headers();
  const origin = publicOrigin(h) || request.nextUrl.origin;
  const page = await getPageById(link.pageId);
  const pageUrl = page ? `/${page.slug}` : "/";
  const gateBack = `${pageUrl}?lock=${link.id}&e=1`;

  const lock = lockState(link.lockMode, link.lockSecretHash, link.lockMinAge);
  if (!lock) {
    // Gate already gone (mode cleared): nothing to submit — back to the page.
    return NextResponse.redirect(new URL(pageUrl, origin), 303);
  }

  let secret = "";
  try {
    const form = await request.formData();
    secret = String(form.get("secret") ?? "");
    // Persistence is the ADMIN's decision (lock_ttl_min) — a client-sent
    // remember field is deliberately ignored.
  } catch {
    return NextResponse.redirect(new URL(gateBack, origin), 303);
  }

  const ip = clientIp(h);
  const rl = rateLimit(`lock:${ip}:${link.id}`, 10, 60_000);
  if (!rl.ok) return NextResponse.redirect(new URL(gateBack, origin), 303);

  const wantsJson =
    (request.headers.get("accept") || "").includes("application/json");

  if (!(await verifyLockSecret(lock, secret))) {
    if (wantsJson) {
      return NextResponse.json({ ok: false, back: gateBack }, { status: 401 });
    }
    return NextResponse.redirect(new URL(gateBack, origin), 303);
  }

  const secure =
    (h.get("x-forwarded-proto") || "").split(",").pop()!.trim().toLowerCase() === "https";
  const goTarget = `/go/${link.redirectSlug || link.id}`;
  const dialogTarget = `${pageUrl}?lock=${link.id}`;

  // JS visitors (fetch from the gate dialog): JSON so the dialog can open
  // the CONTENT in a new tab — the gate itself never navigates anywhere.
  if (wantsJson) {
    const res = NextResponse.json({
      ok: true,
      // redirect targets → open /go in a NEW tab (the click is recorded
      // there); dialog links → same-tab navigation auto-opens the dialog.
      newTab: !DIALOG_TYPES.has(link.type),
      url: DIALOG_TYPES.has(link.type) ? dialogTarget : goTarget,
    });
    setUnlockCookie(res, link.id, lock.secretHash, link.lockTtlMin, secure);
    return res;
  }

  const target = DIALOG_TYPES.has(link.type)
    ? new URL(dialogTarget, origin)
    : new URL(goTarget, origin);
  const res = NextResponse.redirect(target, 303);
  setUnlockCookie(res, link.id, lock.secretHash, link.lockTtlMin, secure);
  return res;
}

/** Shared cookie write for the JSON and redirect unlock paths. */
function setUnlockCookie(
  res: NextResponse,
  linkId: number,
  secretHash: string | null,
  ttlMin: number | null | undefined,
  secure: boolean,
): void {
  res.cookies.set(LOCK_COOKIE, createUnlockToken(linkId, secretHash), {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    // Admin-controlled persistence (lock_ttl_min), uniform for all modes.
    maxAge: resolveUnlockMaxAge(ttlMin),
  });
}
