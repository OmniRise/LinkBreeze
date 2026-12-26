import { describe, it, expect } from "vitest";
import {
  parseSmartOrderMode,
  parseLinkRankMode,
  isSmartOrderDue,
  planSmartOrder,
  type SmartOrderEntry,
} from "../smart-order";

const DAY = 24 * 60 * 60 * 1000;

function entry(overrides: Partial<SmartOrderEntry> & { id: number }): SmartOrderEntry {
  return {
    orderIndex: overrides.id,
    rankMode: "auto",
    clicksCount: 0,
    abActive: false,
    isActive: true,
    ...overrides,
  };
}

describe("parse helpers", () => {
  it("falls back to off / pinned for unknown values", () => {
    expect(parseSmartOrderMode("clicks")).toBe("clicks");
    expect(parseSmartOrderMode("ctr")).toBe("off");
    expect(parseSmartOrderMode(null)).toBe("off");
    expect(parseLinkRankMode("auto")).toBe("auto");
    expect(parseLinkRankMode("hover")).toBe("pinned");
    expect(parseLinkRankMode(undefined)).toBe("pinned");
  });
});

describe("isSmartOrderDue", () => {
  it("runs when never run, is inside the interval, and after it", () => {
    const now = 1_800_000_000_000;
    expect(isSmartOrderDue(now, null)).toBe(true);
    expect(isSmartOrderDue(now, "not-a-date")).toBe(true);
    expect(isSmartOrderDue(now, new Date(now - DAY / 2).toISOString())).toBe(false);
    expect(isSmartOrderDue(now, new Date(now - DAY).toISOString())).toBe(true);
  });
});

describe("planSmartOrder", () => {
  it("orders mobile entries by clicks desc and leaves pinned rows unwritten", () => {
    // Stored order: A(0, 5 clicks), B(1, 50), C(2, 10). B should take slot 0,
    // C slot 1, A slot 2; the plan writes only the changed autos.
    const plan = planSmartOrder([
      entry({ id: 1, orderIndex: 0, clicksCount: 5 }),
      entry({ id: 2, orderIndex: 1, clicksCount: 50 }),
      entry({ id: 3, orderIndex: 2, clicksCount: 10 }),
    ]);
    expect(plan).toEqual([
      { id: 2, orderIndex: 0 },
      { id: 3, orderIndex: 1 },
      { id: 1, orderIndex: 2 },
    ]);
  });

  it("keeps pinned entries exactly in place and ranks around them", () => {
    // A pinned at 0 with few clicks; B and C autos swap into click order.
    const plan = planSmartOrder([
      entry({ id: 1, orderIndex: 0, clicksCount: 1, rankMode: "pinned" }),
      entry({ id: 2, orderIndex: 1, clicksCount: 20 }),
      entry({ id: 3, orderIndex: 2, clicksCount: 40 }),
    ]);
    expect(plan).toEqual([
      { id: 3, orderIndex: 1 },
      { id: 2, orderIndex: 2 },
    ]);
  });

  it("excludes running A/B tests from movement without pinning others", () => {
    const plan = planSmartOrder([
      entry({ id: 1, orderIndex: 0, clicksCount: 300, abActive: true }),
      entry({ id: 2, orderIndex: 1, clicksCount: 5 }),
      entry({ id: 3, orderIndex: 2, clicksCount: 40 }),
      entry({ id: 4, orderIndex: 3, clicksCount: 20 }),
    ]);
    // Slot 0 stays with the A/B; autos fill 1..3 by clicks: 3, 4, 2.
    expect(plan).toEqual([
      { id: 3, orderIndex: 1 },
      { id: 4, orderIndex: 2 },
      { id: 2, orderIndex: 3 },
    ]);
  });

  it("never moves inactive links and skips their slots", () => {
    const plan = planSmartOrder([
      entry({ id: 1, orderIndex: 0, clicksCount: 999, isActive: false }),
      entry({ id: 2, orderIndex: 1, clicksCount: 30 }),
      entry({ id: 3, orderIndex: 2, clicksCount: 10 }),
    ]);
    // Inactive id 1 keeps slot 0 untouched; autos fill 1..2 in click order
    // (already correct → no writes at all).
    expect(plan).toEqual([]);
  });

  it("is a no-op when everything is already in click order", () => {
    const plan = planSmartOrder([
      entry({ id: 1, orderIndex: 0, clicksCount: 100 }),
      entry({ id: 2, orderIndex: 1, clicksCount: 50 }),
      entry({ id: 3, orderIndex: 2, clicksCount: 10 }),
    ]);
    expect(plan).toEqual([]);
  });

  it("breaks click ties by current order (stable)", () => {
    const plan = planSmartOrder([
      entry({ id: 9, orderIndex: 0, clicksCount: 7 }),
      entry({ id: 4, orderIndex: 1, clicksCount: 7 }),
    ]);
    expect(plan).toEqual([]);
  });

  it("returns an empty plan for an empty page", () => {
    expect(planSmartOrder([])).toEqual([]);
  });
});
