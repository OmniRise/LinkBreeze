import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { assertPublicHost } from "@/lib/public-host";

/**
 * SSRF guard for the favicon fetcher (reported by @ucsurf; the favicon
 * path must enforce the same CD-2 rule the OG fetcher already does):
 * every host the fetcher touches — the entry URL, every redirect hop,
 * every icon href — has to resolve to a public address before a request
 * is issued, and only http/https URLs are fetched.
 *
 * The loopback test drives a REAL local HTTP server: on the vulnerable
 * code it received GET / and GET /icon.png and the icon was cached under
 * /api/uploads; with the guard it must see zero requests. Hostname-based
 * tests stub global fetch and mock node:dns/promises for deterministic
 * private/public resolution (real resolver still used for localhost);
 * undici's own resolver inside fetch is unaffected by that mock, which
 * is why those tests never rely on real DNS for the stubbed hosts.
 */

vi.mock("node:dns/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:dns/promises")>();
  const lookup = vi.fn(
    async (
      hostname: string,
      options?: { all?: boolean; verbatim?: boolean; family?: number },
    ) => {
      if (hostname === "private-victim.example")
        return [{ address: "10.1.2.3", family: 4 }];
      if (hostname === "metadata-victim.example")
        return [{ address: "169.254.169.254", family: 4 }];
      if (hostname === "public-source.example")
        return [{ address: "93.184.216.34", family: 4 }];
      // IP literals and localhost resolve for real (/etc/hosts — no
      // network); any other unmocked name simulates ENOTFOUND so the
      // guard's unresolvable-pass-through contract holds without a
      // live resolver (the sandbox DNS hangs on NXDOMAIN lookups).
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) && hostname !== "localhost" && !hostname.endsWith(".localhost")) {
        const err = new Error(`getaddrinfo ENOTFOUND ${hostname}`) as NodeJS.ErrnoException;
        err.code = "ENOTFOUND";
        throw err;
      }
      return real.lookup(hostname, { ...options, all: true, verbatim: true });
    },
  );
  // public-host.ts uses `import dns from "node:dns/promises"` — the mock
  // must provide the default export explicitly, not just named exports.
  const mocked = { ...real, lookup };
  return { ...mocked, default: mocked as unknown as typeof real };
});

// Favicon-shaped PNG buffer, well over the 100-byte size filter.
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), // PNG magic
  Buffer.alloc(200, 0x61),
]);

function domainHash(domain: string): string {
  return crypto.createHash("sha256").update(domain).digest("hex").slice(0, 16);
}

let tmpDir: string;

async function loadFavicon() {
  const mod = await import("@/lib/favicon");
  return mod.fetchAndCacheFavicon;
}

/** Real HTTP server on 127.0.0.1 recording every request path it gets. */
function startLoopbackServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; port: number; hits: string[] }> {
  return new Promise((resolve) => {
    const hits: string[] = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url || "/");
      handler(req, res);
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: (server.address() as AddressInfo).port, hits });
    });
  });
}

describe("favicon fetcher SSRF guard", () => {
  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lb-favicon-ssrf-"));
    process.env.UPLOAD_DIR = tmpDir;
    vi.resetModules();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    delete process.env.UPLOAD_DIR;
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it("assertPublicHost rejects loopback via the real resolver", async () => {
    await expect(assertPublicHost("localhost")).rejects.toThrow(/forbidden/);
  });

  it("refuses a loopback URL and never contacts the local service", async () => {
    const { server, port, hits } = await startLoopbackServer((req, res) => {
      if (req.url === "/") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end('<html><head><link rel="icon" href="/icon.png"></head></html>');
      } else {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(PNG);
      }
    });
    try {
      const fetchAndCacheFavicon = await loadFavicon();
      const result = await fetchAndCacheFavicon(`http://127.0.0.1:${port}/`);

      expect(result).toBeNull();
      // The vulnerable code produced ["/", "/icon.png"] and cached the icon.
      expect(hits).toEqual([]);
      expect(await fs.readdir(tmpDir)).toEqual([]);
    } finally {
      server.close();
    }
  });

  it("refuses a hostname that resolves to a private address before any request", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => new Response("err", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    const fetchAndCacheFavicon = await loadFavicon();
    expect(await fetchAndCacheFavicon("http://private-victim.example/")).toBeNull();
    expect(await fetchAndCacheFavicon("http://metadata-victim.example/")).toBeNull();
    // Nothing may be fetched on the private hosts themselves. The only
    // allowed calls are the DuckDuckGo fallback, whose HOST is a fixed
    // public service (the domain appears merely as a path segment).
    const fetchedUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(fetchedUrls.filter((u) => !u.startsWith("https://icons.duckduckgo.com/"))).toEqual([]);
    expect(await fs.readdir(tmpDir)).toEqual([]);
  });

  it("refuses a redirect hop into private space", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        if (url === "http://public-source.example/") {
          return new Response(null, {
            status: 302,
            headers: { location: "http://private-victim.example/icon.png" },
          });
        }
        // Common favicon paths etc. — anything else fails cleanly so the
        // assertion below can't be satisfied by a lucky cache fill.
        return new Response("err", { status: 500 });
      }),
    );

    const fetchAndCacheFavicon = await loadFavicon();
    const result = await fetchAndCacheFavicon("http://public-source.example/");

    expect(result).toBeNull();
    // The redirect target is never requested — not by the page fetch's
    // redirect handling, not by any other strategy.
    expect(urls.filter((u) => u.includes("private-victim"))).toEqual([]);
    expect(await fs.readdir(tmpDir)).toEqual([]);
  });

  it("refuses non-http(s) icon hrefs", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        if (url === "http://public-source.example/") {
          return new Response('<html><head><link rel="icon" href="file:///etc/hostname"></head></html>', {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        }
        return new Response("err", { status: 500 });
      }),
    );

    const fetchAndCacheFavicon = await loadFavicon();
    const result = await fetchAndCacheFavicon("http://public-source.example/");

    expect(result).toBeNull();
    // Only http(s) URLs ever became requests; the file: href did not.
    expect(urls.some((u) => u.startsWith("file:"))).toBe(false);
    expect(urls.every((u) => u.startsWith("http://") || u.startsWith("https://"))).toBe(true);
  });

  it("still caches a favicon for a public host (happy-path baseline)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "http://public-source.example/") {
          return new Response('<html><head><link rel="icon" href="/icon.png"></head></html>', {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        }
        if (url === "http://public-source.example/icon.png") {
          return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
        }
        return new Response("err", { status: 500 });
      }),
    );

    const fetchAndCacheFavicon = await loadFavicon();
    const result = await fetchAndCacheFavicon("http://public-source.example/");

    expect(result).toBe(`/api/uploads/favicon-${domainHash("public-source.example")}.png`);
    const cached = await fs.readFile(path.join(tmpDir, `favicon-${domainHash("public-source.example")}.png`));
    expect(cached.equals(PNG)).toBe(true);
  });
});
