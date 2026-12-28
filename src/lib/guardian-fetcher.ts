/**
 * Link-guardian SSRF-safe fetcher (v1.7 wave 1).
 *
 * THE security gate for every guardian outbound check. Hard rules:
 * - http/https schemes only, credentials-in-URL rejected.
 * - DNS is resolved through a CUSTOM `lookup` that vets EVERY resolved
 *   address against isForbiddenIp (`@/lib/private-ip`) — the vetted set is
 *   the set net actually connects to, which defeats DNS rebinding (a
 *   resolve-then-connect split would let the two disagree).
 * - IP literals are vetted before any connection is attempted.
 * - NO automatic redirect following: every hop re-runs the FULL policy
 *   (scheme, credentials, host vetting) with a hop limit.
 * - Body is streamed under a hard byte cap (~1MB) with a total deadline
 *   (~5s) shared across hops.
 * - TLS: connects with rejectUnauthorized:false so EXPIRED certificates are
 *   still readable — expiry is reported as its own state, never a generic
 *   failure. CERT_HAS_EXPIRED (the handshake-time error code) is caught and
 *   mapped to the expired state as well.
 *
 * TEST/E2E SEAM: `LINKBREEZE_GUARDIAN_ALLOW_PRIVATE=1` disables the private
 * range vetting so local fixture servers on 127.0.0.1 can be checked. It
 * only ever widens the policy for the process that opts in — production
 * never sets it. Everything else (scheme, credentials, caps, deadline)
 * stays enforced.
 *
 * Pure lib module: no `@/db`, no `server-only` — unit tests drive it
 * against local fixture servers directly.
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";
import { TLSSocket } from "node:tls";
import { isForbiddenIp } from "@/lib/private-ip";

export const GUARDIAN_MAX_HOPS = 5;
export const GUARDIAN_MAX_BYTES = 1_000_000; // ~1MB body cap
export const GUARDIAN_DEADLINE_MS = 5_000; // total, shared across hops

/** Test/E2E escape hatch (see module doc). Never set in production. */
function allowPrivateForTest(): boolean {
  return process.env.LINKBREEZE_GUARDIAN_ALLOW_PRIVATE === "1";
}

/**
 * What the test seam actually widens: ONLY loopback (127/8, ::1) — enough
 * for local fixture servers — while every other private range (RFC1918,
 * CGNAT, metadata, ...) stays blocked even in test mode. Outside the seam
 * this is always false.
 */
function isSeamAllowed(ip: string): boolean {
  if (!allowPrivateForTest()) return false;
  return ip === "::1" || ip.startsWith("127.");
}

/** The single vetting decision for one resolved/literal address. */
function isBlockedAddress(ip: string): boolean {
  if (isSeamAllowed(ip)) return false;
  return isForbiddenIp(ip);
}

export type GuardianBlockCode =
  | "invalid-url"
  | "scheme"
  | "credentials"
  | "private-address"
  | "dns"
  | "timeout"
  | "too-many-hops"
  | "too-large"
  | "network";

/** Fetch-level failure with a stable code; never carries raw URLs onward. */
export class GuardianError extends Error {
  code: GuardianBlockCode;
  constructor(code: GuardianBlockCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.name = "GuardianError";
  }
}

export interface GuardianFetchResult {
  /** A response was received and the body read completed under the caps. */
  ok: boolean;
  /** Final HTTP status after redirects (null when no response ever came). */
  status: number | null;
  /** URL after the last followed redirect (null when no response came). */
  finalUrl: string | null;
  /** Page <title> parsed from the collected body sample, if present. */
  title: string | null;
  /** og:image content parsed from the collected body sample, if present. */
  ogImage: string | null;
  /** True when the response looks like a bot wall (403/429 or captcha body). */
  botWall: boolean;
  /** Number of hops followed (1 = no redirect). */
  hops: number;
  /** HTTPS only: certificate notAfter as ISO, when readable. */
  certExpiresAt: string | null;
  /** HTTPS only: the certificate is EXPIRED (its own state, not a failure). */
  certExpired: boolean;
  /** True when the body was cut off by the byte cap. */
  bodyTruncated: boolean;
  /**
   * The collected (capped) body sample. Empty for transports that never got
   * a body. Exposed for consumers that parse the payload themselves (the
   * #16 feed fetcher rides this transport and parses the feed XML).
   */
  bodySample: string;
  /** Set when the check failed at the policy/transport level. */
  error?: GuardianBlockCode;
}

// ── Bot-wall detection ──────────────────────────────────────────────────────

/**
 * Bot-wall markers that can appear in a challenge page body (lowercase
 * matching). A 403/429 status is a bot wall on its own; these markers catch
 * 200-status interstitials (Cloudflare "Just a moment", PerimeterX, ...).
 */
const BOT_WALL_BODY_MARKERS: readonly string[] = [
  "captcha",
  "cf-chl",
  "cf_chl",
  "challenge-platform",
  "challenge?origin",
  "just a moment",
  "attention required",
  "ddos protection",
  "ddos-guard",
  "perimeterx",
  "px-captcha",
  "human verification",
  "verify you are a human",
];

export function isBotWallBody(sample: string): boolean {
  const lower = sample.toLowerCase();
  return BOT_WALL_BODY_MARKERS.some((m) => lower.includes(m));
}

// ── URL policy ──────────────────────────────────────────────────────────────

/** Parse + fully vet one hop's URL. Throws GuardianError on any violation. */
export function vetGuardianUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new GuardianError("invalid-url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new GuardianError("scheme", parsed.protocol);
  }
  // Credentials embedded in the URL are both a credential-leak smell and a
  // known SSRF filter-confusion vector (userinfo can hide the real host).
  if (parsed.username || parsed.password) {
    throw new GuardianError("credentials");
  }
  if (!parsed.hostname) throw new GuardianError("invalid-url");
  // IP literals are vetted here; hostnames are vetted at lookup time
  // (inside the connection's own lookup function, so the vetted address IS
  // the connected address).
  // IP literals are vetted here (hostname-string checks cannot stop DNS
  // pointing into private space, and a literal never goes through lookup);
  // hostnames are vetted at lookup time, inside the connection's own lookup
  // function, so the vetted address IS the connected address. The test seam
  // (LINKBREEZE_GUARDIAN_ALLOW_PRIVATE=1) widens BOTH layers for loopback
  // only, so local fixture servers can be checked from tests/E2E while the
  // rest of the private space stays blocked.
  if (/^[\d.]+$/.test(parsed.hostname)) {
    if (isBlockedAddress(parsed.hostname)) {
      throw new GuardianError("private-address", "ip literal");
    }
  } else if (parsed.hostname.includes(":")) {
    const bare = parsed.hostname.replace(/^\[|\]$/g, "");
    if (isBlockedAddress(bare)) throw new GuardianError("private-address", "ip literal");
  }
  return parsed;
}

// ── Vetted lookup ───────────────────────────────────────────────────────────

type LookupCallback = (
  err: Error | null,
  address: string | LookupAddress | LookupAddress[] | null,
  family?: number,
) => void;

/**
 * The custom `lookup` handed to node:http/https. Resolves with {all: true},
 * vets EVERY returned address, then surfaces them in the shape net asked
 * for — so the addresses net connects to are exactly the addresses vetted.
 */
export function vettedLookup(
  hostname: string,
  options: { all?: boolean },
  callback: LookupCallback,
): void {
  dnsLookup(hostname, { ...options, all: true, verbatim: true }, (err, addresses) => {
    if (err) {
      callback(err, null);
      return;
    }
    const list = Array.isArray(addresses) ? addresses : [addresses as LookupAddress];
    for (const entry of list) {
      if (isBlockedAddress(entry.address)) {
        callback(new GuardianError("private-address", entry.address), null);
        return;
      }
    }
    if (options.all) {
      callback(null, list);
    } else {
      callback(null, list[0].address, list[0].family);
    }
  });
}

// ── Single hop ──────────────────────────────────────────────────────────────

interface HopOptions {
  deadlineAt: number;
}

interface HopResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  bodySample: string;
  bodyTruncated: boolean;
  locationHeader: string | null;
  certExpiresAt: string | null;
  certExpired: boolean;
}

/** Read one hop under the byte cap + remaining deadline. */
function runHop(url: URL, opts: HopOptions): Promise<HopResult> {
  return new Promise<HopResult>((resolve, reject) => {
    const remaining = opts.deadlineAt - Date.now();
    if (remaining <= 0) {
      reject(new GuardianError("timeout"));
      return;
    }

    const isHttps = url.protocol === "https:";
    const requestFn = isHttps ? httpsRequest : httpRequest;
    let settled = false;
    let body = "";
    let truncated = false;
    let certExpiresAt: string | null = null;
    let certExpired = false;

    const req = requestFn(
      url.href,
      {
        method: "GET",
        // rejectUnauthorized:false keeps EXPIRED/self-signed handshakes alive
        // so getPeerCertificate() can report the expiry as its own state.
        rejectUnauthorized: false,
        // The vetted lookup's callback type is intentionally wider than
        // node's LookupFunction (it can surface GuardianError as err); the
        // cast is the only seam — behavior matches LookupFunction exactly.
        lookup: vettedLookup as unknown as LookupFunction,
        headers: {
          // A plain, honest UA: some bot walls key on missing UA entirely.
          "user-agent": "Mozilla/5.0 (compatible; LinkBreezeGuardian/1.0)",
          accept: "text/html,application/xhtml+xml,*/*;q=0.8",
          "accept-encoding": "identity",
        },
        timeout: remaining,
      },
      (res) => {
        // Certificate facts (https only): the handshake is done by the time
        // a response exists, so the peer certificate is readable here.
        if (isHttps && res.socket instanceof TLSSocket) {
          try {
            const cert = res.socket.getPeerCertificate();
            const validTo = cert?.valid_to;
            if (typeof validTo === "string") {
              const ms = Date.parse(validTo);
              certExpiresAt = Number.isNaN(ms) ? null : new Date(ms).toISOString();
              certExpired = Number.isNaN(ms) ? false : ms <= Date.now();
            }
            // The handshake error code (e.g. CERT_HAS_EXPIRED) surfaces on
            // the socket when rejectUnauthorized is false — treat an expired
            // cert reported by TLS itself as the expired state, never a
            // generic failure.
            const authErr = String(res.socket.authorizationError ?? "");
            if (authErr.includes("CERT_HAS_EXPIRED")) certExpired = true;
          } catch {
            // unreadable cert — leave null; the check still classifies on status
          }
        }

        const headers = res.headers as Record<string, string | string[] | undefined>;
        const loc = res.headers.location;
        const locationHeader = Array.isArray(loc) ? (loc[0] ?? null) : (loc ?? null);

        let collected = 0;
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          collected += Buffer.byteLength(chunk);
          if (collected <= GUARDIAN_MAX_BYTES) body += chunk;
          else if (!truncated) {
            truncated = true;
            body = body.slice(0, GUARDIAN_MAX_BYTES);
            // Cap reached: stop downloading, we have everything we need.
            req.destroy();
          }
        });
        res.on("end", () => {
          if (settled) return;
          settled = true;
          clearTimeout(deadlineTimer);
          resolve({
            status: res.statusCode ?? 0,
            headers,
            bodySample: body,
            bodyTruncated: truncated,
            locationHeader,
            certExpiresAt,
            certExpired,
          });
        });
        res.on("error", (err) => {
          // A destroy() from the byte cap lands here — that is success.
          if (truncated && !settled) {
            settled = true;
            clearTimeout(deadlineTimer);
            resolve({
              status: res.statusCode ?? 0,
              headers,
              bodySample: body,
              bodyTruncated: true,
              locationHeader,
              certExpiresAt,
              certExpired,
            });
            return;
          }
          if (!settled) {
            settled = true;
            clearTimeout(deadlineTimer);
            reject(err);
          }
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new GuardianError("timeout"));
    });
    // Belt-and-braces deadline: the request-level `timeout` option relies on
    // the socket 'timeout' event AND destroy(err) relies on the request
    // 'error' event — neither propagates on a silently-hanging socket under
    // Bun's node:http compat (surfaced by the deadline test on the Bun
    // runtime). The timer settles the promise ITSELF, so the deadline holds
    // on every runtime; cleared at every settle point below.
    const deadlineTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      try {
        req.destroy();
      } catch {
        /* already torn down */
      }
      reject(new GuardianError("timeout"));
    }, Math.max(remaining, 1));
    req.on("error", (err) => {
      clearTimeout(deadlineTimer);
      if (settled) return;
      settled = true;
      reject(err instanceof GuardianError ? err : new GuardianError("network", err.message));
    });
    req.end();
  });
}

// ── Multi-hop entry point ───────────────────────────────────────────────────

export interface GuardianFetchOptions {
  maxHops?: number;
  maxBytes?: number;
  deadlineMs?: number;
}

/** Parse <title> from a body sample (tolerates attributes on the tag). */
export function parseTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return null;
  const title = m[1].replace(/\s+/g, " ").trim();
  return title || null;
}

/** Parse og:image content= from a body sample (both attribute orders). */
export function parseOgImage(html: string): string | null {
  const patterns = [
    /<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image["']/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

/**
 * The ONE guardian fetch. Follows redirects manually, re-running the full
 * policy per hop, under a shared deadline. Never throws for transport
 * failures — failures come back as { ok: false, error }.
 */
export async function guardianFetch(
  rawUrl: string,
  options: GuardianFetchOptions = {},
): Promise<GuardianFetchResult> {
  const maxHops = options.maxHops ?? GUARDIAN_MAX_HOPS;
  const deadlineAt = Date.now() + (options.deadlineMs ?? GUARDIAN_DEADLINE_MS);

  let currentUrl: URL;
  try {
    currentUrl = vetGuardianUrl(rawUrl);
  } catch (err) {
    return failure(err);
  }

  let hops = 0;
  let last: HopResult | null = null;
  let certExpiresAt: string | null = null;
  let certExpired = false;

  while (hops < maxHops) {
    try {
      last = await runHop(currentUrl, { deadlineAt });
    } catch (err) {
      return failure(err);
    }
    hops += 1;
    if (last.certExpiresAt) certExpiresAt = last.certExpiresAt;
    if (last.certExpired) certExpired = true;

    const isRedirect = last.status >= 300 && last.status < 400 && !!last.locationHeader;
    if (!isRedirect) break;

    let next: URL;
    try {
      next = vetGuardianUrl(new URL(last.locationHeader!, currentUrl).href);
    } catch (err) {
      // A redirect to a disallowed target: report what policy blocked.
      return failure(err);
    }
    currentUrl = next;
  }

  if (!last) {
    // Unreachable in practice (the loop always runs at least one hop or
    // returns), but keeps the type narrow for the code below.
    return emptyResult("network");
  }

  if (
    hops >= maxHops &&
    last.status >= 300 &&
    last.status < 400 &&
    last.locationHeader
  ) {
    return {
      ...emptyResult("too-many-hops"),
      status: last.status,
      finalUrl: currentUrl.href,
      hops,
      bodySample: last.bodySample,
      certExpiresAt,
      certExpired,
    };
  }

  const bodySample = last.bodySample;
  const botWall =
    last.status === 403 ||
    last.status === 429 ||
    (last.status >= 200 && last.status < 300 && isBotWallBody(bodySample));

  return {
    ok: last.status >= 200 && last.status < 400,
    status: last.status,
    finalUrl: currentUrl.href,
    title: parseTitle(bodySample),
    ogImage: parseOgImage(bodySample),
    botWall,
    hops,
    certExpiresAt,
    certExpired,
    bodyTruncated: last.bodyTruncated,
    bodySample,
  };
}

function emptyResult(error: GuardianBlockCode): GuardianFetchResult {
  return {
    ok: false,
    status: null,
    finalUrl: null,
    title: null,
    ogImage: null,
    botWall: false,
    hops: 0,
    certExpiresAt: null,
    certExpired: false,
    bodyTruncated: false,
    bodySample: "",
    error,
  };
}

function failure(err: unknown): GuardianFetchResult {
  if (err instanceof GuardianError) return emptyResult(err.code);
  const msg = err instanceof Error ? err.message : String(err);
  // Map common transport failures onto stable codes.
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return emptyResult("dns");
  if (/ECONNREFUSED/i.test(msg)) return emptyResult("network");
  return emptyResult("network");
}

// ── Classification (pure; shared by the scheduler and tests) ────────────────

export type GuardianHealth = "ok" | "broken" | "unknown" | "cert_expired";

/**
 * Map a fetch result to the link's health state.
 * - Expired certificate = its OWN state (never a generic failure).
 * - Bot walls (403/429/captcha) = unknown, NEVER broken.
 * - Confirmed-dead = 404/410 or definitive transport death (DNS NXDOMAIN,
 *   connection refused). Ambiguous outcomes (timeouts, 5xx, private-range
 *   refusals) stay unknown.
 */
export function classifyGuardianResult(
  result: GuardianFetchResult,
): { health: GuardianHealth; error?: GuardianBlockCode } {
  if (result.certExpired) return { health: "cert_expired" };
  if (result.botWall) return { health: "unknown" };
  if (result.ok && result.status !== null && result.status >= 200 && result.status < 400) {
    return { health: "ok" };
  }
  if (result.status === 404 || result.status === 410) return { health: "broken" };
  if (result.status !== null && result.status >= 500) return { health: "unknown" };
  // No response (or a 4xx we didn't classify): DNS NXDOMAIN / connection
  // refused are confirmed-dead; everything else is ambiguous.
  if (result.error === "dns") return { health: "broken", error: result.error };
  if (result.error === "network") return { health: "broken", error: result.error };
  if (result.error !== undefined) return { health: "unknown", error: result.error };
  // Got a response with an unusual 4xx (401/405/...): the resource exists.
  if (result.status !== null && result.status >= 400) return { health: "ok" };
  return { health: "unknown" };
}
