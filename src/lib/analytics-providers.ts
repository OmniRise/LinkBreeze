/**
 * Structured analytics injection (v1.7 wave 1) — provider registry.
 *
 * A UI-configurable companion to the legacy `analyticsScript` free-text
 * field: the owner picks a vetted provider per page (or an instance-wide
 * default), the page injects the provider's canonical snippet server-side,
 * and the proxy extends the page's CSP `script-src`/`connect-src` with the
 * provider's hostnames — no EXTRA_SCRIPT_SRC env edits, no raw code.
 *
 * SECURITY CONTRACT (do not weaken):
 * - Every id/url field is charset-validated here BEFORE it is stored or
 *   interpolated into an HTML attribute / inline script / CSP header value.
 *   Ids land inside single-quoted JS strings and double-quoted attributes;
 *   the charsets below cannot contain quotes, backslashes, `<`, whitespace
 *   or newlines, so no escaping is possible at the consumers.
 * - CSP sources are derived ONLY from this registry (fixed vendor hosts) or
 *   from a parsed http(s) URL's hostname (self-hosted Matomo/Umami/custom).
 *   Hostnames are re-checked against a strict host charset before they are
 *   concatenated into the header value. The custom provider's raw-snippet
 *   mode adds NO sources at all — it inherits the legacy analyticsScript
 *   trust model (operator-managed EXTRA_SCRIPT_SRC), never a wider header.
 * - Injection happens exclusively for real pageviews: bots and the owner's
 *   authenticated views are skipped (same gating as recordPageview).
 */

export const ANALYTICS_PROVIDER_IDS = [
  "ga4",
  "plausible",
  "umami",
  "fathom",
  "matomo",
  "custom",
] as const;

export type AnalyticsProviderId = (typeof ANALYTICS_PROVIDER_IDS)[number];

/** Explicit per-page opt-OUT (wins over the instance-wide default). */
export const ANALYTICS_OFF = "off";

/** Per-page column value: '' (inherit) | 'off' | provider id. */
export type AnalyticsSelection = "" | "off" | AnalyticsProviderId;

export function isAnalyticsProviderId(v: string): v is AnalyticsProviderId {
  return (ANALYTICS_PROVIDER_IDS as readonly string[]).includes(v);
}

/** Normalize a raw per-page/settings provider value into a safe selection. */
export function toAnalyticsSelection(v: string | null | undefined): AnalyticsSelection {
  if (!v) return "";
  if (v === ANALYTICS_OFF) return ANALYTICS_OFF;
  return isAnalyticsProviderId(v) ? v : "";
}

// ─── Config shapes ───────────────────────────────────────────────────────────

export interface Ga4Config { measurementId: string }
export interface PlausibleConfig { domain: string }
export interface UmamiConfig { websiteId: string; baseUrl: string }
export interface FathomConfig { siteId: string }
export interface MatomoConfig { siteId: string; baseUrl: string }
/**
 * Custom provider, two modes (v1.7 wave 2 — legacy free-script absorption):
 * - URL mode `{ scriptUrl }`: the shipped behavior — LinkBreeze emits
 *   `<script defer src="…">` and the URL's host rides the CSP allowlist.
 * - Snippet mode `{ script }`: a raw script/HTML snippet stored verbatim
 *   and injected server-side exactly the way the legacy `analyticsScript`
 *   field was (raw render, no CSP additions — the operator's EXTRA_SCRIPT_SRC
 *   covers the snippet's own hosts, same trust model as before).
 */
export interface CustomScriptUrlConfig { scriptUrl: string }
export interface CustomScriptSnippetConfig { script: string }
export type CustomScriptConfig =
  | CustomScriptUrlConfig
  | CustomScriptSnippetConfig;

export type AnalyticsProviderConfig =
  | Ga4Config
  | PlausibleConfig
  | UmamiConfig
  | FathomConfig
  | MatomoConfig
  | CustomScriptConfig;

// ─── Validation ──────────────────────────────────────────────────────────────

/** Hostname label used both for config base URLs and CSP source output. */
const HOST_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*$/;
const PORT_RE = /^[0-9]{1,5}$/;
// GA4 measurement ids / GTM container ids (they land inside a JS string).
const GA4_ID_RE = /^(G-[A-Za-z0-9]{4,16}|GTM-[A-Za-z0-9]{4,16})$/;
// Plausible tracks a domain (they land inside an attribute / query string).
const DOMAIN_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/;
// Umami website ids are UUID-ish strings.
const UMAMI_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
// Fathom site ids are alphanumeric tokens.
const FATHOM_ID_RE = /^[A-Za-z0-9]{2,64}$/;
// Matomo site ids are numeric.
const MATOMO_ID_RE = /^[0-9]{1,10}$/;

export class AnalyticsConfigError extends Error {}

function requireObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new AnalyticsConfigError("Config must be a JSON object");
  }
  return raw as Record<string, unknown>;
}

function requireString(obj: Record<string, unknown>, key: string, label: string): string {
  const v = obj[key];
  if (typeof v !== "string" || v.trim() === "") {
    throw new AnalyticsConfigError(`${label} is required`);
  }
  return v.trim();
}

/**
 * Validate + normalize a base URL (self-hosted Matomo/Umami). Returns the
 * origin-plus-path with a trailing slash (Matomo's snippet style), or throws.
 * Credentials in the URL are rejected; the hostname must be a plain host
 * (optionally :port) so it can ride in a CSP header.
 */
export function validateBaseUrl(raw: string, label = "Base URL"): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AnalyticsConfigError(`${label} must be a valid URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new AnalyticsConfigError(`${label} must use http(s)`);
  }
  if (url.username || url.password) {
    throw new AnalyticsConfigError(`${label} must not contain credentials`);
  }
  if (!HOST_RE.test(url.hostname) || (url.port && !PORT_RE.test(url.port))) {
    throw new AnalyticsConfigError(`${label} has an invalid host`);
  }
  if (!/^[A-Za-z0-9\-._~!$&'()*+,;=:@/]*$/.test(url.pathname)) {
    throw new AnalyticsConfigError(`${label} has an invalid path`);
  }
  return url.origin + (url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "")) + "/";
}

/**
 * Validate + normalize a custom analytics script URL. Returns the absolute
 * href; the hostname is separately extractable via cspHostForUrl.
 */
export function validateScriptUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AnalyticsConfigError("Script URL must be a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new AnalyticsConfigError("Script URL must use http(s)");
  }
  if (url.username || url.password) {
    throw new AnalyticsConfigError("Script URL must not contain credentials");
  }
  if (!HOST_RE.test(url.hostname) || (url.port && !PORT_RE.test(url.port))) {
    throw new AnalyticsConfigError("Script URL has an invalid host");
  }
  if (!/^[A-Za-z0-9\-._~!$&'()*+,;=:@/?#[\]%]*$/.test(url.href)) {
    throw new AnalyticsConfigError("Script URL contains unsupported characters");
  }
  return url.href;
}

/** The CSP-safe source token for a URL's host (host or host:port). */
export function cspHostForUrl(raw: string): string {
  const url = new URL(raw);
  return url.port ? `${url.hostname}:${url.port}` : url.hostname;
}

/**
 * Validate a provider's config payload (already JSON-parsed). Throws
 * AnalyticsConfigError with an operator-readable message on any problem.
 */
export function validateAnalyticsProviderConfig(
  provider: AnalyticsProviderId,
  raw: unknown,
): AnalyticsProviderConfig {
  const obj = requireObject(raw);
  switch (provider) {
    case "ga4": {
      // GA4/GTM ids are upper-case prefixed tokens; normalize so a lowercase
      // paste still validates (and the injected snippet matches the vendor).
      const measurementId = requireString(obj, "measurementId", "GA4 measurement ID").toUpperCase();
      if (!GA4_ID_RE.test(measurementId)) {
        throw new AnalyticsConfigError("GA4 measurement ID must look like G-XXXXXXXXXX (or GTM-XXXXXXX)");
      }
      return { measurementId };
    }
    case "plausible": {
      const domain = requireString(obj, "domain", "Plausible domain").toLowerCase();
      if (!DOMAIN_RE.test(domain)) {
        throw new AnalyticsConfigError("Plausible domain must be a hostname like example.com");
      }
      return { domain };
    }
    case "umami": {
      const websiteId = requireString(obj, "websiteId", "Umami website ID");
      if (!UMAMI_ID_RE.test(websiteId)) {
        throw new AnalyticsConfigError("Umami website ID must be 8-64 letters, digits or hyphens");
      }
      const baseUrlRaw = obj.baseUrl;
      const baseUrl = baseUrlRaw == null || (typeof baseUrlRaw === "string" && baseUrlRaw.trim() === "")
        ? "https://analytics.umami.is/"
        : validateBaseUrl(String(baseUrlRaw), "Umami base URL");
      return { websiteId, baseUrl };
    }
    case "fathom": {
      const siteId = requireString(obj, "siteId", "Fathom site ID");
      if (!FATHOM_ID_RE.test(siteId)) {
        throw new AnalyticsConfigError("Fathom site ID must be 2-64 letters or digits");
      }
      return { siteId };
    }
    case "matomo": {
      const siteId = requireString(obj, "siteId", "Matomo site ID");
      if (!MATOMO_ID_RE.test(siteId)) {
        throw new AnalyticsConfigError("Matomo site ID must be numeric");
      }
      const baseUrlRaw = obj.baseUrl;
      if (baseUrlRaw == null || (typeof baseUrlRaw === "string" && baseUrlRaw.trim() === "")) {
        throw new AnalyticsConfigError("Matomo base URL is required");
      }
      const baseUrl = validateBaseUrl(String(baseUrlRaw), "Matomo base URL");
      return { siteId, baseUrl };
    }
    case "custom": {
      // Two mutually exclusive modes: a raw snippet (script) or a URL
      // (scriptUrl). The snippet keeps the legacy field's 2000-char cap and
      // is stored verbatim (only whitespace-only values rejected); the URL
      // goes through the strict validator. Both present = config error, so
      // an ambiguous payload can never reach the injection path.
      const snippet = typeof obj.script === "string" ? obj.script : "";
      const urlRaw = typeof obj.scriptUrl === "string" ? obj.scriptUrl.trim() : "";
      if (snippet.trim() !== "" && urlRaw !== "") {
        throw new AnalyticsConfigError("Use either a script snippet or a script URL — not both");
      }
      if (snippet.trim() !== "") {
        if (snippet.length > 2000) {
          throw new AnalyticsConfigError("Script snippet must be 2000 characters or less");
        }
        return { script: snippet };
      }
      const scriptUrl = validateScriptUrl(requireString(obj, "scriptUrl", "Script URL"));
      return { scriptUrl };
    }
  }
}

/**
 * Parse a stored config JSON string into a validated provider config.
 * Returns null when the payload is absent/unparseable (never throws — a
 * corrupt row must not break the public page render or the proxy).
 */
export function parseStoredAnalyticsConfig(
  provider: AnalyticsProviderId,
  raw: string | null | undefined,
): AnalyticsProviderConfig | null {
  if (raw == null || raw.trim() === "") return null;
  try {
    return validateAnalyticsProviderConfig(provider, JSON.parse(raw));
  } catch {
    return null;
  }
}

// ─── Canonical provider defaults (docs-quality URLs from the vendors) ────────

const GA4_SCRIPT_SRC = "https://www.googletagmanager.com/gtag/js";
const PLAUSIBLE_SCRIPT_SRC = "https://plausible.io/js/script.js";
const FATHOM_SCRIPT_SRC = "https://cdn.usefathom.com/script.js";

/**
 * Build the provider's canonical snippet HTML. Ids/URLs are already
 * charset-validated (see the security contract above), so interpolation is
 * safe without further escaping.
 */
export function buildAnalyticsSnippet(
  provider: AnalyticsProviderId,
  config: AnalyticsProviderConfig,
): string {
  switch (provider) {
    case "ga4": {
      const { measurementId } = config as Ga4Config;
      return (
        `<script async src="${GA4_SCRIPT_SRC}?id=${measurementId}"></script>` +
        `<script>window.dataLayer = window.dataLayer || [];function gtag(){dataLayer.push(arguments);}gtag('js', new Date());gtag('config', '${measurementId}');</script>`
      );
    }
    case "plausible": {
      const { domain } = config as PlausibleConfig;
      return `<script defer data-domain="${domain}" src="${PLAUSIBLE_SCRIPT_SRC}"></script>`;
    }
    case "umami": {
      const { websiteId, baseUrl } = config as UmamiConfig;
      return `<script defer src="${baseUrl}script.js" data-website-id="${websiteId}"></script>`;
    }
    case "fathom": {
      const { siteId } = config as FathomConfig;
      // No integrity attribute on purpose: the loader URL is a fixed CDN script
      // the operator opts into, and a content hash would break on every vendor
      // deploy. Exposure is bounded by the per-page CSP script-src allowlist.
      // eslint-disable-next-line node-security/require-dependency-integrity
      return `<script defer src="${FATHOM_SCRIPT_SRC}" data-site="${siteId}"></script>`;
    }
    case "matomo": {
      const { siteId, baseUrl } = config as MatomoConfig;
      return (
        `<script>var _paq = window._paq = window._paq || [];` +
        `_paq.push(['trackPageView']);_paq.push(['enableLinkTracking']);` +
        `(function() {var u='${baseUrl}';_paq.push(['setTrackerUrl', u+'matomo.php']);` +
        `_paq.push(['setSiteId', '${siteId}']);` +
        `var d=document, g=d.createElement('script'), s=d.getElementsByTagName('script')[0];` +
        `g.async=true; g.src=u+'matomo.js'; s.parentNode.insertBefore(g,s);})();</script>`
      );
    }
    case "custom": {
      const custom = config as CustomScriptConfig;
      // Snippet mode: inject the raw snippet verbatim — byte-identical to how
      // the legacy analyticsScript field was rendered (see the public page's
      // legacy block and 0051 for the migration semantics).
      if ("script" in custom) return custom.script;
      const { scriptUrl } = custom;
      return `<script defer src="${scriptUrl}"></script>`;
    }
  }
}

/**
 * The CSP source tokens the provider needs, classified by directive. These
 * are APPENDED to the existing script-src / connect-src of the public page —
 * no other directive is touched.
 */
export function analyticsCspSources(
  provider: AnalyticsProviderId,
  config: AnalyticsProviderConfig,
): { script: string[]; connect: string[] } {
  switch (provider) {
    case "ga4":
      // Script host is fixed; beacons POST to the Google Analytics endpoints.
      return { script: ["www.googletagmanager.com"], connect: ["*.google-analytics.com", "*.analytics.google.com"] };
    case "plausible":
      // Plausible beacons POST to plausible.io/api/event on the script host.
      return { script: ["plausible.io"], connect: ["plausible.io"] };
    case "umami": {
      const host = cspHostForUrl((config as UmamiConfig).baseUrl);
      // Umami sends to <base>/api/send on the script host.
      return { script: [host], connect: [host] };
    }
    case "fathom":
      return { script: ["cdn.usefathom.com"], connect: ["cdn.usefathom.com"] };
    case "matomo": {
      const host = cspHostForUrl((config as MatomoConfig).baseUrl);
      // matomo.js + matomo.php (beacon) share the self-hosted base host.
      return { script: [host], connect: [host] };
    }
    case "custom": {
      const custom = config as CustomScriptConfig;
      // Snippet mode adds NOTHING to the CSP — the legacy analyticsScript
      // field never loosened the header either (the operator's
      // EXTRA_SCRIPT_SRC covers the snippet's own hosts). Do not change this.
      if ("script" in custom) return { script: [], connect: [] };
      const url = custom.scriptUrl;
      return { script: [cspHostForUrl(url)], connect: [] };
    }
  }
}

// ─── Resolution (per-page override vs instance-wide default) ─────────────────

export interface ResolvedAnalytics {
  provider: AnalyticsProviderId;
  config: AnalyticsProviderConfig;
}

/**
 * Resolve the effective analytics for a page.
 * - page selection 'off' → null (explicit per-page opt-out)
 * - page selection set   → page config (validated; corrupt → null)
 * - page selection ''    → instance-wide default (same rules)
 * A selected provider with a missing/invalid config resolves to null.
 */
export function resolveAnalyticsSelection(
  pageProvider: string | null | undefined,
  pageConfigRaw: string | null | undefined,
  globalProvider: string | null | undefined,
  globalConfigRaw: string | null | undefined,
): ResolvedAnalytics | null {
  const selection = toAnalyticsSelection(pageProvider);
  const usePage = selection !== "";
  const provider = usePage ? selection : toAnalyticsSelection(globalProvider);
  if (provider === "" || provider === ANALYTICS_OFF) return null;
  const config = parseStoredAnalyticsConfig(provider, usePage ? pageConfigRaw : globalConfigRaw);
  if (!config) return null;
  return { provider, config };
}
