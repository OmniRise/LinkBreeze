import { describe, it, expect } from "vitest";
import {
  ANALYTICS_PROVIDER_IDS,
  AnalyticsConfigError,
  analyticsCspSources,
  buildAnalyticsSnippet,
  cspHostForUrl,
  parseStoredAnalyticsConfig,
  resolveAnalyticsSelection,
  toAnalyticsSelection,
  validateAnalyticsProviderConfig,
  validateBaseUrl,
  validateScriptUrl,
  type Ga4Config,
  type MatomoConfig,
  type UmamiConfig,
} from "@/lib/analytics-providers";

describe("registry", () => {
  it("exposes the six providers", () => {
    expect(ANALYTICS_PROVIDER_IDS).toEqual(["ga4", "plausible", "umami", "fathom", "matomo", "custom"]);
  });

  it("normalizes raw selection values", () => {
    expect(toAnalyticsSelection("ga4")).toBe("ga4");
    expect(toAnalyticsSelection("off")).toBe("off");
    expect(toAnalyticsSelection("")).toBe("");
    expect(toAnalyticsSelection(null)).toBe("");
    // Unknown ids degrade to inherit — never a crash in the render path.
    expect(toAnalyticsSelection("malware")).toBe("");
  });
});

describe("validateAnalyticsProviderConfig", () => {
  it("accepts a GA4 measurement id and rejects junk", () => {
    expect(validateAnalyticsProviderConfig("ga4", { measurementId: "G-ABCDEF1234" })).toEqual({
      measurementId: "G-ABCDEF1234",
    });
    expect(validateAnalyticsProviderConfig("ga4", { measurementId: "GTM-AB12CD34" })).toEqual({
      measurementId: "GTM-AB12CD34",
    });
    expect(() => validateAnalyticsProviderConfig("ga4", {})).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("ga4", { measurementId: "" })).toThrow(AnalyticsConfigError);
    // Injection-unsafe payloads (quotes/newlines) cannot pass the charset.
    expect(() => validateAnalyticsProviderConfig("ga4", { measurementId: "G-abc'); evil();" })).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("ga4", { measurementId: "G-ABCD\nEVIL" })).toThrow(AnalyticsConfigError);
  });

  it("validates the Plausible domain", () => {
    expect(validateAnalyticsProviderConfig("plausible", { domain: "Example.COM" })).toEqual({ domain: "example.com" });
    expect(() => validateAnalyticsProviderConfig("plausible", { domain: "not a domain" })).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("plausible", {})).toThrow(AnalyticsConfigError);
  });

  it("defaults the Umami base URL and validates the website id", () => {
    const cfg = validateAnalyticsProviderConfig("umami", { websiteId: "01234567-89ab-cdef-0123-456789abcdef" }) as UmamiConfig;
    expect(cfg.baseUrl).toBe("https://analytics.umami.is/");
    const selfHosted = validateAnalyticsProviderConfig("umami", {
      websiteId: "abcd1234",
      baseUrl: "https://stats.example.com/send/",
    }) as UmamiConfig;
    expect(selfHosted.baseUrl).toBe("https://stats.example.com/send/");
    expect(() => validateAnalyticsProviderConfig("umami", { websiteId: "ab" })).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("umami", { websiteId: "abcd1234", baseUrl: "ftp://x.example.com" })).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("umami", { websiteId: "abcd1234", baseUrl: "https://user:pw@stats.example.com" })).toThrow(AnalyticsConfigError);
  });

  it("requires a Matomo base URL and numeric site id", () => {
    const cfg = validateAnalyticsProviderConfig("matomo", { siteId: "7", baseUrl: "https://analytics.example.com/matomo/" }) as MatomoConfig;
    expect(cfg.baseUrl).toBe("https://analytics.example.com/matomo/");
    expect(cfg.siteId).toBe("7");
    expect(() => validateAnalyticsProviderConfig("matomo", { siteId: "7" })).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("matomo", { siteId: "seven", baseUrl: "https://a.example.com" })).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("matomo", { siteId: "1", baseUrl: "javascript:alert(1)" })).toThrow(AnalyticsConfigError);
  });

  it("validates the Fathom site id", () => {
    expect(validateAnalyticsProviderConfig("fathom", { siteId: "ABCDEFGH" })).toEqual({ siteId: "ABCDEFGH" });
    expect(() => validateAnalyticsProviderConfig("fathom", { siteId: "A" })).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("fathom", { siteId: 'ABCD"><script>' })).toThrow(AnalyticsConfigError);
  });

  it("validates a custom script URL", () => {
    expect(validateAnalyticsProviderConfig("custom", { scriptUrl: "https://stats.example.com/script.js" })).toEqual({
      scriptUrl: "https://stats.example.com/script.js",
    });
    expect(() => validateAnalyticsProviderConfig("custom", {})).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("custom", { scriptUrl: "notaurl" })).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("custom", { scriptUrl: "https://u:p@evil.example.com/s.js" })).toThrow(AnalyticsConfigError);
  });

  it("accepts a custom RAW SCRIPT SNIPPET instead of a URL (legacy absorption)", () => {
    const snippet = '<script defer data-domain="example.com" src="https://plausible.io/js/script.js"></script>';
    expect(validateAnalyticsProviderConfig("custom", { script: snippet })).toEqual({ script: snippet });
    // Whitespace-only snippets are rejected; anything else passes verbatim.
    expect(() => validateAnalyticsProviderConfig("custom", { script: "   \n  " })).toThrow(AnalyticsConfigError);
    // The legacy 2000-char cap carries over from analyticsScript.
    expect(() => validateAnalyticsProviderConfig("custom", { script: "x".repeat(2001) })).toThrow(AnalyticsConfigError);
    expect(validateAnalyticsProviderConfig("custom", { script: "x".repeat(2000) })).toEqual({ script: "x".repeat(2000) });
    // Ambiguous payloads (both modes present) never pass validation.
    expect(() =>
      validateAnalyticsProviderConfig("custom", { script: snippet, scriptUrl: "https://a.example.com/b.js" }),
    ).toThrow(AnalyticsConfigError);
  });

  it("rejects non-object payloads", () => {
    expect(() => validateAnalyticsProviderConfig("ga4", null)).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("ga4", "G-ABCD1234")).toThrow(AnalyticsConfigError);
    expect(() => validateAnalyticsProviderConfig("ga4", ["G-ABCD1234"])).toThrow(AnalyticsConfigError);
  });
});

describe("buildAnalyticsSnippet", () => {
  it("GA4 emits the async gtag.js script + inline config snippet", () => {
    const html = buildAnalyticsSnippet("ga4", { measurementId: "G-ABCDEF1234" } as Ga4Config);
    expect(html).toContain('<script async src="https://www.googletagmanager.com/gtag/js?id=G-ABCDEF1234"></script>');
    expect(html).toContain("window.dataLayer = window.dataLayer || []");
    expect(html).toContain("gtag('config', 'G-ABCDEF1234')");
  });

  it("Plausible/Umami/Fathom emit a single defer script tag", () => {
    expect(buildAnalyticsSnippet("plausible", { domain: "example.com" })).toBe(
      '<script defer data-domain="example.com" src="https://plausible.io/js/script.js"></script>',
    );
    expect(buildAnalyticsSnippet("umami", { websiteId: "abcd1234", baseUrl: "https://analytics.umami.is/" })).toBe(
      '<script defer src="https://analytics.umami.is/script.js" data-website-id="abcd1234"></script>',
    );
    expect(buildAnalyticsSnippet("fathom", { siteId: "ABCDEFGH" })).toBe(
      // Expectation string mirrors the shipped snippet (see the disable note in
      // analytics-providers.ts — no integrity attribute is deliberate).
      // eslint-disable-next-line node-security/require-dependency-integrity
      '<script defer src="https://cdn.usefathom.com/script.js" data-site="ABCDEFGH"></script>',
    );
  });

  it("Matomo emits the inline _paq loader; custom emits a bare script", () => {
    const matomo = buildAnalyticsSnippet("matomo", { siteId: "7", baseUrl: "https://stats.example.com/" });
    expect(matomo).toContain("var u='https://stats.example.com/'");
    expect(matomo).toContain("_paq.push(['setTrackerUrl', u+'matomo.php'])");
    expect(matomo).toContain("_paq.push(['setSiteId', '7'])");
    expect(matomo).toContain("g.src=u+'matomo.js'");
    expect(buildAnalyticsSnippet("custom", { scriptUrl: "https://stats.example.com/x.js" })).toBe(
      '<script defer src="https://stats.example.com/x.js"></script>',
    );
    // Snippet mode injects the raw payload VERBATIM — byte-identical to the
    // legacy analyticsScript render (no wrapping markup, no escaping).
    expect(
      buildAnalyticsSnippet("custom", { script: '<script>var a=1;</script><noscript>x</noscript>' }),
    ).toBe('<script>var a=1;</script><noscript>x</noscript>');
  });
});

describe("analyticsCspSources", () => {
  it("maps each provider to its script hosts", () => {
    expect(analyticsCspSources("ga4", { measurementId: "G-A1" }).script).toEqual(["www.googletagmanager.com"]);
    expect(analyticsCspSources("plausible", { domain: "example.com" }).script).toEqual(["plausible.io"]);
    expect(analyticsCspSources("fathom", { siteId: "X" }).script).toEqual(["cdn.usefathom.com"]);
    expect(analyticsCspSources("umami", { websiteId: "w", baseUrl: "https://stats.example.com/" }).script).toEqual(["stats.example.com"]);
    expect(analyticsCspSources("matomo", { siteId: "1", baseUrl: "https://m.example.com/matomo/" }).script).toEqual(["m.example.com"]);
    expect(analyticsCspSources("custom", { scriptUrl: "https://cdn.foo.io/a.js" }).script).toEqual(["cdn.foo.io"]);
    // Snippet mode loosens NOTHING — the legacy field never touched the CSP.
    expect(analyticsCspSources("custom", { script: "<script></script>" })).toEqual({ script: [], connect: [] });
  });

  it("keeps beacon endpoints reachable via connect-src", () => {
    expect(analyticsCspSources("ga4", { measurementId: "G-A1" }).connect).toContain("*.google-analytics.com");
    expect(analyticsCspSources("plausible", { domain: "d" }).connect).toEqual(["plausible.io"]);
    expect(analyticsCspSources("umami", { websiteId: "w", baseUrl: "https://analytics.umami.is/" }).connect).toEqual(["analytics.umami.is"]);
    expect(analyticsCspSources("custom", { scriptUrl: "https://cdn.foo.io/a.js" }).connect).toEqual([]);
  });

  it("preserves an explicit port on self-hosted base URLs", () => {
    expect(cspHostForUrl("http://localhost:9000/matomo/")).toBe("localhost:9000");
    expect(analyticsCspSources("matomo", { siteId: "1", baseUrl: "http://localhost:9000/" }).script).toEqual(["localhost:9000"]);
  });
});

describe("parseStoredAnalyticsConfig", () => {
  it("parses valid stored JSON and returns null on garbage", () => {
    expect(parseStoredAnalyticsConfig("ga4", '{"measurementId":"G-ABCD1234"}')).toEqual({ measurementId: "G-ABCD1234" });
    expect(parseStoredAnalyticsConfig("ga4", "not json")).toBeNull();
    expect(parseStoredAnalyticsConfig("ga4", '{"measurementId":"bad"}')).toBeNull();
    expect(parseStoredAnalyticsConfig("ga4", null)).toBeNull();
    expect(parseStoredAnalyticsConfig("ga4", "")).toBeNull();
  });
});

describe("validateBaseUrl / validateScriptUrl", () => {
  it("normalizes trailing slashes and strips the default port", () => {
    expect(validateBaseUrl("https://stats.example.com")).toBe("https://stats.example.com/");
    expect(validateBaseUrl("https://stats.example.com/matomo")).toBe("https://stats.example.com/matomo/");
    expect(validateScriptUrl("https://cdn.example.com/a.js").startsWith("https://cdn.example.com/")).toBe(true);
  });

  it("rejects credentials, bad schemes and header-dangerous hosts", () => {
    expect(() => validateBaseUrl("https://u:p@x.example.com")).toThrow(AnalyticsConfigError);
    expect(() => validateBaseUrl("file:///etc/passwd")).toThrow(AnalyticsConfigError);
    expect(() => validateScriptUrl("https://bad host.example.com/a.js")).toThrow(AnalyticsConfigError);
    expect(() => validateScriptUrl("https://x.example.com/a.js?cb=1")).not.toThrow();
  });
});

describe("resolveAnalyticsSelection", () => {
  it("explicit per-page off wins over the instance default", () => {
    expect(
      resolveAnalyticsSelection("off", null, "ga4", '{"measurementId":"G-ABCD1234"}'),
    ).toBeNull();
  });

  it("an empty page selection inherits the default", () => {
    expect(
      resolveAnalyticsSelection("", null, "plausible", '{"domain":"example.com"}'),
    ).toEqual({ provider: "plausible", config: { domain: "example.com" } });
  });

  it("a valid page selection overrides the default", () => {
    expect(
      resolveAnalyticsSelection("ga4", '{"measurementId":"G-PAGE1234"}', "plausible", '{"domain":"example.com"}'),
    ).toEqual({ provider: "ga4", config: { measurementId: "G-PAGE1234" } });
  });

  it("a provider without a usable config resolves to nothing", () => {
    expect(resolveAnalyticsSelection("ga4", null, null, null)).toBeNull();
    expect(resolveAnalyticsSelection("ga4", "corrupt", null, null)).toBeNull();
    expect(resolveAnalyticsSelection("", null, "ga4", "corrupt")).toBeNull();
    expect(resolveAnalyticsSelection("", null, "", null)).toBeNull();
    expect(resolveAnalyticsSelection("bogus", '{"x":1}', null, null)).toBeNull();
  });
});
