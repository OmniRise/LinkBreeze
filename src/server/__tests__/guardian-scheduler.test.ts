/**
 * Link-guardian engine (v1.7) — transition detection, snapshot persistence,
 * and guardian notification emission, with the queries + emit layers mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateSetting: vi.fn(async () => {}),
  getAllLinks: vi.fn(async () => []),
  updateLinkGuardianState: vi.fn(async () => {}),
  emitNotification: vi.fn(async () => {}),
  guardianFetch: vi.fn(),
  demoBlock: vi.fn(() => null),
}));

vi.mock("@/server/queries", () => ({
  getSettings: mocks.getSettings,
  updateSetting: mocks.updateSetting,
  getAllLinks: mocks.getAllLinks,
  updateLinkGuardianState: mocks.updateLinkGuardianState,
}));
vi.mock("@/server/notifications/emit", () => ({
  emitNotification: mocks.emitNotification,
}));
vi.mock("@/lib/guardian-fetcher", () => ({
  guardianFetch: mocks.guardianFetch,
  classifyGuardianResult: (r: { status: number | null; botWall?: boolean; ok?: boolean; error?: string; certExpired?: boolean }) => {
    if (r.certExpired) return { health: "cert_expired" };
    if (r.botWall) return { health: "unknown" };
    if (r.ok && r.status !== null && r.status >= 200 && r.status < 400) return { health: "ok" };
    if (r.status === 404 || r.status === 410) return { health: "broken" };
    if (r.status !== null && r.status >= 500) return { health: "unknown" };
    if (r.error === "dns" || r.error === "network") return { health: "broken", error: r.error };
    if (r.error !== undefined) return { health: "unknown", error: r.error };
    if (r.status !== null && r.status >= 400) return { health: "ok" };
    return { health: "unknown" };
  },
}));
vi.mock("@/lib/demo", () => ({ demoBlock: mocks.demoBlock }));

import {
  checkLink,
  runGuardianCheckRun,
  performGuardianCheckNow,
} from "@/server/guardian-scheduler";
import type { LinkRow } from "@/server/queries";

function makeLink(overrides: Partial<LinkRow> = {}): LinkRow {
  return {
    id: 1,
    pageId: 1,
    sectionId: null,
    orderIndex: 0,
    type: "url",
    title: "My Site",
    description: null,
    url: "https://example.com",
    icon: null,
    iconUrl: null,
    customIconUrl: null,
    iconMode: "auto",
    autoIcon: true,
    imageUrl: null,
    isHighlighted: false,
    isActive: true,
    scheduleStart: null,
    scheduleEnd: null,
    clicksCount: 0,
    cardStyle: "compact",
    popupText: null,
    ctaLabel: null,
    redirectSlug: null,
    abConfig: null,
    vcardConfig: null,
    calendarConfig: null,
    healthStatus: null,
    healthCheckedAt: null,
    healthChanged: false,
    guardianFallback: false,
    guardianSnapshot: null,
    guardianPrevSnapshot: null,
    certExpiresAt: null,
    createdAt: "2026-01-01 00:00:00",
    ...overrides,
  } as LinkRow;
}


/** Typed views over the loosely-typed hoisted mocks (vitest infers [] tuples). */
function emitCalls(): Array<{ dedupeKey: string; type: string; title?: string; message?: string; pageId: number | null }> {
  return (
    mocks.emitNotification.mock.calls as unknown as Array<[
      { dedupeKey: string; type: string; title?: string; message?: string; pageId: number | null },
    ]>
  ).map((c) => c[0]);
}
function stateCalls(): Array<[number, Record<string, unknown>]> {
  return mocks.updateLinkGuardianState.mock.calls as unknown as never;
}

function okResult(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: 200,
    finalUrl: "https://example.com/",
    title: "Example",
    ogImage: "https://example.com/og.png",
    botWall: false,
    hops: 1,
    certExpiresAt: "2027-06-01T00:00:00.000Z",
    certExpired: false,
    bodyTruncated: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSettings.mockResolvedValue({ guardianSchedule: "off" });
  mocks.guardianFetch.mockResolvedValue(okResult());
});

describe("checkLink", () => {
  it("persists ok health + snapshot on a healthy check", async () => {
    const outcome = await checkLink(makeLink());
    expect(outcome?.health).toBe("ok");
    expect(outcome?.changed).toBe(false);
    expect(mocks.updateLinkGuardianState).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        healthStatus: "ok",
        healthChanged: false,
        certExpiresAt: "2027-06-01T00:00:00.000Z",
      }),
    );
    // First check: no previous snapshot → prev written as null.
    const call = stateCalls()[0][1];
    expect(call.guardianPrevSnapshot).toBeNull();
    expect(JSON.parse(call.guardianSnapshot as string)).toEqual({
      finalUrl: "https://example.com/",
      title: "Example",
      ogImage: "https://example.com/og.png",
    });
    expect(mocks.emitNotification).not.toHaveBeenCalled();
  });

  it("fires a broken notification on an ok→broken transition only", async () => {
    // Null-fields snapshot so the destination is unchanged — only broken fires.
    const prev = { finalUrl: null, title: null, ogImage: null };
    mocks.guardianFetch.mockResolvedValue({ ...okResult(), ok: false, status: 404, finalUrl: null, title: null, ogImage: null, certExpiresAt: null });
    await checkLink(makeLink({ guardianSnapshot: JSON.stringify(prev), healthStatus: "ok" }));
    expect(mocks.emitNotification).toHaveBeenCalledTimes(1);
    const event = emitCalls()[0];
    expect(event?.type).toBe("guardian");
    expect(event.title).toContain("Link broken");
    expect(event.dedupeKey).toMatch(/^guardian:broken:1:/);
    expect(event.pageId).toBeNull();
  });

  it("does NOT fire broken again when already broken", async () => {
    mocks.guardianFetch.mockResolvedValue({ ...okResult(), ok: false, status: 404, finalUrl: null, title: null, ogImage: null, certExpiresAt: null });
    await checkLink(makeLink({ healthStatus: "broken" }));
    expect(mocks.emitNotification).not.toHaveBeenCalled();
  });

  it("bot-wall (unknown) never marks broken nor fires notifications", async () => {
    mocks.guardianFetch.mockResolvedValue({
      ...okResult(),
      ok: false,
      status: 403,
      botWall: true,
      finalUrl: null,
      title: null,
      ogImage: null,
      certExpiresAt: null,
    });
    const outcome = await checkLink(makeLink({ healthStatus: "ok" }));
    expect(outcome?.health).toBe("unknown");
    expect(mocks.emitNotification).not.toHaveBeenCalled();
  });

  it("marks healthChanged and fires a changed notification when the snapshot differs", async () => {
    const prev = { finalUrl: "https://old.example/", title: "Old", ogImage: null };
    const outcome = await checkLink(
      makeLink({ guardianSnapshot: JSON.stringify(prev), healthStatus: "ok" }),
    );
    expect(outcome?.changed).toBe(true);
    expect(mocks.updateLinkGuardianState).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ healthChanged: true }),
    );
    const event = emitCalls().find(
      (c) => c.dedupeKey.startsWith("guardian:changed:"),
    );
    expect(event).toBeDefined();
    expect(event?.message).toContain("https://example.com/");
  });

  it("fires a cert-expiring notification once per certificate", async () => {
    const soon = new Date(Date.now() + 5 * 86400_000).toISOString();
    mocks.guardianFetch.mockResolvedValue(okResult({ certExpiresAt: soon }));
    const link = makeLink({ healthStatus: "ok" });
    await checkLink(link);
    await checkLink(link);
    const certCalls = emitCalls().filter((c) =>
      c.dedupeKey.startsWith("guardian:cert-expiring:"),
    );
    expect(certCalls.length).toBe(2); // emitted per check (dedupe happens in the delivery layer)
    // Same occurrence (expiry date) in both keys — the dedupe layer collapses them.
    expect(certCalls[0]?.dedupeKey).toBe(certCalls[1]?.dedupeKey);
    expect(certCalls[0]?.dedupeKey).toBe(
      `guardian:cert-expiring:1:${soon.slice(0, 10)}`,
    );
  });

  it("skips non-http(s) and non-url links", async () => {
    expect(await checkLink(makeLink({ url: "mailto:a@b.c" }))).toBeNull();
    expect(await checkLink(makeLink({ type: "divider", url: "" }))).toBeNull();
    expect(mocks.guardianFetch).not.toHaveBeenCalled();
  });
});

describe("runGuardianCheckRun", () => {
  it("is skipped when the schedule is off and not forced", async () => {
    const res = await runGuardianCheckRun(false);
    expect(res.skipped).toBe(true);
    expect(mocks.guardianFetch).not.toHaveBeenCalled();
  });

  it("runs due scheduled checks and stamps lastRunAt", async () => {
    mocks.getSettings.mockResolvedValue({
      guardianSchedule: "daily",
      guardianLastRunAt: null,
    });
    mocks.getAllLinks.mockResolvedValue([makeLink({ id: 1 }), makeLink({ id: 2 })] as never);
    const res = await runGuardianCheckRun(false);
    expect(res.ok).toBe(true);
    expect(res.checked).toBe(2);
    expect(mocks.guardianFetch).toHaveBeenCalledTimes(2);
    expect(mocks.updateSetting).toHaveBeenCalledWith("guardianLastRunAt", expect.any(String));
    expect(mocks.updateSetting).toHaveBeenCalledWith("guardianLastResult", "ok");
  });

  it("is not due inside the interval", async () => {
    mocks.getSettings.mockResolvedValue({
      guardianSchedule: "daily",
      guardianLastRunAt: new Date(Date.now() - 3600_000).toISOString(),
    });
    const res = await runGuardianCheckRun(false);
    expect(res.skipped).toBe(true);
  });

  it("force (check-now) bypasses the off schedule but honors the lock", async () => {
    const res = await performGuardianCheckNow();
    expect(res.ok).toBe(true);
    // A second concurrent run hits the in-process lock only while the first
    // is in flight; sequential calls are fine.
    const res2 = await performGuardianCheckNow();
    expect(res2.ok).toBe(true);
  });

  it("concurrent force runs collapse into one (lock)", async () => {
    // Hold the settings read until both calls are in flight, then release:
    // the first caller through the run lock wins, the second gets "busy".
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    mocks.getSettings.mockImplementation(async () => {
      await gate;
      return { guardianSchedule: "off" };
    });
    const p1 = performGuardianCheckNow();
    const p2 = performGuardianCheckNow();
    await new Promise((r) => setTimeout(r, 20));
    release();
    const results = await Promise.all([p1, p2]);
    expect(results.filter((r) => r.ok).length).toBe(1);
    expect(results.filter((r) => r.code === "busy").length).toBe(1);
  });
});
