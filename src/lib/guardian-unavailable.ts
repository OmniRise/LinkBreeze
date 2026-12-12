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
    font-family: var(--lb-card-font, var(--lb-font, sans-serif));
    color: var(--lb-text, #eaeaea);
    padding: 24px;
    box-sizing: border-box;
    -webkit-font-smoothing: antialiased;
  }
  /* Quiet pause: open centered column — no boxed card. */
  .lb-unavailable-card {
    max-width: 26.5rem;
    width: 100%;
    text-align: center;
    animation: lb-rise .7s cubic-bezier(.22, 1, .36, 1) both;
  }
  .lb-unavailable-glyph {
    width: 76px;
    height: 76px;
    margin: 0 auto 1.75rem;
    border-radius: 22px;
    background: var(--lb-card-bg, rgba(255, 255, 255, .045));
    border: var(--lb-border-width, 1px) solid var(--lb-card-border, rgba(255, 255, 255, .09));
    display: flex;
    align-items: center;
    justify-content: center;
    animation: lb-breathe 4.5s ease-in-out infinite;
  }
  .lb-unavailable-glyph svg {
    width: 34px;
    height: 34px;
    stroke: var(--lb-accent, #a78bfa);
    display: block;
  }
  .lb-unavailable-title {
    font-size: calc(var(--lb-font-size, 16px) + 9px);
    font-weight: 650;
    letter-spacing: -.02em;
    line-height: 1.25;
    margin: 0 0 .7rem;
  }
  .lb-unavailable-body {
    font-size: var(--lb-font-size, 16px);
    line-height: 1.6;
    color: var(--lb-text-muted, rgba(234, 234, 234, .7));
    margin: 0 0 2rem;
  }
  .lb-unavailable-who {
    display: block;
    font-size: calc(var(--lb-font-size, 16px) - 4px);
    letter-spacing: .08em;
    text-transform: uppercase;
    color: var(--lb-text-muted, rgba(234, 234, 234, .55));
    margin-bottom: 1.4rem;
  }
  .lb-unavailable-back {
    display: inline-block;
    font-size: calc(var(--lb-font-size, 16px) - 2px);
    color: var(--lb-text-muted, rgba(234, 234, 234, .7));
    text-decoration: none;
    border-bottom: 1px solid transparent;
    padding-bottom: 2px;
    transition: color .2s ease, border-color .2s ease;
  }
  .lb-unavailable-back:hover { color: var(--lb-text, #eaeaea); border-color: currentColor; }
  @keyframes lb-rise { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
  @keyframes lb-breathe { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.05); } }
  @media (prefers-reduced-motion: reduce) {
    .lb-unavailable-card, .lb-unavailable-glyph { animation: none; }
    .lb-unavailable-back { transition: none; }
  }
</style>
</head>
<body>
  <main class="lb-unavailable-card" role="main">
    <div class="lb-unavailable-glyph" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round">
        <circle cx="12" cy="12" r="9"/><path d="M9.5 9v6M14.5 9v6"/>
      </svg>
    </div>
    <h1 class="lb-unavailable-title">Temporarily unavailable</h1>
    <p class="lb-unavailable-body">This link is resting for a moment. The page behind &ldquo;${escTitle}&rdquo; is not responding right now, but it should be back soon.</p>
    ${pageSlug ? `<span class="lb-unavailable-who">${esc(pageSlug)}</span>` : ""}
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
