import {
  buildThemeStyleBlock,
  resolveBackground,
  type ThemeInput,
} from "@/lib/theme-tokens";

/**
 * Themed "temporarily unavailable" page (link guardian safe fallback).
 *
 * Served by /go/:id INSTEAD of the redirect when the operator enabled the
 * per-link fallback AND the guardian has confirmed the destination dead
 * (health_status = 'broken'). Pure string builder — no DB, no react-dom —
 * so route handlers and tests can call it directly.
 *
 * Public surface = English-only by repo precedent (no next-intl).
 */

export function buildUnavailablePage(options: {
  link: { title: string };
  pageSlug?: string | null;
  theme: ThemeInput | null;
  /** Origin of the request, for the "back to page" link. */
  origin: string;
}): string {
  const { link, pageSlug, theme, origin } = options;

  const styleBlock = theme ? buildThemeStyleBlock(theme) : "";
  const background = theme ? resolveBackground(theme) : "var(--lb-bg, #0a0820)";

  const backHref = pageSlug ? `${origin}/${pageSlug}` : origin;
  const backLabel = pageSlug
    ? `Back to ${pageSlug}`
    : "Back to the page";

  // Escape operator-controlled text (the link title) for safe HTML output.
  const escTitle = esc(link.title);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${escTitle} is temporarily unavailable</title>
<style>${styleBlock}</style>
<style>
  html, body { margin: 0; padding: 0; min-height: 100%; }
  body {
    background: ${background};
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--lb-font, sans-serif);
    color: var(--lb-text, #eaeaea);
    padding: 24px;
    box-sizing: border-box;
  }
  .lb-unavailable-card {
    max-width: 26rem;
    width: 100%;
    text-align: center;
    background: var(--lb-card-bg, rgba(255,255,255,0.06));
    border: var(--lb-border-width, 1px) solid var(--lb-card-border, rgba(167,139,250,0.16));
    border-radius: var(--lb-card-radius, 16px);
    padding: 2rem 1.5rem;
    opacity: 0.9;
  }
  .lb-unavailable-glyph { font-size: 2rem; line-height: 1; margin-bottom: 0.75rem; opacity: 0.7; }
  .lb-unavailable-title {
    font-size: calc(var(--lb-font-size, 16px) + 4px);
    font-weight: var(--lb-font-weight, 600);
    margin: 0 0 0.5rem;
  }
  .lb-unavailable-body { font-size: var(--lb-font-size, 16px); color: var(--lb-text-muted, rgba(234,234,234,0.7)); margin: 0 0 1.25rem; }
  .lb-unavailable-back {
    display: inline-block;
    font-size: calc(var(--lb-font-size, 16px) - 2px);
    color: var(--lb-btn-text, #fff);
    background: var(--lb-accent, #533fd6);
    text-decoration: none;
    padding: calc(var(--lb-btn-padding-y, 10px) * 0.8) calc(var(--lb-btn-padding-x, 20px) * 1.2);
    border-radius: var(--lb-card-radius, 16px);
  }
</style>
</head>
<body>
  <main class="lb-unavailable-card" role="main">
    <div class="lb-unavailable-glyph" aria-hidden="true">&#9203;</div>
    <h1 class="lb-unavailable-title">Temporarily unavailable</h1>
    <p class="lb-unavailable-body">The destination behind &ldquo;${escTitle}&rdquo; is not responding right now. Please try again later.</p>
    <a class="lb-unavailable-back" href="${esc(backHref)}">${esc(backLabel)}</a>
  </main>
</body>
</html>`;
}

/** Escape attribute/HTML text (same shape as build-link-card's esc). */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
