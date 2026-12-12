import "server-only";

import type { NextResponse } from "next/server";
import { getPageAnalyticsBySlug, getSetting } from "@/server/queries";
import { analyticsCspSources, resolveAnalyticsSelection } from "@/lib/analytics-providers";
import { buildCspValue, isSafeCspSource } from "@/lib/csp";

/**
 * Structured analytics (v1.7): extend the public page's CSP with the page's
 * (or the instance-wide default) analytics provider's hostnames, so the
 * server-injected provider script loads without an EXTRA_SCRIPT_SRC edit.
 *
 * Trust model: sources come only from the vetted registry or from a strictly
 * validated URL host (see src/lib/analytics-providers.ts), and every token
 * passes isSafeCspSource before touching the header. No other directive is
 * modified — the base value is byte-identical to the static header from
 * next.config.ts (both build through src/lib/csp.ts).
 *
 * Best-effort by contract: any failure leaves the response untouched (the
 * static CSP applies; the provider script may be blocked, but routing and
 * the page render are never at risk).
 */
export async function applyAnalyticsCspHeaders(
  res: NextResponse,
  slug: string,
): Promise<NextResponse> {
  try {
    const [row, globalProvider, globalConfig] = await Promise.all([
      getPageAnalyticsBySlug(slug),
      getSetting("analyticsDefaultProvider"),
      getSetting("analyticsDefaultConfig"),
    ]);
    if (!row) return res;

    const resolved = resolveAnalyticsSelection(
      row.analyticsProvider,
      row.analyticsProviderConfig,
      globalProvider,
      globalConfig,
    );
    if (!resolved) return res;

    const sources = analyticsCspSources(resolved.provider, resolved.config);
    const script = sources.script.filter(isSafeCspSource);
    const connect = sources.connect.filter(isSafeCspSource);
    if (script.length === 0 && connect.length === 0) return res;

    res.headers.set(
      "Content-Security-Policy",
      buildCspValue({
        // Mirror next.config.ts's DEMO_MODE frame-ancestors relaxation.
        ...(process.env.DEMO_MODE === "true" && process.env.DEMO_FRAME_ORIGIN
          ? { frameAncestors: process.env.DEMO_FRAME_ORIGIN }
          : {}),
        // React dev mode uses eval() for stack reconstruction (same as the
        // static builder — dev pages must not lose it when we override).
        dev: process.env.NODE_ENV === "development",
        extraScriptSrc: (process.env.EXTRA_SCRIPT_SRC || "").split(/\s+/).filter(Boolean),
        analyticsScriptSrc: script,
        analyticsConnectSrc: connect,
      }),
    );
    return res;
  } catch {
    return res;
  }
}
