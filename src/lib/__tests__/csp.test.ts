import { describe, it, expect } from "vitest";
import { buildCspValue, isSafeCspSource } from "@/lib/csp";

/**
 * The CSP value built here MUST stay byte-compatible with the static header
 * in next.config.ts (both build through this module) — when the proxy
 * overrides the header for a public page it rebuilds the FULL value, so any
 * directive that drifts away here silently weakens the deployed policy.
 */
describe("buildCspValue", () => {
  it("produces the exact static baseline", () => {
    expect(buildCspValue()).toBe(
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "media-src 'self' https: blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "frame-src 'self' https://www.youtube-nocookie.com https://open.spotify.com https://player.vimeo.com https://w.soundcloud.com https://bandcamp.com https://maps.google.com https://www.google.com https://odysee.com https://www.tiktok.com https://cal.com https://docs.google.com https://tally.so",
        "frame-ancestors 'self'",
        "base-uri 'self'",
        "form-action 'self'",
        "object-src 'none'",
      ].join("; "),
    );
  });

  it("adds 'unsafe-eval' only in dev", () => {
    expect(buildCspValue({ dev: true })).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval';");
    expect(buildCspValue({ dev: false })).not.toContain("unsafe-eval");
  });

  it("relaxes frame-ancestors only with a DEMO origin", () => {
    expect(buildCspValue({ frameAncestors: "https://example.org" })).toContain(
      "frame-ancestors 'self' https://example.org",
    );
    expect(buildCspValue()).toContain("frame-ancestors 'self';");
  });

  it("appends operator EXTRA_SCRIPT_SRC entries to script-src", () => {
    const v = buildCspValue({ extraScriptSrc: ["plausible.io", "umami.is"] });
    expect(v).toContain("script-src 'self' 'unsafe-inline' plausible.io umami.is;");
    expect(v).toContain("connect-src 'self'");
  });

  it("appends analytics provider sources to the right directives — nothing else moves", () => {
    const v = buildCspValue({
      analyticsScriptSrc: ["www.googletagmanager.com"],
      analyticsConnectSrc: ["*.google-analytics.com", "*.analytics.google.com"],
    });
    expect(v).toContain("script-src 'self' 'unsafe-inline' www.googletagmanager.com;");
    expect(v).toContain("connect-src 'self' *.google-analytics.com *.analytics.google.com;");
    // Non-target directives untouched.
    expect(v).toContain("frame-ancestors 'self'");
    expect(v).toContain("object-src 'none'");
    expect(v).toContain("frame-src 'self' https://www.youtube-nocookie.com");
    expect(v).toContain("style-src 'self' 'unsafe-inline'");
  });

  it("combines env extras and analytics sources without duplicates", () => {
    const v = buildCspValue({
      extraScriptSrc: ["plausible.io"],
      analyticsScriptSrc: ["plausible.io", "stats.example.com"],
    });
    expect(v.match(/plausible\.io/g)?.length).toBe(1);
    expect(v).toContain("script-src 'self' 'unsafe-inline' plausible.io stats.example.com;");
  });
});

describe("isSafeCspSource", () => {
  it("accepts hosts, wildcard subdomains and host:port", () => {
    expect(isSafeCspSource("plausible.io")).toBe(true);
    expect(isSafeCspSource("*.google-analytics.com")).toBe(true);
    expect(isSafeCspSource("localhost:9000")).toBe(true);
    expect(isSafeCspSource("stats.example.com")).toBe(true);
  });

  it("rejects directive smugglers and junk", () => {
    // These would break out of the script-src token stream into new directives.
    expect(isSafeCspSource("evil.com; script-src *")).toBe(false);
    expect(isSafeCspSource("a,b")).toBe(false);
    expect(isSafeCspSource("a b")).toBe(false);
    expect(isSafeCspSource("'unsafe-inline'")).toBe(false);
    expect(isSafeCspSource("")).toBe(false);
    expect(isSafeCspSource("*.")).toBe(false);
  });
});
