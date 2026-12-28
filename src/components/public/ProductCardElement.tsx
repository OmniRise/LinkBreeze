import type { CSSProperties } from "react";
import type { LinkRow } from "@/server/queries";
import type { ThemeInput } from "@/lib/theme-tokens";
import { revealAnimationStyle } from "@/lib/theme-tokens";
import { parseProductLinkConfig } from "@/lib/product-card";
import { PixelFrame } from "@/components/public/EmbedWidget";

interface ProductCardElementProps {
  link: LinkRow;
  theme: ThemeInput;
  /** Stagger delay for this element, resolved by the page's flow. */
  baseDelayMs?: number;
  /** Resolved theme animation type — drives the reveal. */
  animationType?: string;
}

/** Fallback buy-button label (public surfaces are English-only by precedent). */
const DEFAULT_BUY_LABEL = "Buy now";

/**
 * Product card element (roadmap #17, "Product block and orders"): a pure
 * server-rendered product card — image, display price, description and one
 * buy button pointing at the operator's hosted payment page (a Stripe
 * payment link or a Gumroad product URL). Zero client JavaScript.
 *
 * Money posture: the card SHOWS the operator's price string; the
 * authoritative charge happens at the payment provider. The buy button
 * routes through /go/<id> exactly like regular link cards, so the click is
 * recorded server-side and works without JS — no beacon, no client island.
 *
 * Graceful shape: a product with no image just renders the text body; a
 * product with no payment URL renders without the buy button (the
 * operator sees the missing URL in the links manager).
 */
export function ProductCardElement({
  link,
  theme,
  baseDelayMs = 0,
  animationType,
}: ProductCardElementProps) {
  const config = parseProductLinkConfig(link.productConfig ?? null);
  const price = config?.price ?? "";
  const description = (link.description ?? "").trim();

  const isPixel = theme.linkStyle === "pixel";
  const isGel = theme.linkStyle === "gel";
  const hoverEffect = theme.hoverEffect || theme.animationType || "lift";
  const revealStyle = revealAnimationStyle(animationType, baseDelayMs);
  const reveal = revealStyle?.animation ?? "";
  const delay = revealStyle ? revealStyle.animationDelay : undefined;

  const imageUrl = (link.imageUrl ?? "").trim();

  // The buy button: /go/<id> records the click server-side (same href
  // resolution as regular link cards). Rendered only for a real outbound
  // payment URL; the scheme allowlist at write time guarantees http(s).
  const rawUrl = link.url.trim();
  const isExternal = rawUrl.startsWith("https://") || rawUrl.startsWith("http://");
  const buyLabel = (link.ctaLabel ?? "").trim() || DEFAULT_BUY_LABEL;
  const buyHref = isExternal ? `/go/${link.redirectSlug || link.id}` : "";
  const buyButton = buyHref ? (
    <a
      href={buyHref}
      target="_blank"
      rel="noopener noreferrer nofollow"
      style={{
        display: "flex",
        width: "100%",
        boxSizing: "border-box",
        alignItems: "center",
        justifyContent: "center",
        gap: "6px",
        marginTop: "calc(var(--lb-btn-padding-y) + 4px)",
        padding: "calc(var(--lb-btn-padding-y) + 4px) var(--lb-btn-padding-x)",
        background: "var(--lb-accent)",
        color: "var(--lb-btn-text)",
        border: "none",
        borderRadius: "var(--lb-btn-radius)",
        fontSize: "var(--lb-font-size)",
        fontWeight: 600,
        letterSpacing: "var(--lb-letter-spacing)",
        textDecoration: "none",
        cursor: "pointer",
        transition: "filter .15s ease, transform .15s ease",
      }}
    >
      {buyLabel}
      <span aria-hidden="true" style={{ fontSize: "0.9em", lineHeight: 1 }}>
        &#8250;
      </span>
    </a>
  ) : null;

  const body = (
    <div
      style={{
        padding: "var(--lb-btn-padding-y) var(--lb-btn-padding-x)",
        color: "var(--lb-text)",
      }}
    >
      {link.title ? (
        <span
          style={{
            display: "block",
            fontSize: "calc(var(--lb-font-size) + 2px)",
            fontWeight: 600,
            letterSpacing: "var(--lb-letter-spacing)",
            color: "var(--lb-text)",
          }}
        >
          {link.title}
        </span>
      ) : null}
      {price ? (
        <span
          style={{
            display: "block",
            marginTop: "2px",
            fontSize: "calc(var(--lb-font-size) + 1px)",
            fontWeight: 700,
            color: "var(--lb-accent)",
          }}
        >
          {price}
        </span>
      ) : null}
      {description ? (
        <span
          style={{
            display: "block",
            marginTop: "4px",
            fontSize: "var(--lb-font-size)",
            lineHeight: 1.45,
            opacity: 0.75,
            color: "var(--lb-text)",
          }}
        >
          {description}
        </span>
      ) : null}
      {buyButton}
    </div>
  );

  const image = imageUrl ? (
    // Write-boundary posture (same as link-card thumbnails): imageUrl passed
    // the safe-media validation at save time; the card only re-escapes via
    // JSX attribute handling.
    // eslint-disable-next-line @next/next/no-img-element -- remote operator URL on a themed public card, not an optimizable local asset
    <img
      src={imageUrl}
      alt={link.title || "Product image"}
      loading="lazy"
      style={{
        display: "block",
        width: "100%",
        height: "auto",
        maxHeight: "260px",
        objectFit: "cover",
      }}
    />
  ) : null;

  const content = (
    <>
      {image}
      {body}
    </>
  );

  if (isPixel) {
    return (
      <div style={{ margin: "0 0 var(--lb-spacing)" }}>
        <PixelFrame reveal={reveal} delay={delay}>
          {content}
        </PixelFrame>
      </div>
    );
  }

  const frameStyle: CSSProperties = {
    animation: reveal || undefined,
    animationDelay: delay,
    background: "var(--lb-card-bg)",
    border: "var(--lb-border-width) solid var(--lb-card-border)",
    borderRadius: "var(--lb-card-radius)",
    backdropFilter: "blur(var(--lb-blur))",
    WebkitBackdropFilter: "blur(var(--lb-blur))",
    fontFamily: "var(--lb-card-font,inherit)",
    margin: "0 0 var(--lb-spacing)",
    overflow: "hidden",
  };

  return (
    <div
      data-hover={hoverEffect}
      className={`lb-product-card overflow-hidden${isGel ? " lb-gel-embed" : ""}`}
      style={frameStyle}
    >
      {content}
    </div>
  );
}
