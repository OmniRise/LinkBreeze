/**
 * Traffic-source classification (roadmap "Next": traffic-source
 * intelligence).
 *
 * PURE module — no @/db, no node builtins. Shared by the dashboard
 * aggregation query and its tests.
 *
 * Storage reality: pageviews/clicks keep the referrer as an ORIGIN
 * (scheme + host, see stripReferrer in visitor.ts), so classification
 * works on hostnames. UTM/query evidence is accepted when a referrer
 * string carries it (full-URL inputs), but the QR and campaign buckets
 * mostly stay reserved until landing-page params are ever persisted —
 * they exist in the registry so the dashboard model is complete.
 */

export const TRAFFIC_BUCKETS = [
  "search",
  "social",
  "direct",
  "email",
  "campaign",
  "qr",
  "other",
] as const;

export type TrafficBucket = (typeof TRAFFIC_BUCKETS)[number];

/** Host SUFFIXES (".google.com" style matching on the hostname). */
const SEARCH_HOSTS = [
  "google.com", "google.ad", "google.ae", "google.at", "google.be", "google.bg",
  "google.br", "google.ca", "google.ch", "google.cl", "google.co.id",
  "google.co.in", "google.co.jp", "google.co.kr", "google.co.uk", "google.co.za",
  "google.com.au", "google.com.br", "google.com.mx", "google.com.tr",
  "google.com.tw", "google.de", "google.dk", "google.es", "google.fi",
  "google.fr", "google.gr", "google.hr", "google.hu", "google.ie", "google.it",
  "google.nl", "google.no", "google.pl", "google.pt", "google.ro", "google.rs",
  "google.se", "google.sk", "bing.com", "duckduckgo.com", "duck.co",
  "search.marcia.com", "yahoo.com", "search.yahoo.com", "baidu.com",
  "yandex.com", "yandex.ru", "ya.ru", "ecosia.org", "startpage.com",
  "search.brave.com", "mojeek.com", "searx.be", "qwant.com", "nakriti.com",
];

const SOCIAL_HOSTS = [
  "facebook.com", "fb.com", "fb.me", "m.facebook.com", "l.facebook.com",
  "l.messenger.com", "messenger.com", "instagram.com", "l.instagram.com",
  "twitter.com", "x.com", "t.co", "linkedin.com", "lnkd.in", "tiktok.com",
  "vt.tiktok.com", "reddit.com", "old.reddit.com", "redd.it", "pinterest.com",
  "pin.it", "threads.net", "threads.com", "bsky.app", "bluesky.app",
  "mastodon.social", "truth.social", "quora.com", "discord.com", "ptb.discord.com",
  "telegram.org", "t.me", "whatsapp.com", "wa.me", "weibo.com", "vk.com",
  "nextdoor.com", "snapchat.com", "twitch.tv",
];

/** Webmail clients + big newsletter/ESP click-through hosts. */
const EMAIL_HOSTS = [
  "mail.google.com", "gmail.com", "outlook.live.com", "outlook.com",
  "mail.yahoo.com", "mail.ru", "icloud.com", "proton.me", "protonmail.com",
  "mail.aol.com", "aol.com", "hotmail.com", "live.com", "msn.com",
  "sendgrid.net", "mailchimp.com", "list-manage.com", "substack.com",
  "beehiiv.com", "convertkit.com", "klaviyo.com", "constantcontact.com",
  "campaign-archive.com", "cmail19.com", "forwardemail.net",
];

function hostMatches(host: string, suffixes: readonly string[]): boolean {
  return suffixes.some(
    (s) => host === s || host.endsWith(`.${s}`) || host.endsWith(s),
  );
}

/** Lowest-level classification of one referrer VALUE. */
export function classifyReferrer(
  referrer: string | null | undefined,
  selfOrigin?: string | null,
): TrafficBucket {
  if (!referrer || referrer.trim() === "") return "direct";

  let host = "";
  let query = "";
  const raw = referrer.trim();
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    host = url.hostname.toLowerCase().replace(/^www\./, "");
    query = url.search;
  } catch {
    // Bare hostname like "google.com" (defensive — the beacon stores origins).
    host = raw.toLowerCase().replace(/^www\./, "").replace(/\/.*$/, "");
  }

  // UTM/query evidence outranks host matching (fires when a referrer keeps
  // its query — future storage may keep landing params too).
  if (query) {
    const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
    const medium = (params.get("utm_medium") || params.get("ref_medium") || "").toLowerCase();
    const source = (params.get("utm_source") || params.get("ref_source") || "").toLowerCase();
    const campaign = (params.get("utm_campaign") || params.get("ref_campaign") || "").toLowerCase();
    if (medium === "qr" || medium === "qr_code" || medium === "qrcode") return "qr";
    if (medium === "email" || medium === "newsletter" || medium === "mail") return "email";
    if (medium === "social" || medium === "social-media") return "social";
    if (campaign) return "campaign";
    if (source) {
      // UTM sources carry bare tokens ("google", "facebook") — match them
      // against the registries as host prefixes.
      const matchesToken = (suffixes: readonly string[]) =>
        suffixes.some(
          (s) => s === source || s.startsWith(`${source}.`) || s.split(".")[0] === source,
        );
      if (matchesToken(SEARCH_HOSTS)) return "search";
      if (matchesToken(SOCIAL_HOSTS)) return "social";
      if (matchesToken(EMAIL_HOSTS)) return "email";
      return "campaign";
    }
  }

  if (selfOrigin) {
    let selfHost = "";
    try {
      selfHost = new URL(selfOrigin).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      selfHost = selfOrigin.toLowerCase().replace(/^www\./, "");
    }
    if (host === selfHost) return "direct";
  }

  // Webmail/newsletter hosts are more specific than the search registries
  // (mail.google.com is email, not google search) — check them first.
  if (hostMatches(host, EMAIL_HOSTS)) return "email";
  if (hostMatches(host, SEARCH_HOSTS)) return "search";
  if (hostMatches(host, SOCIAL_HOSTS)) return "social";
  return "other";
}

/** One aggregated bucket row for the dashboard card. */
export interface TrafficSourceRow {
  bucket: TrafficBucket;
  views: number;
  clicks: number;
}

/**
 * Aggregate raw referrer-count rows (views + clicks) into buckets.
 * `clickRows` may be empty (pages whose visitors never clicked).
 */
export function aggregateTrafficSources(
  viewRows: Array<{ referrer: string | null; count: number }>,
  clickRows: Array<{ referrer: string | null; count: number }>,
  selfOrigin?: string | null,
): TrafficSourceRow[] {
  const totals = new Map<TrafficBucket, { views: number; clicks: number }>();
  for (const bucket of TRAFFIC_BUCKETS) totals.set(bucket, { views: 0, clicks: 0 });
  for (const row of viewRows) {
    const bucket = classifyReferrer(row.referrer, selfOrigin);
    const t = totals.get(bucket)!;
    t.views += Number(row.count);
  }
  for (const row of clickRows) {
    const bucket = classifyReferrer(row.referrer, selfOrigin);
    const t = totals.get(bucket)!;
    t.clicks += Number(row.count);
  }
  // Skip fully empty buckets except "direct" (always meaningful).
  return TRAFFIC_BUCKETS.map((bucket) => ({ bucket, ...totals.get(bucket)! })).filter(
    (row) => row.bucket === "direct" || row.views > 0 || row.clicks > 0,
  );
}
