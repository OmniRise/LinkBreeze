import { describe, it, expect, vi } from "vitest";
import {
  isCaptureForwardProviderId,
  parseListIds,
  validateCaptureForwardConfig,
  parseCaptureForwardKv,
  buildWebhookForwardBody,
  buildListmonkForwardRequest,
  listmonkAuthHeader,
  forwardSubscriberToProvider,
  CaptureForwardConfigError,
  type ForwardSubscriberInput,
} from "@/lib/capture-forward";

const SUB: ForwardSubscriberInput = {
  email: "visitor@example.com",
  source: "Subscribe (#1)",
  consentText: "I agree to receive emails.",
  consentAt: "2026-12-28T10:00:00.000Z",
};

describe("isCaptureForwardProviderId", () => {
  it("accepts the two provider ids", () => {
    expect(isCaptureForwardProviderId("webhook")).toBe(true);
    expect(isCaptureForwardProviderId("listmonk")).toBe(true);
  });

  it("rejects everything else", () => {
    expect(isCaptureForwardProviderId("")).toBe(false);
    expect(isCaptureForwardProviderId("off")).toBe(false);
    expect(isCaptureForwardProviderId("discord")).toBe(false);
    expect(isCaptureForwardProviderId(null)).toBe(false);
    expect(isCaptureForwardProviderId(42)).toBe(false);
  });
});

describe("parseListIds", () => {
  it("parses a comma-separated list of positive ints", () => {
    expect(parseListIds("2,7")).toEqual([2, 7]);
    expect(parseListIds(" 3 ")).toEqual([3]);
    expect(parseListIds("1, 2 ,3")).toEqual([1, 2, 3]);
  });

  it("accepts the stored array shape too (config round-trip)", () => {
    expect(parseListIds([2, 7])).toEqual([2, 7]);
    expect(parseListIds([3])).toEqual([3]);
    expect(parseListIds(["2", "7"])).toEqual([2, 7]);
    expect(parseListIds([])).toBeNull();
    expect(parseListIds([0])).toBeNull();
    expect(parseListIds(["a"])).toBeNull();
    expect(parseListIds(new Array(21).fill(1))).toBeNull();
  });

  it("rejects garbage, zero, negatives and overflow", () => {
    expect(parseListIds("")).toBeNull();
    expect(parseListIds("abc")).toBeNull();
    expect(parseListIds("0")).toBeNull();
    expect(parseListIds("-1")).toBeNull();
    expect(parseListIds("2,,3")).toBeNull();
    expect(parseListIds("2;3")).toBeNull();
    expect(parseListIds("1,".repeat(21) + "22")).toBeNull(); // > 20 ids
    expect(parseListIds("x".repeat(101))).toBeNull();
  });
});

describe("validateCaptureForwardConfig", () => {
  it("accepts a valid webhook URL and normalizes it", () => {
    const cfg = validateCaptureForwardConfig("webhook", {
      url: "https://example.com/hooks/subscribers",
    });
    expect(cfg).toEqual({ url: "https://example.com/hooks/subscribers" });
  });

  it("rejects non-http(s) webhook URLs", () => {
    expect(() => validateCaptureForwardConfig("webhook", { url: "ftp://x/y" })).toThrow(
      CaptureForwardConfigError,
    );
    expect(() => validateCaptureForwardConfig("webhook", { url: "file:///etc/passwd" })).toThrow(
      CaptureForwardConfigError,
    );
  });

  it("rejects missing/empty/oversized webhook URLs", () => {
    expect(() => validateCaptureForwardConfig("webhook", {})).toThrow(CaptureForwardConfigError);
    expect(() => validateCaptureForwardConfig("webhook", { url: "" })).toThrow(
      CaptureForwardConfigError,
    );
    expect(() =>
      validateCaptureForwardConfig("webhook", { url: `https://x.com/${"a".repeat(2100)}` }),
    ).toThrow(CaptureForwardConfigError);
  });

  it("accepts and normalizes a valid listmonk config", () => {
    const cfg = validateCaptureForwardConfig("listmonk", {
      url: "https://listmonk.example.com/api/subscribers",
      username: " api ",
      apiKey: "tok",
      listIds: "2,7",
    });
    expect(cfg).toEqual({
      url: "https://listmonk.example.com/api/subscribers",
      username: "api",
      apiKey: "tok",
      listIds: [2, 7],
    });
  });

  it("rejects incomplete listmonk configs", () => {
    expect(() =>
      validateCaptureForwardConfig("listmonk", { url: "https://l.example/api/subscribers", apiKey: "t", listIds: "2" }),
    ).toThrow(CaptureForwardConfigError);
    expect(() =>
      validateCaptureForwardConfig("listmonk", { url: "https://l.example/api/subscribers", username: "u", listIds: "2" }),
    ).toThrow(CaptureForwardConfigError);
    expect(() =>
      validateCaptureForwardConfig("listmonk", { url: "https://l.example/api/subscribers", username: "u", apiKey: "t", listIds: "" }),
    ).toThrow(CaptureForwardConfigError);
    expect(() =>
      validateCaptureForwardConfig("listmonk", { url: "https://l.example/api/subscribers", username: "u", apiKey: "t", listIds: "a,b" }),
    ).toThrow(CaptureForwardConfigError);
  });

  it("rejects non-object configs", () => {
    expect(() => validateCaptureForwardConfig("webhook", null)).toThrow(CaptureForwardConfigError);
    expect(() => validateCaptureForwardConfig("webhook", "https://x")).toThrow(
      CaptureForwardConfigError,
    );
    expect(() => validateCaptureForwardConfig("listmonk", [1])).toThrow(CaptureForwardConfigError);
  });
});

describe("parseCaptureForwardKv", () => {
  it("returns null when unconfigured", () => {
    expect(parseCaptureForwardKv("", "")).toBeNull();
    expect(parseCaptureForwardKv(null, null)).toBeNull();
    expect(parseCaptureForwardKv(undefined, undefined)).toBeNull();
  });

  it("fails closed on invalid provider or config", () => {
    expect(parseCaptureForwardKv("bogus", "{}")).toBeNull();
    expect(parseCaptureForwardKv("webhook", "")).toBeNull();
    expect(parseCaptureForwardKv("webhook", "not json")).toBeNull();
    expect(parseCaptureForwardKv("webhook", '{"url":"ftp://x"}')).toBeNull();
    expect(parseCaptureForwardKv("listmonk", '{"url":"https://l/x"}')).toBeNull();
  });

  it("parses a valid webhook pair", () => {
    const settings = parseCaptureForwardKv(
      "webhook",
      '{"url":"https://example.com/hook"}',
    );
    expect(settings).toEqual({
      provider: "webhook",
      config: { url: "https://example.com/hook" },
    });
  });

  it("parses a valid listmonk pair", () => {
    const settings = parseCaptureForwardKv(
      "listmonk",
      '{"url":"https://l/api/subscribers","username":"api","apiKey":"tok","listIds":[3]}',
    );
    expect(settings?.provider).toBe("listmonk");
    expect(settings?.config).toEqual({
      url: "https://l/api/subscribers",
      username: "api",
      apiKey: "tok",
      listIds: [3],
    });
  });
});

describe("buildWebhookForwardBody", () => {
  it("carries the subscriber with double opt-in respected (confirmed false)", () => {
    const body = JSON.parse(buildWebhookForwardBody(SUB));
    expect(body.event).toBe("subscriber.created");
    expect(body.email).toBe("visitor@example.com");
    expect(body.source).toBe("Subscribe (#1)");
    expect(body.confirmed).toBe(false);
    expect(body.consent).toEqual({
      given: true,
      text: "I agree to receive emails.",
      at: "2026-12-28T10:00:00.000Z",
    });
  });

  it("reports consent as not given when no consent evidence exists", () => {
    const body = JSON.parse(
      buildWebhookForwardBody({ ...SUB, consentText: null, consentAt: null }),
    );
    expect(body.consent.given).toBe(false);
    expect(body.confirmed).toBe(false);
  });
});

describe("listmonkAuthHeader", () => {
  it("produces a Basic header that decodes to username:apiKey", () => {
    const header = listmonkAuthHeader("api", "tok");
    expect(header).toMatch(/^Basic /);
    expect(Buffer.from(header.slice(6), "base64").toString()).toBe("api:tok");
  });
});

describe("buildListmonkForwardRequest", () => {
  const config = {
    url: "https://listmonk.example.com/api/subscribers",
    username: "api",
    apiKey: "tok",
    listIds: [2, 7],
  };

  it("never preconfirms — the list's own double opt-in applies", () => {
    const req = buildListmonkForwardRequest(config, SUB);
    expect(req.url).toBe(config.url);
    expect(req.headers["Content-Type"]).toBe("application/json");
    expect(req.headers.Authorization).toMatch(/^Basic /);
    const body = JSON.parse(req.body);
    expect(body.email).toBe("visitor@example.com");
    expect(body.lists).toEqual([2, 7]);
    expect(body.preconfirm_subscriptions).toBe(false);
  });
});

describe("forwardSubscriberToProvider", () => {
  const okResponse = new Response(null, { status: 200 });

  it("webhook provider POSTs the canonical JSON to the configured URL", async () => {
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => okResponse);
    const outcome = await forwardSubscriberToProvider(
      { provider: "webhook", config: { url: "https://example.com/hook" } },
      SUB,
      { fetchImpl, sleep: async () => {}, maxAttempts: 1 },
    );
    expect(outcome.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://example.com/hook");
    expect((init as RequestInit).method).toBe("POST");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.confirmed).toBe(false);
    expect(body.event).toBe("subscriber.created");
  });

  it("listmonk provider POSTs with basic auth and no preconfirm", async () => {
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => okResponse);
    await forwardSubscriberToProvider(
      {
        provider: "listmonk",
        config: {
          url: "https://l/api/subscribers",
          username: "api",
          apiKey: "tok",
          listIds: [5],
        },
      },
      SUB,
      { fetchImpl, sleep: async () => {}, maxAttempts: 1 },
    );
    const [, init] = fetchImpl.mock.calls[0];
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^Basic /);
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.preconfirm_subscriptions).toBe(false);
    expect(body.lists).toEqual([5]);
  });

  it("reports a non-2xx outcome without throwing", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }));
    const outcome = await forwardSubscriberToProvider(
      { provider: "webhook", config: { url: "https://example.com/hook" } },
      SUB,
      { fetchImpl, sleep: async () => {}, maxAttempts: 1 },
    );
    expect(outcome.ok).toBe(false);
  });

  it("never throws when fetch rejects", async () => {
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => {
      throw new Error("network down");
    });
    const outcome = await forwardSubscriberToProvider(
      { provider: "webhook", config: { url: "https://example.com/hook" } },
      SUB,
      { fetchImpl, sleep: async () => {}, maxAttempts: 2 },
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.attempts.length).toBe(2);
  });
});
