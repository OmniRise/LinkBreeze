/**
 * Integration tests: #81 A/B config sanitization on backup RESTORE.
 *
 * Security surface: a backup file is attacker-controllable input (users
 * download/edit/re-upload). Every ab_config it carries must be re-validated
 * on the way in — the SAME rules as the save path:
 *   - malformed JSON / bad weights / unknown status  -> dropped to null
 *   - variant B failing the isAllowedLinkUrl allowlist -> dropped to null
 *   - non-URL link types carrying a config            -> dropped to null
 *   - archived tests stay archived (a finished test can never resurrect a
 *     live split on restore)
 * The restore must NEVER reject the whole file over a bad config and never
 * store an unvalidated one.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// ---- E.58: the restored row must drive REAL /go split serving ----
// next/headers has no request scope in vitest; visitor is mocked only for
// DETERMINISM (two opposite-side visitors); bot-detect + backup scheduler
// and the auto-promote trigger are stubbed (fire-and-forget side paths —
// the E.31 lesson); ab-auto-promote is PARTIAL so this file's
// AB_AUTO_PROMOTE_SETTING import keeps working.
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/visitor", () => ({
  getVisitorHash: vi.fn(() => "unset"),
  stripReferrer: vi.fn((r: string | null) => r ?? ""),
}));
vi.mock("@/lib/bot-detect", () => ({ isBot: vi.fn(() => false) }));
vi.mock("@/server/backup-scheduler", () => ({ maybeRunScheduledBackup: vi.fn() }));
vi.mock("@/server/ab-auto-promote", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/ab-auto-promote")>()),
  maybeAutoPromoteAbTests: vi.fn(),
}));

import "./integration-setup";
import { db, seedPage, seedLink } from "./integration-setup";
import { applyBackupPayload, getBackupPayload } from "@/server/backup-restore";
import { AB_AUTO_PROMOTE_SETTING } from "@/server/ab-auto-promote";
import { getSetting, updateSetting, recordClick, getLinkStats } from "@/server/queries";
import { blocks, analyticsClicks } from "@/db/schema";
import { projectBlockToLinkRow } from "@/server/blocks";
import { eq, sql } from "drizzle-orm";
import { parseAbConfig, assignVariant, type AbConfig } from "@/lib/ab-test";
import { getVisitorHash } from "@/lib/visitor";
import { isBot } from "@/lib/bot-detect";
import { GET as goGET } from "@/app/go/[id]/route";
import { NextRequest } from "next/server";

const goodConfig: AbConfig = {
  v: 1,
  status: "running",
  labelA: "control",
  labelB: "short",
  urlB: "https://example.com/short",
  weightA: 50,
  weightB: 50,
  winner: null,
};

function linkRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 501,
    pageId: 1,
    orderIndex: 0,
    type: "url",
    title: "Backup link",
    url: "https://example.com/a",
    isActive: true,
    isHighlighted: false,
    autoIcon: true,
    clicksCount: 0,
    createdAt: "2026-01-01 00:00:00",
    ...overrides,
  };
}

async function restoreWith(links_: unknown[]) {
  const res = await applyBackupPayload({
    version: 1,
    exportedAt: new Date().toISOString(),
    profile: [],
    links: links_,
    settings: [],
    themes: [],
  });
  return res;
}

async function restoredConfig(id: number): Promise<AbConfig | null> {
  // 0061: ab_config rides content_json — read the block through the projection.
  const rows = await db.select().from(blocks).where(eq(blocks.id, id));
  return rows[0] ? parseAbConfig(projectBlockToLinkRow(rows[0]).abConfig ?? null) : null;
}

describe("[integration] A/B config restore sanitization (#81)", () => {
  beforeAll(() => {
    // One page for the whole file — applyBackupPayload doesn't touch pages,
    // but seedPage has a UNIQUE slug so per-test seeding would collide.
    seedPage();
  });
  it("round-trips a valid running config verbatim", async () => {
    const res = await restoreWith([
      linkRow({ abConfig: JSON.stringify(goodConfig) }),
    ]);
    expect(res.success).toBe(true);
    expect(await restoredConfig(501)).toEqual(goodConfig);
  });

  it("keeps an ARCHIVED config archived (no live-split resurrection)", async () => {
    const archived = { ...goodConfig, status: "archived", winner: "B" as const };
    const res = await restoreWith([
      linkRow({ abConfig: JSON.stringify(archived) }),
    ]);
    expect(res.success).toBe(true);
    const cfg = await restoredConfig(501);
    expect(cfg?.status).toBe("archived");
    expect(cfg?.winner).toBe("B");
  });

  it("drops a javascript: variant B to null (allowlist, same as save path)", async () => {
    const res = await restoreWith([
      linkRow({ abConfig: JSON.stringify({ ...goodConfig, urlB: "javascript:alert(1)" }) }),
    ]);
    expect(res.success).toBe(true);
    expect(await restoredConfig(501)).toBeNull();
    // The link itself survives — only the config is dropped.
    const rows = await db.select().from(blocks).where(eq(blocks.id, 501));
    expect(projectBlockToLinkRow(rows[0]).url).toBe("https://example.com/a");
  });

  it("drops a data: variant B to null", async () => {
    await restoreWith([
      linkRow({ abConfig: JSON.stringify({ ...goodConfig, urlB: "data:text/html,<script>" }) }),
    ]);
    expect(await restoredConfig(501)).toBeNull();
  });

  it("drops malformed JSON to null without failing the restore", async () => {
    const res = await restoreWith([linkRow({ abConfig: "{broken" })]);
    expect(res.success).toBe(true);
    expect(await restoredConfig(501)).toBeNull();
  });

  it("drops configs whose weights do not sum to 100", async () => {
    await restoreWith([
      linkRow({ abConfig: JSON.stringify({ ...goodConfig, weightA: 30, weightB: 30 }) }),
    ]);
    expect(await restoredConfig(501)).toBeNull();
  });

  it("drops configs on non-URL link types (scope guard)", async () => {
    await restoreWith([
      linkRow({ type: "email", url: "mailto:x@example.com", abConfig: JSON.stringify(goodConfig) }),
    ]);
    expect(await restoredConfig(501)).toBeNull();
  });

  it("pre-A/B backups (no abConfig key) restore cleanly as null", async () => {
    const res = await restoreWith([linkRow()]);
    expect(res.success).toBe(true);
    expect(await restoredConfig(501)).toBeNull();
  });

  // ---- E.13: round-trips for the E.1/E.2 additions ----

  it("E.2: a time-boxed running config round-trips verbatim (window preserved)", async () => {
    const windowed = {
      ...goodConfig,
      startsAt: "2026-06-01T00:00",
      endsAt: "2026-06-30T23:59",
    };
    await restoreWith([linkRow({ abConfig: JSON.stringify(windowed) })]);
    const restored = await restoredConfig(501);
    expect(restored).not.toBeNull();
    expect(restored!.startsAt).toBe("2026-06-01T00:00");
    expect(restored!.endsAt).toBe("2026-06-30T23:59");
    expect(restored!.status).toBe("running"); // in-window configs keep serving
  });

  it("E.2: an ARCHIVED time-boxed config stays archived (window never resurrects)", async () => {
    await restoreWith([
      linkRow({
        abConfig: JSON.stringify({
          ...goodConfig,
          status: "archived",
          winner: "B",
          startsAt: "2026-06-01T00:00",
          endsAt: "2026-06-30T23:59",
        }),
      }),
    ]);
    const restored = await restoredConfig(501);
    expect(restored!.status).toBe("archived");
    expect(restored!.winner).toBe("B");
  });

  it("E.2: tampered window bounds are dropped like every other invalid config", async () => {
    // Unparseable bound (attacker edits the backup) — schema refine fails.
    await restoreWith([
      linkRow({ abConfig: JSON.stringify({ ...goodConfig, startsAt: "anytime soon" }) }),
    ]);
    expect(await restoredConfig(501)).toBeNull();

    // End-before-start would make the split permanently inactive — rejected.
    await restoreWith([
      linkRow({
        abConfig: JSON.stringify({
          ...goodConfig,
          startsAt: "2026-06-20T00:00",
          endsAt: "2026-06-10T00:00",
        }),
      }),
    ]);
    expect(await restoredConfig(501)).toBeNull();
  });

  it("E.1: the abAutoPromote toggle rides the settings KV through restore", async () => {
    // applyBackupPayload replaces the settings table wholesale, so a backup
    // carrying the toggle restores it verbatim (like every other app-behavior
    // KV). This is the intended semantics — settings are not secrets (the
    // standing settings-vs-env rule exists exactly for this class).
    const res = await applyBackupPayload({
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: [],
      links: [linkRow()],
      settings: [
        { key: "abAutoPromote", value: "on" },
        { key: "analyticsRetentionDays", value: "30" },
      ],
      themes: [],
    });
    expect(res.success).toBe(true);
    expect(await getSetting("abAutoPromote")).toBe("on");
    expect(await getSetting("analyticsRetentionDays")).toBe("30");
  });

  it("E.1: a backup WITHOUT the toggle restores it absent (defaults OFF)", async () => {
    await applyBackupPayload({
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: [],
      links: [],
      settings: [{ key: "analyticsRetentionDays", value: "7" }],
      themes: [],
    });
    // Absent key -> getSetting null -> the scanner's toggle check (=== "on")
    // reads OFF. Old backups can never enable automation.
    expect(await getSetting("abAutoPromote")).toBeNull();
  });

  it("E.26: a future-version (v:2) config in a backup is dropped, not half-applied", async () => {
    // Valid JSON, invalid schema: the version literal must reject it on the
    // way in exactly like malformed JSON (this build cannot honor v:2).
    await restoreWith([
      linkRow({ abConfig: JSON.stringify({ ...goodConfig, v: 2 }) }),
    ]);
    expect(await restoredConfig(501)).toBeNull();
  });

  // ---- E.18: EXPORT direction + export->import->export idempotence ----

  it("E.18: export carries ab_config + toggle verbatim; a full round-trip is idempotent", async () => {
    // Real rows for the export side (linkRow() fixtures above are payload
    // INPUTS, not DB rows). Time-boxed ARCHIVED test — the richest config:
    const archived = {
      ...goodConfig,
      status: "archived",
      winner: "B",
      startsAt: "2026-06-01T08:30",
      endsAt: "2026-06-30T18:00",
    };
    const seeded = seedLink({
      url: "https://example.com/winner",
      abConfig: JSON.stringify(archived),
    });
    await updateSetting("abAutoPromote", "on");

    // 1) Export: whole rows verbatim — no field drops on the way OUT.
    const p1 = await getBackupPayload();
    const exported = p1.links.find((l) => l.id === seeded.id);
    expect(exported?.abConfig).toBe(JSON.stringify(archived));
    expect(p1.settings.find((s) => s.key === "abAutoPromote")?.value).toBe("on");

    // 2) Import (sanitizer runs, must pass verbatim for valid input)...
    const res = await applyBackupPayload(p1);
    expect(res.success).toBe(true);
    expect(await restoredConfig(seeded.id)).toEqual(archived);
    // E.94: DIRECT post-restore toggle read — the p2==p1 settings equality
    // below only implies it; this asserts the restored state itself.
    expect(await getSetting("abAutoPromote")).toBe("on");

    // 3) ...and a re-export is byte-identical on the A/B-relevant slices:
    // configs (by link id) and settings. NOTE: whole-ROW link equality is
    // deliberately not asserted — the pre-existing restore schema validates
    // a reduced column set (#83-era design, out of #81 scope), so non-A/B
    // columns are not round-trip stable by construction. The #81 contract
    // is: ab_config (incl. window + winner) and the toggle KV survive a
    // full export -> import -> export loop unchanged.
    const p2 = await getBackupPayload();
    const configById = (rows: typeof p1.links) =>
      new Map([...rows].sort((a, b) => a.id - b.id).map((l) => [l.id, l.abConfig]));
    expect(configById(p2.links)).toEqual(configById(p1.links));
    const sortSettings = (rows: typeof p1.settings) =>
      [...rows].sort((a, b) => a.key.localeCompare(b.key));
    expect(sortSettings(p2.settings)).toEqual(sortSettings(p1.settings));
    expect(
      p2.links.find((l) => l.id === seeded.id)?.abConfig,
    ).toBe(JSON.stringify(archived));
  });

  it("E.44: export side - payload carries the KV + the window/winner config byte-for-byte", async () => {
    // E.13/E.18 pinned the IMPORT direction (restore sanitization + KV
    // round-trip). This closes the loop from the EXPORT side:
    // (1) the abAutoPromote settings row rides OUT of getBackupPayload;
    // (2) a config carrying the NEW fields (startsAt/endsAt window +
    //     winner) reaches the payload as the exact stored string — and
    //     matches the live row read back through the DB, so the payload
    //     can never be a re-serialized (key-reordered) variant of truth.
    await updateSetting(AB_AUTO_PROMOTE_SETTING, "on");

    const cfg: AbConfig = {
      ...goodConfig,
      status: "archived",
      winner: "B",
      startsAt: "2026-11-01T10:00",
      endsAt: "2026-11-08T10:00",
    };
    const stored = JSON.stringify(cfg);
    const link = seedLink({ title: "Export-side", abConfig: stored });

    const payload = await getBackupPayload();
    const kv = payload.settings.find((s) => s.key === AB_AUTO_PROMOTE_SETTING);
    expect(kv?.value).toBe("on");

    const inPayload = payload.links.find((l) => l.id === link.id)?.abConfig ?? null;
    const liveBlock = db.select().from(blocks).where(eq(blocks.id, link.id)).get();
    const live = liveBlock ? projectBlockToLinkRow(liveBlock).abConfig : null;
    expect(inPayload).toBe(stored); // verbatim, window + winner intact
    expect(inPayload).toBe(live); // payload == live row, byte-for-byte
    await updateSetting(AB_AUTO_PROMOTE_SETTING, "off"); // do not leak into later tests
  });

  // ---- E.58: restore -> REAL /go split serving (end-to-end) ----

  it("E.58: a restored ACTIVE ab_config actually splits /go serving end-to-end", async () => {
    // E.13 pinned the JSON SURVIVES restore; nothing exercised the SPLIT
    // with restored data. This restores a live 50/50 config, then serves
    // two visitors picked (pure-assisted) to sit on OPPOSITE sides of the
    // split: each must get ITS destination, and both clicks must be
    // RECORDED from the restored row with the matching variant label.
    vi.stubEnv("NODE_ENV", "production");
    vi.mocked(isBot).mockReturnValue(false);

    const vA = Array.from({ length: 50 }, (_, i) => `e58-va-${i}`).find(
      (v) => assignVariant(v, 501, 50, 50) === "A",
    )!;
    const vB = Array.from({ length: 50 }, (_, i) => `e58-vb-${i}`).find(
      (v) => assignVariant(v, 501, 50, 50) === "B",
    )!;

    const res = await restoreWith([linkRow({ abConfig: JSON.stringify(goodConfig) })]);
    expect(res.success).toBe(true);
    expect((await restoredConfig(501))?.status).toBe("running"); // live after restore

    const req = () =>
      new NextRequest("http://localhost:3000/go/501");
    const params = { params: Promise.resolve({ id: "501" }) };

    vi.mocked(getVisitorHash).mockReturnValueOnce(vA);
    const resA = await goGET(req(), params);
    expect(resA.headers.get("location")).toBe("https://example.com/a");

    vi.mocked(getVisitorHash).mockReturnValueOnce(vB);
    const resB = await goGET(req(), params);
    expect(resB.headers.get("location")).toBe("https://example.com/short");

    // Real recordClick ran (prod + human) — labels attributed per split:
    const rows = db
      .select({ variant: analyticsClicks.variant, c: sql<number>`count(*)` })
      .from(analyticsClicks)
      .where(eq(analyticsClicks.linkId, 501))
      .groupBy(analyticsClicks.variant)
      .all();
    expect(rows).toEqual([
      { variant: "A", c: 1 },
      { variant: "B", c: 1 },
    ]);

    vi.unstubAllEnvs();
  });
});

describe("restore → stats surface (#81 E.121)", () => {
  it("getLinkStats after restore parses the restored config and counts restored-era labels", async () => {
    // E.58 pinned /go SERVING after restore; the STATS detail surface reads
    // the same row (stats.link.abConfig is parsed by the ab-test-card).
    // Restore a RUNNING config with custom labels, add restored-era labeled
    // clicks, then pin BOTH the parse on the stats surface and the counts.
    const res = await restoreWith([linkRow({ abConfig: JSON.stringify(goodConfig) })]);
    expect(res.success).toBe(true);
    expect((await restoredConfig(501))?.status).toBe("running");

    await recordClick(501, "e121-a1", null, "click", "A");
    await recordClick(501, "e121-a2", null, "click", "A");
    await recordClick(501, "e121-b1", null, "click", "B");

    const stats = await getLinkStats(501, "30d");
    expect(stats).not.toBeNull();

    // The card-side parse: the stats surface carries a config that the
    // SHARED parser accepts, with the restored labels intact.
    const parsed = parseAbConfig(stats!.link.abConfig ?? null);
    expect(parsed).not.toBeNull();
    expect(parsed!.status).toBe("running");
    expect(parsed!.labelA).toBe("control");
    expect(parsed!.labelB).toBe("short");
    expect(parsed!.urlB).toBe("https://example.com/short");

    // The breakdown counts the restored-era labels exactly.
    expect(stats!.variants).toEqual({ a: 2, b: 1 });
    expect(stats!.totalClicks).toBe(3);
  });
});
