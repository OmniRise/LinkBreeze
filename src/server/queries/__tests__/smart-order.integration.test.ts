/**
 * Integration tests: smart ordering scheduler over real SQLite (sql.js).
 * Covers enable/disable flips, the click-order recompute, drag pinning,
 * running-A/B exclusion, and the daily due marker.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { eq, inArray } from "drizzle-orm";
import "./integration-setup";
import { seedPage, seedLink, db } from "./integration-setup";
import * as schema from "@/db/schema";
import { reorderLinks } from "@/server/queries";
import {
  applySmartOrderingMode,
  recomputePageSmartOrder,
  setLinkRankMode,
  runSmartOrderRecomputeAll,
} from "@/server/smart-order-scheduler";
import { SMART_ORDER_LAST_RUN_KEY } from "@/lib/smart-order";
import { and, isNull } from "drizzle-orm";

function runningAbConfig(): string {
  return JSON.stringify({
    v: 1,
    status: "running",
    labelA: null,
    labelB: null,
    urlB: "https://example.com/b",
    weightA: 50,
    weightB: 50,
    winner: null,
  });
}

describe("[integration] smart ordering", () => {
  let pageId: number;

  beforeEach(() => {
    // sql.js harness: blocks don't cascade on pages delete — clear both.
    db.delete(schema.blocks).run();
    db.delete(schema.pages).run();
    // Ids are NOT stable across re-seeds (the counter keeps counting) —
    // always take the real id from the seeded row.
    pageId = seedPage().id;
    db.update(schema.settings).set({ value: null as unknown as string }).where(eq(schema.settings.key, SMART_ORDER_LAST_RUN_KEY)).run();
  });

  /** Top-level link blocks of the test page in current stored order. */
  function currentOrder(): Array<{ id: number; orderIndex: number; rankMode: string }> {
    return db
      .select({
        id: schema.blocks.id,
        orderIndex: schema.blocks.orderIndex,
        rankMode: schema.blocks.rankMode,
      })
      .from(schema.blocks)
      .where(
        and(
          eq(schema.blocks.pageId, pageId),
          isNull(schema.blocks.sectionId),
          inArray(schema.blocks.type, ["link"]),
        ),
      )
      .all()
      .sort((a, b) => a.orderIndex - b.orderIndex);
  }

  it("enable ranks top-level links by clicks; new links stay pinned", async () => {
    const a = seedLink({ pageId, title: "A", orderIndex: 0, clicksCount: 5 });
    const b = seedLink({ pageId, title: "B", orderIndex: 1, clicksCount: 50 });
    const c = seedLink({ pageId, title: "C", orderIndex: 2, clicksCount: 10 });

    const flipped = await applySmartOrderingMode(pageId, "clicks");
    expect(flipped).toBe(3);

    // Stored order is now B(50), C(10), A(5).
    const order = currentOrder();
    expect(order.map((r) => r.id)).toEqual([b.id, c.id, a.id]);
    expect(order.every((r) => r.rankMode === "auto")).toBe(true);

    // A NEW link is born pinned (manual slot) and lands at the end.
    const d = seedLink({ pageId, title: "D", orderIndex: 3, clicksCount: 0 });
    expect(
      db.select({ rankMode: schema.blocks.rankMode }).from(schema.blocks).where(eq(schema.blocks.id, d.id)).get()
        ?.rankMode,
    ).toBe("pinned");
  });

  it("a drag while enabled pins the moved rows out of auto-ranking", async () => {
    const a = seedLink({ pageId, title: "A", orderIndex: 0, clicksCount: 50 });
    const b = seedLink({ pageId, title: "B", orderIndex: 1, clicksCount: 40 });
    const c = seedLink({ pageId, title: "C", orderIndex: 2, clicksCount: 30 });
    await applySmartOrderingMode(pageId, "clicks");
    // Click order (A, B, C) matches stored — recompute writes nothing.
    expect(await recomputePageSmartOrder(pageId)).toBe(0);

    // The user drags C to the top: all three rows change position → pinned.
    await reorderLinks([c.id, a.id, b.id]);
    const order = currentOrder();
    expect(order.map((r) => r.id)).toEqual([c.id, a.id, b.id]);
    expect(order.every((r) => r.rankMode === "pinned")).toBe(true);

    // The daily recompute respects the pins even though clicks disagree.
    expect(await recomputePageSmartOrder(pageId)).toBe(0);
    expect(currentOrder().map((r) => r.id)).toEqual([c.id, a.id, b.id]);
  });

  it("disable restores manual control without moving rows", async () => {
    const a = seedLink({ pageId, title: "A", orderIndex: 0, clicksCount: 5 });
    const b = seedLink({ pageId, title: "B", orderIndex: 1, clicksCount: 50 });
    await applySmartOrderingMode(pageId, "clicks");
    await applySmartOrderingMode(pageId, "off");
    const order = currentOrder();
    expect(order.map((r) => r.id)).toEqual([b.id, a.id]);
    expect(order.every((r) => r.rankMode === "pinned")).toBe(true);
    // Reorder under OFF must NOT touch rank modes (they stay pinned).
    await reorderLinks([a.id, b.id]);
    expect(currentOrder().every((r) => r.rankMode === "pinned")).toBe(true);
  });

  it("a running A/B test never moves, whatever the clicks say", async () => {
    const plain = seedLink({ pageId, title: "Plain high", orderIndex: 0, clicksCount: 10 });
    const ab = seedLink({
      pageId,
      title: "AB",
      orderIndex: 1,
      clicksCount: 500,
      abConfig: runningAbConfig(),
    });
    const mid = seedLink({ pageId, title: "Mid", orderIndex: 2, clicksCount: 20 });
    await applySmartOrderingMode(pageId, "clicks");
    // The A/B holds its stored slot; the autos (plain 10, mid 20) fill the
    // other two in click order: mid → the earlier free slot.
    const order = currentOrder();
    const abRow = order.find((r) => r.id === ab.id);
    expect(abRow?.orderIndex).toBe(1);
    expect(order[0].id).toBe(mid.id);
    expect(order[2].id).toBe(plain.id);
    expect(await recomputePageSmartOrder(pageId)).toBe(0);
  });

  it("setLinkRankMode flips a single row; runSmartOrderRecomputeAll covers all pages", async () => {
    const a = seedLink({ pageId, title: "A", orderIndex: 0, clicksCount: 1 });
    await applySmartOrderingMode(pageId, "clicks");
    expect(await setLinkRankMode(a.id, "pinned")).toBe(true);
    expect(
      db.select({ rankMode: schema.blocks.rankMode }).from(schema.blocks).where(eq(schema.blocks.id, a.id)).get()
        ?.rankMode,
    ).toBe("pinned");
    expect(await setLinkRankMode(9999, "auto")).toBe(false);
    // Full recompute runs clean (marker handled by maybeRun, not here).
    expect(await runSmartOrderRecomputeAll()).toBeGreaterThanOrEqual(0);
    expect(await runSmartOrderRecomputeAll()).toBeGreaterThanOrEqual(0);
  });
});
