/**
 * Integration tests: capture forwarding seam (#12).
 *
 * addSubscriber is THE shared seam both capture paths flow through (legacy
 * subscribe action + forms.kind='subscribe' engine). With a provider
 * configured, every NEW subscriber forwards fire-and-forget; a duplicate
 * (unique constraint) or a down provider must never fail the signup; the
 * local SQLite row always stays. Unconfigured = zero forwards (opt-in).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import "./integration-setup";
import { db } from "./integration-setup";
import { addSubscriber } from "@/server/queries";
import {
  setCaptureForwardDeps,
  readCaptureForwardKv,
} from "@/server/capture-forward";
import { settings, subscribers } from "@/db/schema";
import { eq, like } from "drizzle-orm";

const PROVIDER_KEY = "captureForwardProvider";
const CONFIG_KEY = "captureForwardConfig";

async function seedForwardConfig(provider: string, config: string) {
  for (const [key, value] of [
    [PROVIDER_KEY, provider],
    [CONFIG_KEY, config],
  ] as const) {
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } });
  }
}

async function clearForwardConfig() {
  await db.delete(settings).where(eq(settings.key, PROVIDER_KEY));
  await db.delete(settings).where(eq(settings.key, CONFIG_KEY));
}

const okResponse = new Response(null, { status: 200 });

afterEach(async () => {
  setCaptureForwardDeps(null);
  await clearForwardConfig();
  await db.delete(subscribers).where(like(subscribers.email, "%forward-test-adv-%"));
});

describe("addSubscriber capture forwarding seam (#12)", () => {
  it("forwards a new subscriber to the configured webhook (fire-and-forget)", async () => {
    await seedForwardConfig("webhook", '{"url":"https://hooks.example/lb"}');
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => okResponse);
    setCaptureForwardDeps({ fetchImpl, sleep: async () => {}, maxAttempts: 1 });

    await addSubscriber(
      "forward-test-adv-a@example.com",
      "I agree to receive emails.",
      "Subscribe (#1)",
    );

    // The local row is the source of truth and lands FIRST.
    const rows = await db
      .select()
      .from(subscribers)
      .where(eq(subscribers.email, "forward-test-adv-a@example.com"));
    expect(rows.length).toBe(1);

    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://hooks.example/lb");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.event).toBe("subscriber.created");
    expect(body.email).toBe("forward-test-adv-a@example.com");
    expect(body.confirmed).toBe(false);
    expect(body.source).toBe("Subscribe (#1)");
    expect(body.consent.given).toBe(true);
  });

  it("keeps the signup working when the provider is down", async () => {
    await seedForwardConfig("webhook", '{"url":"https://hooks.example/lb"}');
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => {
      throw new Error("connection refused");
    });
    setCaptureForwardDeps({ fetchImpl, sleep: async () => {}, maxAttempts: 1 });

    await expect(
      addSubscriber("forward-test-adv-b@example.com", "I agree.", undefined),
    ).resolves.toBeUndefined();

    const rows = await db
      .select()
      .from(subscribers)
      .where(eq(subscribers.email, "forward-test-adv-b@example.com"));
    expect(rows.length).toBe(1);
    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });

  it("sends no forward when unconfigured (opt-in guarantee)", async () => {
    await clearForwardConfig();
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => okResponse);
    setCaptureForwardDeps({ fetchImpl, sleep: async () => {}, maxAttempts: 1 });

    await addSubscriber("forward-test-adv-c@example.com", "I agree.", undefined);
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fails closed on an invalid stored config (no forward, signup fine)", async () => {
    await seedForwardConfig("webhook", '{"url":"ftp://not-allowed"}');
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => okResponse);
    setCaptureForwardDeps({ fetchImpl, sleep: async () => {}, maxAttempts: 1 });

    await addSubscriber("forward-test-adv-d@example.com", "I agree.", undefined);
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchImpl).not.toHaveBeenCalled();

    const rows = await db
      .select()
      .from(subscribers)
      .where(eq(subscribers.email, "forward-test-adv-d@example.com"));
    expect(rows.length).toBe(1);
  });

  it("does not re-forward on duplicate signup (unique constraint)", async () => {
    await seedForwardConfig("webhook", '{"url":"https://hooks.example/lb"}');
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => okResponse);
    setCaptureForwardDeps({ fetchImpl, sleep: async () => {}, maxAttempts: 1 });

    await addSubscriber("forward-test-adv-e@example.com", "I agree.", undefined);
    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
    await expect(
      addSubscriber("forward-test-adv-e@example.com", "I agree.", undefined),
    ).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("readCaptureForwardKv resolves the stored pair (and null when unconfigured)", async () => {
    await clearForwardConfig();
    expect(await readCaptureForwardKv()).toBeNull();

    await seedForwardConfig("listmonk", '{"url":"https://l/api/subscribers","username":"api","apiKey":"tok","listIds":[3]}');
    const settings = await readCaptureForwardKv();
    expect(settings?.provider).toBe("listmonk");
    expect(settings?.config).toMatchObject({ listIds: [3] });
  });
});
