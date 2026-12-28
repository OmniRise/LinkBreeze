import type { CSSProperties } from "react";
import type { LinkRow } from "@/server/queries";
import type { ThemeInput } from "@/lib/theme-tokens";
import { revealAnimationStyle } from "@/lib/theme-tokens";
import {
  FEED_ITEM_COUNT_DEFAULT,
  FEED_REFRESH_MINUTES_DEFAULT,
  parseFeedLinkConfig,
  type FeedItem,
} from "@/lib/feed-card";
import { fetchFeedData } from "@/lib/feed-fetcher";
import { PixelFrame } from "@/components/public/EmbedWidget";
import { Rss } from "lucide-react";

interface FeedCardElementProps {
  link: LinkRow;
  theme: ThemeInput;
  /** Stagger delay for this element, resolved by the page's flow. */
  baseDelayMs?: number;
  /** Resolved theme animation type — drives the reveal. */
  animationType?: string;
}

/**
 * Feed card element (roadmap #16): server-rendered cards for the latest
 * post, video, release or product from an RSS/Atom feed. Zero client
 * JavaScript — the fetch and parse happen on the server (guardian-vetted
 * transport, per-process cache in feed-fetcher) and the visitor gets pure
 * markup.
 *
 * Graceful failure: a feed that is down, malformed, not a feed, or still
 * inside its negative-cache window renders NOTHING — the block hides and
 * the page never breaks (the roadmap's "optional" posture; the operator
 * sees the state through their own feed reader, and a placeholder would
 * leak failure detail to every visitor).
 *
 * Trust boundaries: item URLs passed the http(s) guard at parse time and
 * are re-guarded here before anything becomes an anchor; summaries left
 * the parser as plain text (feed markup never reaches the DOM).
 */
export async function FeedCardElement({
  link,
  theme,
  baseDelayMs = 0,
  animationType,
}: FeedCardElementProps) {
  const config = parseFeedLinkConfig(link.feedConfig ?? null);
  const itemCount = config?.itemCount ?? FEED_ITEM_COUNT_DEFAULT;
  const refreshMinutes = config?.refreshMinutes ?? FEED_REFRESH_MINUTES_DEFAULT;

  const feed = await fetchFeedData(link.url, { refreshMinutes });
  if (!feed || feed.items.length === 0) return null;
  const items = feed.items.slice(0, itemCount);

  const isPixel = theme.linkStyle === "pixel";
  const isGel = theme.linkStyle === "gel";
  const hoverEffect = theme.hoverEffect || theme.animationType || "lift";
  const revealStyle = revealAnimationStyle(animationType, baseDelayMs);
  const reveal = revealStyle?.animation ?? "";
  const delay = revealStyle ? revealStyle.animationDelay : undefined;

  // The channel <link> is the feed's own site URL — the parser https/http
  // guarded it; only https becomes an anchor (github-repo-card posture).
  const siteUrl = feed.siteUrl && feed.siteUrl.startsWith("https://") ? feed.siteUrl : null;

  const header = (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "calc(var(--lb-btn-padding-x) / 2)",
        padding: "var(--lb-btn-padding-y) var(--lb-btn-padding-x)",
        borderBottom: "1px solid var(--lb-card-border)",
        color: "var(--lb-text)",
      }}
    >
      <Rss size={14} aria-hidden style={{ color: "var(--lb-accent)", flex: "0 0 auto" }} />
      {siteUrl ? (
        <a
          href={siteUrl}
          target="_blank"
          rel="noopener noreferrer nofollow"
          style={{ fontWeight: 600, color: "var(--lb-text)", textDecoration: "none" }}
        >
          {link.title}
        </a>
      ) : (
        <span style={{ fontWeight: 600 }}>{link.title}</span>
      )}
    </div>
  );

  const list = (
    <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {items.map((item, i) => (
        <FeedItemRow key={`${i}-${item.url ?? item.title}`} item={item} />
      ))}
    </ul>
  );

  if (isPixel) {
    return (
      <div style={{ margin: "0 0 var(--lb-spacing)" }}>
        <PixelFrame reveal={reveal} delay={delay}>
          {header}
          {list}
        </PixelFrame>
      </div>
    );
  }

  return (
    <div
      data-hover={hoverEffect}
      className={`overflow-hidden${isGel ? " lb-gel-embed" : ""}`}
      style={{
        animation: reveal || undefined,
        animationDelay: delay,
        background: "var(--lb-card-bg)",
        border: "var(--lb-border-width) solid var(--lb-card-border)",
        borderRadius: "var(--lb-card-radius)",
        backdropFilter: "blur(var(--lb-blur))",
        WebkitBackdropFilter: "blur(var(--lb-blur))",
        fontFamily: "var(--lb-card-font,inherit)",
        margin: "0 0 var(--lb-spacing)",
      }}
    >
      {header}
      {list}
    </div>
  );
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function FeedItemRow({ item }: { item: FeedItem }) {
  const host = (() => {
    if (!item.url) return null;
    try {
      return new URL(item.url).hostname.replace(/^www\./, "");
    } catch {
      return null;
    }
  })();
  const meta = [item.publishedAt ? formatDate(item.publishedAt) : "", host ?? ""]
    .filter(Boolean)
    .join(" · ");

  const content = (
    <>
      <span
        style={{
          display: "block",
          fontSize: "var(--lb-font-size)",
          fontWeight: 600,
          color: "var(--lb-text)",
        }}
      >
        {item.title}
      </span>
      {item.summary ? (
        <span
          style={{
            display: "block",
            marginTop: "2px",
            fontSize: "calc(var(--lb-font-size) - 2px)",
            lineHeight: 1.4,
            opacity: 0.7,
            color: "var(--lb-text)",
          }}
        >
          {item.summary}
        </span>
      ) : null}
      {meta ? (
        <span
          style={{
            display: "block",
            marginTop: "2px",
            fontSize: "calc(var(--lb-font-size) - 2px)",
            opacity: 0.6,
            color: "var(--lb-text)",
          }}
        >
          {meta}
        </span>
      ) : null}
    </>
  );

  const rowStyle: CSSProperties = {
    display: "block",
    padding: "calc(var(--lb-btn-padding-y) * 0.9) var(--lb-btn-padding-x)",
    textDecoration: "none",
    borderBottom: "1px solid var(--lb-card-border)",
    color: "inherit",
  };

  const innerStyle: CSSProperties = {
    display: "block",
    textDecoration: "none",
    color: "inherit",
  };

  return (
    <li style={rowStyle}>
      {item.url ? (
        <a href={item.url} target="_blank" rel="noopener noreferrer nofollow" style={innerStyle}>
          {content}
        </a>
      ) : (
        <div style={innerStyle}>{content}</div>
      )}
    </li>
  );
}
