import "server-only";
import type { CtaButton } from "@/lib/cta-config";
import { isCtaSlugTaken } from "@/server/queries";

/**
 * Cross-row /go namespace check for a button list that is about to be saved.
 * Link slugs and button slugs share ONE namespace, so a button slug must not
 * collide with another button's slug or any link's slug. The link's own slot
 * is excluded when re-saving. Returns a human-readable error or null.
 */
export async function ctaSlugError(
  buttons: CtaButton[],
  own?: { linkId?: number },
): Promise<string | null> {
  for (let i = 0; i < buttons.length; i += 1) {
    const slug = buttons[i].slug;
    if (!slug) continue;
    const taken = await isCtaSlugTaken(
      slug,
      own?.linkId !== undefined ? { linkId: own.linkId, index: i } : undefined,
    );
    if (taken) return `CTA button ${i + 1}: slug "/go/${slug}" is already in use`;
  }
  return null;
}
