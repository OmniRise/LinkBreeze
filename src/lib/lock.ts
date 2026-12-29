/**
 * Link-Lock: optional access gate on a single link.
 *
 * A locked link keeps its card on the public page, but every outbound
 * redirect through /go (own URL, popup CTA button, container item) first
 * serves a gate: password or code entry, or a simple age confirmation.
 * On success an httpOnly cookie is set (signed, bound to the link and the
 * stored secret) and the visitor continues to the target; subsequent
 * /go hits skip the gate while the cookie is valid.
 *
 * Pure helpers only — no next/headers, no db imports — so the /go route
 * handlers and unit tests can use them directly.
 */
import * as crypto from "crypto";

export const LOCK_MODES = ["password", "code", "age"] as const;
export type LockMode = (typeof LOCK_MODES)[number];

/** httpOnly cookie carrying the unlock proof. One cookie serves ALL links. */
export const LOCK_COOKIE = "lb_lock";

/** Unlock lifetime for the opt-in "Remember on this device" (30 days). */
export const LOCK_UNLOCK_MAX_AGE = 60 * 60 * 24 * 30;
/**
 * Default lifetime WITHOUT the remember checkbox: short and hard-expiring
 * (30 min) so "ask again" really means every fresh visit — even browsers
 * that keep session cookies alive across restarts re-ask after this.
 * Age confirmations expire even faster (5 min): a one-off hint, not a
 * login — every fresh visit should show the confirmation again.
 */
export const LOCK_UNLOCK_DEFAULT_AGE = 60 * 30;
/** Token format version — bumping it invalidates ALL cookies in the wild. */
const LOCK_TOKEN_VERSION = 2;

export function isLockMode(v: unknown): v is LockMode {
  return typeof v === "string" && (LOCK_MODES as readonly string[]).includes(v);
}

/**
 * Canonical lock state from a link row (the two nullable columns):
 * null mode = unlocked; "age" needs no secret; the secret modes require a
 * stored hash (a mode without hash would be an unrecoverable gate).
 */
export interface LockGate {
  mode: LockMode;
  secretHash: string | null;
  /** Age gate only: minimum age requiring a birthdate. 0/null = plain confirm. */
  minAge: number;
}

/**
 * Admin-controlled unlock TTL in SECONDS (visitor never chooses). ttlMin:
 * NULL = default 30 min; 0 = not stored (60 s functional minimum — the
 * cookie must survive the unlock → /go handoff, then die immediately).
 */
export function resolveUnlockMaxAge(ttlMin: number | null | undefined): number {
  if (ttlMin === null || ttlMin === undefined) return 60 * 30;
  if (ttlMin <= 0) return 60;
  return Math.min(ttlMin * 60, 60 * 60 * 24 * 365);
}

export function lockState(
  mode: string | null | undefined,
  secretHash: string | null | undefined,
  minAge?: number | null | undefined,
): LockGate | null {
  if (!isLockMode(mode)) return null;
  if (mode === "age") {
    return { mode, secretHash: null, minAge: Number(minAge) > 0 ? Number(minAge) : 0 };
  }
  if (!secretHash) return null;
  return { mode, secretHash, minAge: 0 };
}

/**
 * Normalize operator input into column values. Returns null values when the
 * lock is cleared. `secret` is the PLAIN secret as typed; when empty, an
 * existing hash is kept (edit path) so re-saving other fields never wipes
 * the lock — callers reject that combination on create, where there is
 * nothing to keep.
 */
export interface NormalizedLock {
  lockMode: string | null;
  lockSecretHash: string | null;
  lockSecretEnc: string | null;
}

export async function normalizeLockInput(input: {
  mode: string | null | undefined;
  secret: string | null | undefined;
  existingHash?: string | null | undefined;
  /** Existing encrypted blob — kept when the secret is unchanged. */
  existingEnc?: string | null | undefined;
}): Promise<NormalizedLock> {
  if (!isLockMode(input.mode)) {
    return { lockMode: null, lockSecretHash: null, lockSecretEnc: null };
  }
  if (input.mode === "age") {
    return { lockMode: input.mode, lockSecretHash: null, lockSecretEnc: null };
  }
  const secret = (input.secret ?? "").trim();
  if (secret) {
    const { hashPassword } = await import("@/lib/password");
    return {
      lockMode: input.mode,
      lockSecretHash: await hashPassword(secret),
      lockSecretEnc: encryptLockSecret(secret),
    };
  }
  if (input.existingHash) {
    return {
      lockMode: input.mode,
      lockSecretHash: input.existingHash,
      lockSecretEnc: input.existingEnc ?? null,
    };
  }
  return { lockMode: null, lockSecretHash: null, lockSecretEnc: null };
}

// ─── Admin reveal: the gate secret, encrypted at rest ────────────────────────
// The Argon2id hash is one-way, but the operator must be able to look the
// PIN/password up. The plain secret is stored AES-256-GCM encrypted (key
// derived from SECRET_KEY, which is NOT part of the database backup), so the
// blob alone is useless and the API never returns it.

function encKey(): Buffer {
  return crypto.scryptSync(signingKey(), "lb-lock-secret-enc", 32);
}

/** Encrypt a plain secret for `lock_secret_enc` (iv.tag.ciphertext, base64). */
export function encryptLockSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ct].map((b) => b.toString("base64")).join(".");
}

/** Decrypt `lock_secret_enc`; null when the blob is missing or undecryptable. */
export function decryptLockSecret(blob: string | null | undefined): string | null {
  if (!blob) return null;
  const [ivB, tagB, ctB] = blob.split(".");
  if (!ivB || !tagB || !ctB) return null;
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      encKey(),
      Buffer.from(ivB, "base64"),
    );
    decipher.setAuthTag(Buffer.from(tagB, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(ctB, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Wrong SECRET_KEY (rotated/restored backup) — never guess.
    return null;
  }
}

/** True when the plain visitor input unlocks this link's gate.
 *  Age gate with minAge: input is the visitor's birthdate (YYYY-MM-DD). */
export async function verifyLockSecret(
  state: LockGate,
  input: string,
): Promise<boolean> {
  if (state.mode === "age") {
    if (state.minAge <= 0) return true;
    // Strict ISO date, no lookahead values, whole-year comparison.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) return false;
    const birth = new Date(input + "T00:00:00Z");
    const now = new Date();
    if (Number.isNaN(birth.getTime()) || birth.getTime() > now.getTime()) return false;
    let age = now.getUTCFullYear() - birth.getUTCFullYear();
    const beforeBirthday =
      now.getUTCMonth() < birth.getUTCMonth() ||
      (now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() < birth.getUTCDate());
    if (beforeBirthday) age -= 1;
    return age >= state.minAge;
  }
  if (!state.secretHash) return false;
  const { verifyPassword } = await import("@/lib/password");
  return verifyPassword(input, state.secretHash);
}

function signingKey(): string {
  const key = process.env.SECRET_KEY;
  // Same fallback contract as session-token.ts: production requires an
  // explicit SECRET_KEY (it throws there), dev uses the documented default.
  return key && key !== "changeme-in-production"
    ? key
    : "linkbreeze-dev-secret-key-change-me-in-production-please";
}

function sign(data: string): string {
  return crypto.createHmac("sha256", signingKey()).update(data).digest("base64url");
}

/** Short fingerprint of the stored hash — changing the secret voids old unlocks. */
function hashFingerprint(secretHash: string | null): string {
  return crypto
    .createHash("sha256")
    .update(secretHash ?? "age")
    .digest("hex")
    .slice(0, 16);
}

/** Signed unlock proof for one link (and its current secret). */
export function createUnlockToken(
  linkId: number,
  secretHash: string | null,
): string {
  const payload = JSON.stringify({
    v: LOCK_TOKEN_VERSION,
    l: linkId,
    f: hashFingerprint(secretHash),
    exp: Date.now() + LOCK_UNLOCK_MAX_AGE * 1000,
  });
  const encoded = Buffer.from(payload, "utf8").toString("base64url");
  return `${encoded}.${sign(encoded)}`;
}

/**
 * Public origin of the incoming request: Host / x-forwarded-host header
 * first. `request.url` on the standalone `next start` server reflects the
 * internal bind address (0.0.0.0:port) — which must never leak into a
 * visitor's Location header behind a reverse proxy.
 */
export function publicOrigin(headers: Headers): string {
  const host =
    (headers.get("x-forwarded-host") || "").split(",")[0].trim() ||
    (headers.get("host") || "").trim();
  if (!host) return "";
  const proto =
    (headers.get("x-forwarded-proto") || "").split(",").pop()!.trim().toLowerCase() ||
    "https";
  return `${proto}://${host}`;
}

/** True when `token` is a valid, unexpired unlock proof for this link. */
export function verifyUnlockToken(
  token: string | undefined | null,
  linkId: number,
  secretHash: string | null,
): boolean {
  if (!token) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const encoded = token.slice(0, dot);
  const expected = sign(encoded);
  const given = token.slice(dot + 1);
  if (
    expected.length !== given.length ||
    !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given))
  ) {
    return false;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as {
      v?: number;
      l?: number;
      f?: string;
      exp?: number;
    };
    return (
      // v missing = pre-versioning cookie (30-day era) — force a re-ask.
      payload.v === LOCK_TOKEN_VERSION &&
      payload.l === linkId &&
      payload.f === hashFingerprint(secretHash) &&
      typeof payload.exp === "number" &&
      Date.now() <= payload.exp
    );
  } catch {
    return false;
  }
}
