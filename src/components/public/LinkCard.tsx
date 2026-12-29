import type { LinkRow } from "@/server/queries";
import type { PageRow } from "@/server/queries";
import { buildLinkCardHtml, type LinkCardTheme } from "@/components/public/build-link-card";

interface LinkCardProps {
  link: LinkRow;
  index: number;
  theme: LinkCardTheme;
  /** Extra entrance delay (ms) — used to continue the stagger across sections. */
  baseDelayMs?: number;
  /** Page slug — resolves native vCard links to /api/vcard/<slug>. */
  pageSlug?: string | null;
  /** Page row + origin — builds the vcard contact-card modal. */
  page?: PageRow | null;
  origin?: string;
  /** Page footerText — the source for 'page' popup footers. */
  pageFooterText?: string | null;
  /** Link-Lock: visitor has no valid unlock cookie — render the gate. */
  locked?: boolean;
  /** Link-Lock: last unlock attempt failed — show the error hint. */
  lockError?: boolean;
}

/**
 * Pure Server Component — zero client JavaScript.
 *
 * The anchor is emitted as a raw HTML string via dangerouslySetInnerHTML so
 * that the inline `onclick` (using navigator.sendBeacon) survives into the
 * static HTML untouched. This keeps the public page 100% client-JS-free while
 * still tracking outbound clicks.
 */
export function LinkCard({
  link,
  index,
  theme,
  baseDelayMs = 0,
  pageSlug,
  page,
  origin,
  pageFooterText,
  socialProof,
  locked = false,
  lockError = false,
}: LinkCardProps & { socialProof?: { showLinks: boolean; min: number } }) {
  const html = buildLinkCardHtml({ link, theme, index, baseDelayMs, pageSlug, page, origin, pageFooterText, socialProof, locked, lockError });

  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}
