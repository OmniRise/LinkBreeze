import { describe, it, expect, beforeEach, afterAll } from "vitest";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import { fetchFeedData, resetFeedCacheForTests } from "@/lib/feed-fetcher";

// The feed fetcher rides the guardian transport, whose loopback test seam
// (LINKBREEZE_GUARDIAN_ALLOW_PRIVATE=1) is what lets these tests reach a
// local fixture server. Production never sets it.
const SEAM_KEY = "LINKBREEZE_GUARDIAN_ALLOW_PRIVATE";

const RSS_BODY = `<?xml version="1.0"?>
<rss version="2.0"><channel>
<title>Fixture Feed</title>
<link>https://fixture.example/</link>
<item><title>Item one</title><link>https://fixture.example/1</link></item>
<item><title>Item two</title><link>https://fixture.example/2</link></item>
</channel></rss>`;

let server: http.Server | null = null;
let requestCount = 0;
let bodyOverride: string | null = null;
let statusOverride: number | null = null;

async function startFixture(): Promise<string> {
  server = http.createServer((req, res) => {
    requestCount += 1;
    if (statusOverride !== null) {
      res.writeHead(statusOverride, { "content-type": "text/plain" });
      res.end("nope");
      return;
    }
    res.writeHead(200, { "content-type": "application/rss+xml" });
    res.end(bodyOverride ?? RSS_BODY);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}/feed.xml`;
}

beforeEach(() => {
  resetFeedCacheForTests();
  requestCount = 0;
  bodyOverride = null;
  statusOverride = null;
  process.env[SEAM_KEY] = "1";
});

afterAll(async () => {
  delete process.env[SEAM_KEY];
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

describe("fetchFeedData", () => {
  it("fetches and parses a feed from a loopback fixture server", async () => {
    const url = await startFixture();
    const feed = await fetchFeedData(url);
    expect(feed).not.toBeNull();
    expect(feed!.title).toBe("Fixture Feed");
    expect(feed!.items).toHaveLength(2);
    expect(feed!.items[0]).toMatchObject({
      title: "Item one",
      url: "https://fixture.example/1",
    });
  });

  it("caches a successful fetch — one upstream request for many visitors", async () => {
    const url = await startFixture();
    await fetchFeedData(url);
    await fetchFeedData(url);
    await fetchFeedData(url);
    expect(requestCount).toBe(1);
  });

  it("honours the configured refresh cadence without breaking the cache", async () => {
    const url = await startFixture();
    await fetchFeedData(url, { refreshMinutes: 15 });
    await fetchFeedData(url, { refreshMinutes: 240 });
    expect(requestCount).toBe(1);
  });

  it("negative-caches failures: one request per window, not per visitor", async () => {
    const url = await startFixture();
    statusOverride = 500;
    expect(await fetchFeedData(url)).toBeNull();
    expect(await fetchFeedData(url)).toBeNull();
    expect(requestCount).toBe(1);
  });

  it("negative-caches a 200 response that is not a feed", async () => {
    const url = await startFixture();
    bodyOverride = "<html><body>not a feed</body></html>";
    expect(await fetchFeedData(url)).toBeNull();
    expect(await fetchFeedData(url)).toBeNull();
    expect(requestCount).toBe(1);
  });

  it("resolves a dead port to null (and negative-caches it)", async () => {
    const url = await startFixture();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    expect(await fetchFeedData(url)).toBeNull();
    expect(await fetchFeedData(url)).toBeNull();
  });

  it("refuses loopback URLs without the seam env (SSRF posture)", async () => {
    const url = await startFixture();
    delete process.env[SEAM_KEY];
    try {
      expect(await fetchFeedData(url)).toBeNull();
      expect(requestCount).toBe(0);
    } finally {
      process.env[SEAM_KEY] = "1";
    }
  });
});
