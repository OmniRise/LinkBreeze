import "server-only";

/**
 * Feed card data — server-side fetch + cache for `feed` links (roadmap #16).
 *
 * Transport: the ONE guardian fetch (src/lib/guardian-fetcher.ts) — the same
 * SSRF-safe vetted transport the link guardian uses: http/https only,
 * credentials-in-URL rejected, DNS resolved through a custom lookup that
 * vets EVERY resolved address against isForbiddenIp (defeats rebinding),
 * manual redirects re-vetted per hop, body streamed under a hard byte cap
 * with a shared deadline. A public page must never turn a feed URL into a
 * private-network probe.
 *
 * Cache: per-process memory, the github-repo-card shape — a successful fetch
 * caches for the link's configured refresh cadence (feedConfig
 * refreshMinutes, clamped to the codec's bounds; the first writer's TTL
 * wins until the entry expires), and every failure caches a negative result
 * for ten minutes: a cold visitor costs at most one feed request per URL
 * per cadence, and a dead feed degrades to a hidden card without the page
 * hammering the origin. No persistence: worst case after a restart is one
 * upstream request per feed per cadence.
 */

import { guardianFetch } from "@/lib/guardian-fetcher";
import { parseFeedXml, type FeedData } from "@/lib/feed-card";

const FEED_DEADLINE_MS = 5_000;
const NEGATIVE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_REFRESH_MINUTES = 60;
const MIN_REFRESH_MINUTES = 5;
const MAX_REFRESH_MINUTES = 1440;

interface CacheEntry {
  data: FeedData | null;
  expires: number;
}

const cache = new Map<string, CacheEntry>();

/** Test hook — wipes the in-memory cache between cases. */
export function resetFeedCacheForTests(): void {
  cache.clear();
}

export async function fetchFeedData(
  feedUrl: string,
  opts: { refreshMinutes?: number } = {},
): Promise<FeedData | null> {
  const hit = cache.get(feedUrl);
  if (hit && hit.expires > Date.now()) return hit.data;

  const requested = opts.refreshMinutes ?? DEFAULT_REFRESH_MINUTES;
  const ttlMinutes = Math.min(
    MAX_REFRESH_MINUTES,
    Math.max(MIN_REFRESH_MINUTES, requested),
  );

  try {
    const res = await guardianFetch(feedUrl, {
      maxBytes: 1_000_000,
      deadlineMs: FEED_DEADLINE_MS,
    });
    const data = res.ok ? parseFeedXml(res.bodySample) : null;
    cache.set(feedUrl, {
      data,
      expires: Date.now() + (data ? ttlMinutes * 60_000 : NEGATIVE_TTL_MS),
    });
    return data;
  } catch {
    // guardianFetch resolves failures into {ok:false}, so this is a
    // belt-and-braces negative cache — never let a render crash on a feed.
    cache.set(feedUrl, { data: null, expires: Date.now() + NEGATIVE_TTL_MS });
    return null;
  }
}
