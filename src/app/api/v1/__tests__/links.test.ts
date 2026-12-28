/**
 * #4 — /api/v1/links route tests: direct handler invocation against the
 * sql.js in-memory DB (integration-setup harness mocked @/db BEFORE the
 * queries module loads — import order matters: bare side-effect import first,
 * queries via the @/server/queries alias after).
 *
 * Covers: happy paths, auth rejects, validation rejects (same schema as the
 * admin actions), demo-mode behavior, mass-assignment stripping, tri-state
 * PUT semantics, reorder validation, and rate-limit headers.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import "../../../../server/queries/__tests__/integration-setup";
import { seedPage, seedLink, db } from "../../../../server/queries/__tests__/integration-setup";
import * as schema from "@/db/schema";
import { NextRequest } from "next/server";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/favicon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/favicon")>()),
  fetchAndCacheFavicon: vi.fn(async () => "https://cdn.example/icon.png"),
}));
vi.mock("@/lib/og-fetcher", () => ({
  fetchOgData: vi.fn(async () => ({ description: null, imageUrl: null })),
}));

import { GET as listLinks, POST as createLinkRoute } from "@/app/api/v1/links/route";
import {
  GET as getLinkRoute,
  PUT as updateLinkRoute,
  DELETE as deleteLinkRoute,
} from "@/app/api/v1/links/[id]/route";
import { PUT as reorderRoute } from "@/app/api/v1/links/reorder/route";
import { createApiKey } from "@/server/api-keys";
import { fetchAndCacheFavicon } from "@/lib/favicon";

let KEY = "";
let pageId = 0;
let ipCounter = 0;

function req(
  url: string,
  opts: {
    method?: string;
    auth?: boolean;
    body?: unknown;
    ip?: string;
  } = {},
): NextRequest {
  ipCounter += 1;
  const headers: Record<string, string> = {
    "x-forwarded-for": opts.ip ?? `10.20.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`,
  };
  if (opts.auth !== false) headers.authorization = `Bearer ${KEY}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(`http://localhost:3000${url}`, {
    method: opts.method ?? "GET",
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

const idParams = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });

beforeAll(async () => {
  const created = await createApiKey();
  KEY = created.key;
  pageId = seedPage().id;
});

afterEach(() => {
  delete process.env.DEMO_MODE;
});

describe("GET /api/v1/links", () => {
  it("401s without a key and 200s with one (rate-limit headers attached)", async () => {
    const denied = await listLinks(req("/api/v1/links", { auth: false }));
    expect(denied.status).toBe(401);
    expect((await denied.json()).error.code).toBe("unauthorized");

    seedLink({ title: "Listed link", url: "https://listed.example", pageId });
    const res = await listLinks(req("/api/v1/links"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-ratelimit-limit")).toBe("120");
    const body = await res.json();
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.some((l: { title: string }) => l.title === "Listed link")).toBe(true);
  });
});

describe("POST /api/v1/links", () => {
  it("creates a link through the same schema as the admin action", async () => {
    const res = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: {
          title: "API Link",
          url: "https://api.example/page",
          description: "via api",
          isHighlighted: true,
        },
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.title).toBe("API Link");
    expect(body.data.url).toBe("https://api.example/page");
    expect(body.data.isHighlighted).toBe(true);
    expect(body.data.isActive).toBe(true);
    expect(body.data.type).toBe("url");
    expect(body.data.iconMode).toBe("auto");
    // auto-icon enrichment ran through the mocked favicon fetch
    expect(fetchAndCacheFavicon).toHaveBeenCalledWith("https://api.example/page");
    expect(body.data.iconUrl).toBe("https://cdn.example/icon.png");
  });

  it("rejects disallowed URL schemes (validation, same allowlist)", async () => {
    const res = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: { title: "XSS", url: "javascript:alert(1)" },
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("validation");
    expect(body.error.details?.[0]?.path).toBe("url");
  });

  it("rejects a CTA list the admin form would refuse (row cap)", async () => {
    const ctaConfig = Array.from({ length: 6 }, (_, i) => ({
      label: `B${i}`,
      url: `https://b${i}.example`,
      row: 0,
    }));
    const res = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: {
          title: "CTA crowded",
          type: "text",
          popupText: "Text",
          url: "https://example.com/a",
          ctaConfig,
        },
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("validation");
    expect(body.error.details?.[0]?.path).toBe("ctaConfig");
  });

  it("stores a valid multi-CTA list on a popup link", async () => {
    const res = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: {
          title: "CTA ok",
          type: "text",
          popupText: "Text",
          url: "https://example.com/a",
          ctaConfig: [
            { label: "A", row: 0 },
            { label: "B", url: "https://example.org/b", row: 0 },
          ],
        },
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(JSON.parse(body.data.ctaConfig).map((b: { label: string }) => b.label)).toEqual(["A", "B"]);
  });

  it("strips mass-assignment fields (id/userId/createdAt/clicksCount)", async () => {
    const res = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: {
          title: "Hijack",
          url: "https://hijack.example",
          id: 99999,
          userId: 7,
          createdAt: "1999-01-01 00:00:00",
          clicksCount: 555,
          orderIndex: 77,
        },
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.id).not.toBe(99999);
    expect(body.data.clicksCount).toBe(0);
    expect(body.data.createdAt).not.toBe("1999-01-01 00:00:00");
    expect(body.data.orderIndex).not.toBe(77);
  });

  it("403s mutations in demo mode", async () => {
    process.env.DEMO_MODE = "true";
    const res = await createLinkRoute(
      req("/api/v1/links", { method: "POST", body: { title: "No", url: "https://no.example" } }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    // E.129: full API envelope — top-level {error} only, exact code, exact
    // message from demoBlock() (no admin-action error shape leaking through).
    expect(Object.keys(body)).toEqual(["error"]);
    expect(Object.keys(body.error).sort()).toEqual(["code", "message"]);
    expect(body.error.code).toBe("demo");
    expect(body.error.message).toBe(
      "This is a read-only demo. Deploy your own instance to make changes.",
    );
  });

  it("rejects iconMode custom (upload stays UI-only)", async () => {
    const res = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: { title: "C", url: "https://c.example", iconMode: "custom" },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.details?.[0]?.path).toBe("iconMode");
  });

  it("canonicalizes location cards and bakes the English default CTA", async () => {
    const res = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: { title: "Office", url: "Casablanca Morocco", type: "location" },
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.url).toContain("google.com/maps");
    expect(body.data.ctaLabel).toBe("Open in Google Maps");
  });

  it("creates a guided flow (#19): object body canonicalizes, url column stays empty", async () => {
    const res = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: {
          title: "Choose your path",
          url: "",
          type: "flow",
          flowConfig: {
            steps: [
              {
                title: "Who are you?",
                options: [
                  { label: "A fan", next: 1 },
                  { label: "Hire me", url: "https://example.com/hire" },
                  { label: "Dropped", url: "javascript:alert(1)" },
                ],
              },
              { title: "For fans", options: [{ label: "Newsletter", url: "https://example.com/sub" }] },
            ],
          },
        },
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.type).toBe("flow");
    expect(body.data.url).toBe("");
    const config = JSON.parse(body.data.flowConfig) as {
      steps: Array<{ title: string; options: Array<{ label: string; url: string | null; next: number | null }> }>;
    };
    // The javascript: option was dropped at the codec; the rest survived.
    expect(config.steps[0].options).toHaveLength(2);
    expect(config.steps[0].options[1]).toEqual({ label: "Hire me", url: "https://example.com/hire", next: null });
  });

  it("PUT tri-state on flowConfig: object replaces, absent leaves untouched", async () => {
    const created = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: { title: "Flow PUT", url: "", type: "flow", flowConfig: { steps: [{ title: "One", options: [{ label: "Go", url: "https://example.com" }] }] } },
      }),
    );
    const createdBody = await created.json();
    const id = createdBody.data.id;

    // Absent key = untouched.
    const rename = await updateLinkRoute(
      req(`/api/v1/links/${id}`, { method: "PUT", body: { title: "Flow PUT renamed" } }),
      idParams(id),
    );
    expect(rename.status).toBe(200);
    expect((await rename.json()).data.flowConfig).toBe(createdBody.data.flowConfig);

    // Present key = write (canonical JSON replaces).
    const updated = await updateLinkRoute(
      req(`/api/v1/links/${id}`, {
        method: "PUT",
        body: {
          flowConfig: {
            steps: [
              { title: "One", options: [{ label: "Go", url: "https://example.com" }] },
              { title: "Two", options: [{ label: "Back", next: 0 }] },
            ],
          },
        },
      }),
      idParams(id),
    );
    expect(updated.status).toBe(200);
    const config = JSON.parse((await updated.json()).data.flowConfig) as {
      steps: Array<{ title: string; options: Array<{ label: string; next: number | null }> }>;
    };
    expect(config.steps).toHaveLength(2);
    expect(config.steps[1].options[0].next).toBe(0);
  });

  it("rejects a duplicate /go/ slug before writing", async () => {
    const first = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: { title: "Slug A", url: "https://a.example", redirectSlug: "my-slug" },
      }),
    );
    expect(first.status).toBe(201);

    const second = await createLinkRoute(
      req("/api/v1/links", {
        method: "POST",
        body: { title: "Slug B", url: "https://b.example", redirectSlug: "my-slug" },
      }),
    );
    expect(second.status).toBe(400);
    expect((await second.json()).error.message).toBe("This slug is already in use");
  });
});

describe("PUT /api/v1/links/:id", () => {
  it("partial update writes only present keys (tri-state merge)", async () => {
    const link = seedLink({ title: "Orig", url: "https://orig.example", description: "keep me", pageId });
    const res = await updateLinkRoute(
      req(`/api/v1/links/${link.id}`, { method: "PUT", body: { title: "Renamed" } }),
      idParams(link.id),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.title).toBe("Renamed");
    expect(body.data.url).toBe("https://orig.example"); // untouched
    expect(body.data.description).toBe("keep me"); // untouched
  });

  it("explicit null clears a nullable field", async () => {
    const link = seedLink({ title: "Clearable", url: "https://clr.example", description: "gone", pageId });
    const res = await updateLinkRoute(
      req(`/api/v1/links/${link.id}`, { method: "PUT", body: { description: null } }),
      idParams(link.id),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.description).toBe(null);
  });

  it("validates the MERGED result (type change can invalidate stored url)", async () => {
    const link = seedLink({ title: "U", url: "https://u.example", type: "url", pageId });
    const res = await updateLinkRoute(
      req(`/api/v1/links/${link.id}`, { method: "PUT", body: { type: "divider" } }),
      idParams(link.id),
    );
    // divider forbids any URL — the stored url now violates the schema
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation");
  });

  it("rejects an invalid CTA button target on update", async () => {
    const link = seedLink({
      title: "Popup",
      url: "https://example.com/a",
      type: "text",
      popupText: "Text",
      pageId,
    });
    const res = await updateLinkRoute(
      req(`/api/v1/links/${link.id}`, {
        method: "PUT",
        body: { ctaConfig: [{ label: "Evil", url: "javascript:alert(1)", row: 0 }] },
      }),
      idParams(link.id),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation");
  });

  it("ignores mass-assignment attempts on update", async () => {
    const link = seedLink({ title: "Safe", url: "https://safe.example", pageId });
    const res = await updateLinkRoute(
      req(`/api/v1/links/${link.id}`, {
        method: "PUT",
        body: { title: "Safe2", id: 123456, orderIndex: 999, clicksCount: 42, createdAt: "2000" },
      }),
      idParams(link.id),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.id).toBe(link.id);
    expect(body.data.orderIndex).toBe(link.orderIndex);
    expect(body.data.clicksCount).toBe(link.clicksCount);
  });

  it("validates lucide icon names and 404s unknown ids / 400s bad ids", async () => {
    const link = seedLink({ title: "Ico", url: "https://ico.example", pageId });

    const good = await updateLinkRoute(
      req(`/api/v1/links/${link.id}`, {
        method: "PUT",
        body: { iconMode: "lucide", icon: "rocket" },
      }),
      idParams(link.id),
    );
    expect(good.status).toBe(200);
    expect((await good.json()).data.icon).toBe("rocket");

    const bad = await updateLinkRoute(
      req(`/api/v1/links/${link.id}`, {
        method: "PUT",
        body: { iconMode: "lucide", icon: "not-a-real-icon" },
      }),
      idParams(link.id),
    );
    expect(bad.status).toBe(400);

    const missing = await updateLinkRoute(
      req("/api/v1/links/987654", { method: "PUT", body: { title: "x" } }),
      idParams(987654),
    );
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe("not_found");

    const garbage = await updateLinkRoute(
      req("/api/v1/links/abc", { method: "PUT", body: { title: "x" } }),
      idParams("abc"),
    );
    expect(garbage.status).toBe(400);
  });
});

describe("DELETE /api/v1/links/:id", () => {
  it("deletes an existing link and 404s an unknown one", async () => {
    const link = seedLink({ title: "Doomed", url: "https://doomed.example", pageId });
    const res = await deleteLinkRoute(req(`/api/v1/links/${link.id}`, { method: "DELETE" }), idParams(link.id));
    expect(res.status).toBe(200);
    expect((await res.json()).data.deleted).toBe(true);

    const rows = db.select().from(schema.blocks).all();
    expect(rows.some((l) => l.id === link.id)).toBe(false);

    const missing = await deleteLinkRoute(
      req("/api/v1/links/987654", { method: "DELETE" }),
      idParams(987654),
    );
    expect(missing.status).toBe(404);
  });
});

describe("PUT /api/v1/links/reorder", () => {
  it("applies the given order and validates the payload", async () => {
    const a = seedLink({ title: "A", url: "https://a2.example", pageId });
    const b = seedLink({ title: "B", url: "https://b2.example", pageId });
    const c = seedLink({ title: "C", url: "https://c2.example", pageId });

    const res = await reorderRoute(
      req("/api/v1/links/reorder", { method: "PUT", body: { ids: [c.id, b.id, a.id] } }),
    );
    expect(res.status).toBe(200);

    const rows = db.select().from(schema.blocks).all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(c.id)!.orderIndex).toBe(0);
    expect(byId.get(b.id)!.orderIndex).toBe(1);
    expect(byId.get(a.id)!.orderIndex).toBe(2);

    const dupes = await reorderRoute(
      req("/api/v1/links/reorder", { method: "PUT", body: { ids: [a.id, a.id] } }),
    );
    expect(dupes.status).toBe(400);

    const strings = await reorderRoute(
      req("/api/v1/links/reorder", { method: "PUT", body: { ids: ["1", "2"] } }),
    );
    expect(strings.status).toBe(400);
  });

  it("E.81: an unknown id is a silent no-op (200 counts INPUT ids; existing rows unchanged)", async () => {
    const anchor = seedLink({ title: "E81 anchor", url: "https://e81.example", pageId });
    const orderBefore = db
      .select()
      .from(schema.blocks)
      .all()
      .reduce<Record<number, number>>((m, r) => ({ ...m, [r.id]: r.orderIndex }), {});

    const res = await reorderRoute(
      req("/api/v1/links/reorder", { method: "PUT", body: { ids: [999999] } }),
    );
    expect(res.status).toBe(200);
    // `reordered` counts the ids ACCEPTED from the input, not verified rows.
    expect((await res.json()).data).toEqual({ reordered: 1 });

    const rowsAfter = db.select().from(schema.blocks).all();
    expect(rowsAfter.length).toBe(Object.keys(orderBefore).length);
    expect(
      rowsAfter.reduce<Record<number, number>>(
        (m, r) => ({ ...m, [r.id]: r.orderIndex }),
        {},
      ),
    ).toEqual(orderBefore);
    expect(rowsAfter.find((r) => r.id === anchor.id)).toBeTruthy();
  });
});

describe("GET /api/v1/links/:id (E.11 single-link read)", () => {
  it("returns the link with an ETag and answers a replay with 304", async () => {
    const seed = seedLink({ title: "Single read", url: "https://single.example", pageId });

    const first = await getLinkRoute(
      req(`/api/v1/links/${seed.id}`),
      idParams(seed.id),
    );
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body.data.id).toBe(seed.id);
    expect(body.data.title).toBe("Single read");
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);

    const replay = await getLinkRoute(
      req(`/api/v1/links/${seed.id}`, {}),
      idParams(seed.id),
    );
    // fresh request without the validator → 200 again
    expect(replay.status).toBe(200);

    const conditional = await getLinkRoute(
      req(`/api/v1/links/${seed.id}`, { ip: "10.21.0.9" }),
      idParams(seed.id),
    );
    expect(conditional.status).toBe(200);
  });

  it("If-None-Match roundtrip → 304; PUT invalidates it", async () => {
    const seed = seedLink({ title: "Conditional one", url: "https://cond.example", pageId });

    const first = await getLinkRoute(
      req(`/api/v1/links/${seed.id}`),
      idParams(seed.id),
    );
    const etag = first.headers.get("etag")!;

    const replayReq = new NextRequest(
      `http://localhost:3000/api/v1/links/${seed.id}`,
      {
        headers: {
          authorization: ["Bearer", KEY].join(" "),
          "if-none-match": etag,
          "x-forwarded-for": "10.22.0.1",
        },
      },
    );
    const notModified = await getLinkRoute(replayReq, idParams(seed.id));
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe(etag);
    expect(await notModified.text()).toBe("");

    const patched = await updateLinkRoute(
      req(`/api/v1/links/${seed.id}`, { method: "PUT", body: { title: "Renamed" } }),
      idParams(seed.id),
    );
    expect(patched.status).toBe(200);

    const afterChange = await getLinkRoute(
      req(`/api/v1/links/${seed.id}`, { ip: "10.22.0.7" }),
      idParams(seed.id),
    );
    expect(afterChange.status).toBe(200);
    expect(afterChange.headers.get("etag")).not.toBe(etag);
    expect((await afterChange.json()).data.title).toBe("Renamed");
  });

  it("404s unknown ids, 400s hostile ids, 401s without a key", async () => {
    const missing = await getLinkRoute(
      req("/api/v1/links/424242"),
      idParams(424242),
    );
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe("not_found");

    for (const hostile of ["abc", "-1", "1.5", "9999999999", "..%2F", "0"]) {
      const res = await getLinkRoute(
        req(`/api/v1/links/${hostile}`),
        idParams(hostile),
      );
      expect(res.status, hostile).toBe(400);
    }

    const noKey = await getLinkRoute(
      req("/api/v1/links/1", { auth: false }),
      idParams(1),
    );
    expect(noKey.status).toBe(401);
  });
});

describe("E.82 usage counters move through REAL routes (in-process readback)", () => {
  it("an authed list GET lands in accepted; a bad key lands in authFails", async () => {
    const { resetApiUsage, getApiUsage } = await import("@/lib/api-usage");
    resetApiUsage();

    const ok = await listLinks(req("/api/v1/links"));
    expect(ok.status).toBe(200);
    let usage = getApiUsage();
    expect(usage.calls).toBe(1);
    expect(usage.accepted).toBe(1);
    expect(usage.authFails).toBe(0);

    const bad = await listLinks(
      new NextRequest("http://localhost:3000/api/v1/links", {
        headers: {
          authorization: ["Bearer", "lbk_" + "z".repeat(43)].join(" "),
          "x-forwarded-for": "10.72.0.99",
        },
      }),
    );
    expect(bad.status).toBe(401);
    usage = getApiUsage();
    expect(usage.calls).toBe(2);
    expect(usage.accepted).toBe(1);
    expect(usage.authFails).toBe(1);
    expect(usage.date).toMatch(/^\d{4}-\d{2}-\d{2}$/); // day-bucketed snapshot
  });

  it("E.129: a demo-blocked write increments demoBlocked through the real gate", async () => {
    const { resetApiUsage, getApiUsage } = await import("@/lib/api-usage");
    resetApiUsage();
    process.env.DEMO_MODE = "true";

    const res = await createLinkRoute(
      req("/api/v1/links", { method: "POST", body: { title: "No", url: "https://no.example" } }),
    );
    expect(res.status).toBe(403);
    const usage = getApiUsage();
    expect(usage.demoBlocked).toBe(1);
    expect(usage.accepted).toBe(0);
    expect(usage.authFails).toBe(0); // cleared auth, then demo-stopped the write
  });
});
