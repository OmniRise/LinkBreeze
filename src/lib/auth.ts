import "server-only";
import { cookies, headers } from "next/headers";
import {
  createToken,
  verifyToken,
  type SessionPayload,
} from "@/lib/session-token";
import { resolveSessionLimits } from "@/lib/session-limits";
import { getSetting } from "@/server/queries";

const SESSION_COOKIE = "lb_session";

export type { SessionPayload };

/**
 * Determine whether the current request was made over HTTPS.
 *
 * LinkBreeze is commonly accessed over plain HTTP on a LAN IP (e.g.
 * http://192.168.1.50:3000 or http://truenas:3000/docker). In production mode
 * a cookie flagged `secure` is silently rejected by the browser over HTTP,
 * which means the session is never set and the user is stuck on the login
 * page forever (GitHub issue #70).
 *
 * Instead of tying the flag to NODE_ENV, we inspect the actual transport:
 *   - X-Forwarded-Proto: https  → behind a TLS-terminating proxy (Caddy, nginx, Cloudflare)
 *   - Explicit https://         → direct HTTPS
 * Everything else (bare HTTP, LAN IP without proxy) gets a non-secure cookie
 * so login actually works. When a reverse proxy IS in front, it sends
 * X-Forwarded-Proto and we correctly upgrade to Secure.
 */
async function isHttps(): Promise<boolean> {
  const h = await headers();
  // x-forwarded-proto is the standard header set by reverse proxies.
  const xfp = h.get("x-forwarded-proto");
  if (xfp) {
    // The nearest trusted proxy APPENDS its value — the last hop is the
    // trustworthy one (left-most is client-spoofable).
    return xfp.split(",").pop()!.trim().toLowerCase() === "https";
  }
  return false;
}

/**
 * Read and verify the session cookie. Returns the session payload or null.
 * Checks the password version against the DB — if the password was changed
 * since this token was issued, the token is treated as invalid.
 *
 * When DEMO_AUTO_LOGIN=true, returns a mock session without checking cookies,
 * so visitors land directly on the dashboard without a login wall.
 */
export async function getSession(): Promise<SessionPayload | null> {
  if (process.env.DEMO_AUTO_LOGIN === "true") {
    return {
      userId: 1,
      username: "demo",
      exp: Date.now() + 86400000,
      pv: 0,
      role: "admin",
    };
  }

  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const payload = verifyToken(token);
  if (!payload) return null;

  // Verify password version — invalidates sessions after password change.
  // Deliberately does NOT clear the cookie here: getSession() runs inside
  // Server Component renders, where cookies().set() throws in Next 15/16
  // (a stale-pv cookie used to hard-lock the admin out of every page
  // INCLUDING /login). Returning null is enough — the proxy redirects to
  // /login and the next successful login overwrites the cookie.
  const currentVersion = Number(await getSetting("sessionVersion")) || 0;
  if (payload.pv !== currentVersion) {
    return null;
  }

  // #124 follow-up: idle timeout + disabled-account recheck. Idle is
  // ACTION-based (locked design): only server-action requests refresh the
  // idle clock — plain page loads keep checking it but never extend it.
  try {
    const q = await import("@/server/queries");
    const [user, limits] = await Promise.all([
      q.getUserById(payload.userId),
      q.getSessionLimitSources(payload.userId),
    ]);
    if (!user || user.status === "disabled") return null;
    const resolved = resolveSessionLimits(limits);
    if (user.lastSeenAt) {
      const lastSeen = Date.parse(user.lastSeenAt.replace(" ", "T") + "Z");
      if (Number.isFinite(lastSeen) && Date.now() - lastSeen > resolved.idleMinutes * 60_000) {
        return null; // idle timeout — re-authenticate
      }
      // Throttle: at most one write per minute per user.
      if (Date.now() - lastSeen >= 60_000) {
        const h = await headers();
        if (h.get("next-action")) {
          await q.touchUserLastSeen(payload.userId);
        }
      }
    } else {
      // First request after the feature shipped — start the clock.
      const h = await headers();
      if (h.get("next-action")) await q.touchUserLastSeen(payload.userId);
    }
  } catch {
    // Never let lifetime bookkeeping break an otherwise valid session.
  }

  return payload;
}

/**
 * Build the signed session cookie config WITHOUT touching the cookie store —
 * for Route Handlers that must attach it to a hand-built NextResponse
 * (cookies().set is lost on self-constructed redirect responses there).
 */
export async function buildSessionCookie(
  userId: number,
  username: string,
): Promise<{ name: string; value: string; httpOnly: boolean; sameSite: "lax"; secure: boolean; path: string; maxAge: number }> {
  const pv = Number(await getSetting("sessionVersion")) || 0;
  // #124: stamp the role claim from the DB so admin-only actions can trust it.
  const { getUserById, getSessionLimitSources, touchUserLastSeen } = await import("@/server/queries");
  const [user, limits] = await Promise.all([
    getUserById(userId),
    getSessionLimitSources(userId),
  ]);
  const role = user?.role ?? "admin";
  // Restart the idle clock at authentication time (login deadlock, reported
  // by @stuff-by-rene). last_seen_at is normally refreshed inside getSession()
  // — but only AFTER its idle check passes. Once the clock goes stale past the
  // idle limit, a successful login minted a valid cookie while every following
  // request failed the stale-clock check, and the refresh path was
  // unreachable: permanent lockout with no visible error (the audit log even
  // shows login.success). Minting a session IS activity, so touch here — this
  // covers every minting path (password, TOTP + trusted device, setup,
  // /api/setup, OIDC callback).
  if (user) {
    try {
      await touchUserLastSeen(userId);
    } catch {
      // Lifetime bookkeeping must never block a legitimate login.
    }
  }
  const { resolveSessionLimits } = await import("@/lib/session-limits");
  // Absolute lifetime comes from the effective per-user/role/global max, not
  // the built-in constant (existing tokens keep their mint-time exp until
  // they re-mint).
  const maxSeconds = Math.max(60, Math.min(resolveSessionLimits(limits).maxHours * 3600, 60 * 60 * 24 * 365));
  const payload: SessionPayload = {
    userId,
    username,
    exp: Date.now() + maxSeconds * 1000,
    pv,
    role,
  };
  const token = createToken(payload);
  const secure = await isHttps();
  return {
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: maxSeconds,
  };
}

/**
 * Set a signed, httpOnly session cookie.
 */
export async function createSession(userId: number, username: string): Promise<void> {
  const store = await cookies();
  const cookie = await buildSessionCookie(userId, username);
  store.set(cookie.name, cookie.value, {
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    secure: cookie.secure,
    path: cookie.path,
    maxAge: cookie.maxAge,
  });
}

/**
 * Clear the session cookie.
 */
export async function destroySession(): Promise<void> {
  const store = await cookies();
  const secure = await isHttps();
  store.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 0,
  });
}

/**
 * Hash a password with Argon2id (#76) and verify against either Argon2id or
 * legacy bcrypt hashes. The primitives live in `@/lib/password` (pure, no
 * server-only import) so tests can exercise them directly; re-exported here
 * because every action imports them from this module.
 */
export {
  hashPassword,
  verifyPassword,
  isLegacyBcryptHash,
} from "@/lib/password";
