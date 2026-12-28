/**
 * Link-guardian SSRF-safe fetcher (v1.7) — policy + transport behavior.
 *
 * Transport tests spin up LOCAL fixture http servers on 127.0.0.1 and set
 * LINKBREEZE_GUARDIAN_ALLOW_PRIVATE=1 (the documented test seam) so the
 * loopback vetting passes. Policy tests (scheme / credentials / IP
 * literals / redirect targets) run WITHOUT the seam — those layers must
 * reject private targets even in test mode.
 */
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import {
  guardianFetch,
  vetGuardianUrl,
  classifyGuardianResult,
  parseTitle,
  parseOgImage,
  isBotWallBody,
  GuardianError,
} from "@/lib/guardian-fetcher";
import { isForbiddenIp } from "@/lib/private-ip";

const servers: http.Server[] = [];

function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, "127.0.0.1", () => {
      servers.push(s);
      resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
    });
  });
}

afterAll(() => {
  for (const s of servers) s.close();
});

beforeAll(() => {
  process.env.LINKBREEZE_GUARDIAN_ALLOW_PRIVATE = "1";
});

const HTML_OK = `<!DOCTYPE html><html><head><title>Example Site</title><meta property="og:image" content="https://cdn.example/img.png"></head><body>hello</body></html>`;
const HTML_CAPTCHA = `<html><head><title>Just a moment...</title></head><body>Verifying you are human. challenge-platform loading</body></html>`;

// ── URL policy (pure, no seam) ──────────────────────────────────────────────

describe("vetGuardianUrl policy", () => {
  it("accepts http and https", () => {
    expect(vetGuardianUrl("https://example.com").protocol).toBe("https:");
    expect(vetGuardianUrl("http://example.com/").protocol).toBe("http:");
  });

  it("rejects non-http schemes", () => {
    expect(() => vetGuardianUrl("ftp://example.com")).toThrow(GuardianError);
    expect(() => vetGuardianUrl("javascript:alert(1)")).toThrow(GuardianError);
    expect(() => vetGuardianUrl("file:///etc/passwd")).toThrow(GuardianError);
  });

  it("rejects unparseable URLs", () => {
    expect(() => vetGuardianUrl("not a url")).toThrow(GuardianError);
  });

  it("rejects credentials embedded in the URL", () => {
    expect(() => vetGuardianUrl("https://user:pass@example.com/")).toThrow(
      GuardianError,
    );
    expect(() => vetGuardianUrl("https://user@example.com/")).toThrow(GuardianError);
  });

  it("rejects non-loopback private IP literals even with the test seam on (seam widens loopback only)", () => {
    expect(() => vetGuardianUrl("http://10.0.0.5/")).toThrow(GuardianError);
    expect(() => vetGuardianUrl("http://169.254.169.254/latest/meta-data/")).toThrow(
      GuardianError,
    );
    expect(() => vetGuardianUrl("http://[::1]/")).not.toThrow(); // loopback: seam
    expect(() => vetGuardianUrl("http://192.168.1.1/")).toThrow(GuardianError);
    expect(() => vetGuardianUrl("http://100.64.0.1/")).toThrow(GuardianError);
    expect(() => vetGuardianUrl("http://127.0.0.1/")).not.toThrow(); // loopback: seam
    expect(() => vetGuardianUrl("http://example.com/")).not.toThrow(); // name: lookup-time
  });

  it("rejects IPv6 outside 2000::/3 (extended private-ip rule)", () => {
    expect(isForbiddenIp("fd00::1")).toBe(true); // ULA
    expect(isForbiddenIp("fe80::1")).toBe(true); // link-local
    expect(isForbiddenIp("::1")).toBe(true);
    // Only 2000::/3 is allowed among global IPv6.
    expect(isForbiddenIp("2001:db8::1")).toBe(false);
    expect(isForbiddenIp("3fff:ffff::1")).toBe(false);
    expect(isForbiddenIp("100::1")).toBe(true); // discard-only range
    expect(isForbiddenIp("::ffff:10.0.0.1")).toBe(true); // v4-mapped private
    expect(isForbiddenIp("::ffff:8.8.8.8")).toBe(false);
  });
});

// ── Body parsing helpers ────────────────────────────────────────────────────

describe("body parsing", () => {
  it("parses the title tolerating attributes and whitespace", () => {
    expect(parseTitle(HTML_OK)).toBe("Example Site");
    expect(parseTitle('<html><title  id="x">  Spaced \n Title </title>')).toBe(
      "Spaced Title",
    );
    expect(parseTitle("<p>no title</p>")).toBeNull();
  });

  it("parses og:image in both attribute orders", () => {
    expect(parseOgImage(HTML_OK)).toBe("https://cdn.example/img.png");
    expect(
      parseOgImage('<meta content="https://x/y.png" property="og:image">'),
    ).toBe("https://x/y.png");
    expect(parseOgImage("<p>none</p>")).toBeNull();
  });

  it("detects bot-wall markers case-insensitively", () => {
    expect(isBotWallBody(HTML_CAPTCHA)).toBe(true);
    expect(isBotWallBody(HTML_OK)).toBe(false);
  });
});

// ── Classification (pure) ───────────────────────────────────────────────────

describe("classifyGuardianResult", () => {
  const base = {
    ok: false,
    status: null,
    finalUrl: null,
    title: null,
    ogImage: null,
    botWall: false,
    hops: 1,
    certExpiresAt: null,
    certExpired: false,
    bodyTruncated: false,
    bodySample: "",
  };

  it("2xx/3xx = ok", () => {
    expect(classifyGuardianResult({ ...base, ok: true, status: 200 }).health).toBe("ok");
    expect(classifyGuardianResult({ ...base, ok: true, status: 302 }).health).toBe("ok");
  });

  it("404/410 = broken; DNS/refused = broken", () => {
    expect(classifyGuardianResult({ ...base, ok: false, status: 404 }).health).toBe("broken");
    expect(classifyGuardianResult({ ...base, ok: false, status: 410 }).health).toBe("broken");
    expect(classifyGuardianResult({ ...base, error: "dns" }).health).toBe("broken");
  });

  it("bot walls and 5xx = unknown, NEVER broken", () => {
    expect(classifyGuardianResult({ ...base, status: 403, botWall: true }).health).toBe("unknown");
    expect(classifyGuardianResult({ ...base, status: 429, botWall: true }).health).toBe("unknown");
    expect(classifyGuardianResult({ ...base, ok: true, status: 200, botWall: true }).health).toBe("unknown");
    expect(classifyGuardianResult({ ...base, status: 500 }).health).toBe("unknown");
    expect(classifyGuardianResult({ ...base, error: "timeout" }).health).toBe("unknown");
    expect(classifyGuardianResult({ ...base, error: "private-address" }).health).toBe("unknown");
  });

  it("expired certificate = its own state, not a generic failure", () => {
    expect(
      classifyGuardianResult({ ...base, ok: true, status: 200, certExpired: true }).health,
    ).toBe("cert_expired");
  });

  it("unusual 4xx (resource exists) = ok", () => {
    expect(classifyGuardianResult({ ...base, ok: false, status: 401 }).health).toBe("ok");
    expect(classifyGuardianResult({ ...base, ok: false, status: 405 }).health).toBe("ok");
  });
});

// ── Transport against local fixtures (test seam ON) ────────────────────────

describe("guardianFetch against local fixture servers", () => {
  it("fetches a healthy page: status, final URL, title, og:image", async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(HTML_OK);
    });
    const res = await guardianFetch(`${origin}/page`);
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.finalUrl).toBe(`${origin}/page`);
    expect(res.title).toBe("Example Site");
    expect(res.ogImage).toBe("https://cdn.example/img.png");
    expect(res.botWall).toBe(false);
    expect(res.hops).toBe(1);
    expect(res.error).toBeUndefined();
  });

  it("a 404 page classifies broken", async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("gone");
    });
    const res = await guardianFetch(origin);
    expect(res.status).toBe(404);
    expect(classifyGuardianResult(res).health).toBe("broken");
  });

  it("a 403 bot wall classifies unknown, never broken", async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(403, { "content-type": "text/html" });
      res.end(HTML_CAPTCHA);
    });
    const res = await guardianFetch(origin);
    expect(res.status).toBe(403);
    expect(res.botWall).toBe(true);
    expect(classifyGuardianResult(res).health).toBe("unknown");
  });

  it("a 200 captcha interstitial is flagged as a bot wall", async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(HTML_CAPTCHA);
    });
    const res = await guardianFetch(origin);
    expect(res.status).toBe(200);
    expect(res.botWall).toBe(true);
  });

  it("follows redirects re-running the policy per hop", async () => {
    const targetOrigin = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(HTML_OK);
    });
    const hopOrigin = await startServer((_req, res) => {
      res.writeHead(302, { location: `${targetOrigin}/final` });
      res.end();
    });
    const res = await guardianFetch(`${hopOrigin}/start`);
    expect(res.status).toBe(200);
    expect(res.finalUrl).toBe(`${targetOrigin}/final`);
    expect(res.hops).toBe(2);
    expect(res.title).toBe("Example Site");
  });

  it("refuses a redirect into a private IP literal", async () => {
    const hopOrigin = await startServer((_req, res) => {
      res.writeHead(302, { location: "http://10.9.8.7/secret" });
      res.end();
    });
    const res = await guardianFetch(hopOrigin);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("private-address");
    expect(res.status).toBeNull();
  });

  it("refuses a redirect to a non-http scheme", async () => {
    const hopOrigin = await startServer((_req, res) => {
      res.writeHead(302, { location: "ftp://example.com/x" });
      res.end();
    });
    const res = await guardianFetch(hopOrigin);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("scheme");
  });

  it("gives up past the hop limit with too-many-hops", async () => {
    // A self-redirecting server would loop; a chain of distinct hops works
    // too, but a single server redirecting to itself is the cheapest loop.
    const origin = await startServer((req, res) => {
      const n = Number(new URL(req.url ?? "/", "http://x").searchParams.get("n") ?? "0");
      res.writeHead(302, { location: `/?n=${n + 1}` });
      res.end();
    });
    const res = await guardianFetch(`${origin}/?n=0`);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("too-many-hops");
  });

  it("maps an unreachable port to a broken (connection refused) check", async () => {
    // Port 1 on 127.0.0.1 is unbound in the test env; the seam lets us
    // connect-attempt loopback so the transport error is exercised.
    const res = await guardianFetch("http://127.0.0.1:1/");
    expect(res.ok).toBe(false);
    expect(classifyGuardianResult(res).health).toBe("broken");
  });

  it("stops reading at the byte cap and still reports the status", async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      // ~3MB — well over the 1MB cap.
      res.end("<html><title>big</title>" + "x".repeat(3_000_000) + "</html>");
    });
    const res = await guardianFetch(origin);
    expect(res.status).toBe(200);
    expect(res.bodyTruncated).toBe(true);
    expect(res.title).toBe("big");
  });

  it("honors a short deadline with an unknown outcome", async () => {
    const origin = await startServer((_req, res) => {
      // Never respond; keep the socket open past the deadline.
      setTimeout(() => {
        try {
          res.writeHead(200);
          res.end("late");
        } catch {
          /* socket already destroyed */
        }
      }, 5_000);
    });
    const res = await guardianFetch(origin, { deadlineMs: 400 });
    expect(res.ok).toBe(false);
    expect(res.error).toBe("timeout");
    expect(classifyGuardianResult(res).health).toBe("unknown");
  });

  it("rejects private-range hosts at lookup time without the seam", async () => {
    delete process.env.LINKBREEZE_GUARDIAN_ALLOW_PRIVATE;
    try {
      const res = await guardianFetch("http://localhost:9/");
      expect(res.ok).toBe(false);
      expect(res.error).toBe("private-address");
    } finally {
      process.env.LINKBREEZE_GUARDIAN_ALLOW_PRIVATE = "1";
    }
  });
});
