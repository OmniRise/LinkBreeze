/**
 * Shared Content-Security-Policy builder.
 *
 * The static header in next.config.ts and the per-request extension in the
 * proxy (structured analytics, v1.7) MUST produce byte-identical base values:
 * when the proxy overrides the header for a public page, it rebuilds the
 * full directive list from here plus the page's provider sources, so no
 * directive is ever dropped or weakened.
 */

export interface CspOptions {
  /** DEMO_MODE frame-ancestors origin (no 'self'-only fallback). */
  frameAncestors?: string;
  /** Dev builds need 'unsafe-eval' for React's stack reconstruction. */
  dev?: boolean;
  /** EXTRA_SCRIPT_SRC entries (operator env, space-separated upstream). */
  extraScriptSrc?: string[];
  /** Structured-analytics provider sources (script-src). */
  analyticsScriptSrc?: string[];
  /** Structured-analytics provider sources (connect-src). */
  analyticsConnectSrc?: string[];
}

/** Space-join a directive's token chunks, deduplicating WITHIN the directive. */
function joinTokens(chunks: Array<string | false | undefined>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chunk of chunks) {
    if (!chunk) continue;
    for (const token of chunk.split(/\s+/)) {
      if (!token) continue;
      if (seen.has(token)) continue;
      seen.add(token);
      out.push(token);
    }
  }
  return out.join(" ");
}

/** The complete CSP header value. Directive list identical to next.config.ts. */
export function buildCspValue(opts: CspOptions = {}): string {
  const frameAncestors = opts.frameAncestors
    ? `frame-ancestors 'self' ${opts.frameAncestors}`
    : "frame-ancestors 'self'";

  const directives = [
    "default-src 'self'",
    joinTokens([
      "script-src",
      "'self'",
      "'unsafe-inline'",
      opts.dev ? "'unsafe-eval'" : false,
      (opts.extraScriptSrc ?? []).join(" "),
      (opts.analyticsScriptSrc ?? []).join(" "),
    ]),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    // Media (background videos) — same trust model as img-src: operators
    // hotlink from arbitrary https CDNs (Mixkit, etc.). Without this,
    // default-src 'self' silently blocks cross-origin <video> and the
    // gradient fallback paints instead.
    "media-src 'self' https: blob:",
    "font-src 'self' data:",
    joinTokens([
      "connect-src",
      "'self'",
      (opts.analyticsConnectSrc ?? []).join(" "),
    ]),
    // Embed iframes (#13 registry): players inline + click-to-open dialogs.
    // Location popup maps (#93): the keyless embed lives on maps.google.com
    // but redirects to www.google.com to serve tiles — both must be allowed.
    // New providers (embed follow-up): odysee.com (inline), www.tiktok.com,
    // cal.com, docs.google.com (Forms) and tally.so (click-to-open modals).
    "frame-src 'self' https://www.youtube-nocookie.com https://open.spotify.com https://player.vimeo.com https://w.soundcloud.com https://bandcamp.com https://maps.google.com https://www.google.com https://odysee.com https://www.tiktok.com https://cal.com https://docs.google.com https://tally.so",
    frameAncestors,
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ];

  return directives.join("; ");
}

/**
 * Defensive last check before a host token is concatenated into the header
 * value: CSP sources are hostnames (optionally :port, optionally *. prefixed
 * by the registry). Anything with a semicolon, comma, whitespace or control
 * character could smuggle extra directives — reject, never sanitize.
 */
export function isSafeCspSource(token: string): boolean {
  return /^(\*\.)?[A-Za-z0-9.-]+(:[0-9]{1,5})?$/.test(token);
}
