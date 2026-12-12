/**
 * Link-guardian pure scheduling logic (v1.7).
 */
import { describe, it, expect } from "vitest";
import {
  parseGuardianSchedule,
  isGuardianDue,
  parseGuardianSnapshot,
  serializeGuardianSnapshot,
  snapshotsDiffer,
  snapshotDiff,
  isCertExpiringSoon,
  CERT_EXPIRING_DAYS,
} from "@/lib/guardian-schedule";

describe("parseGuardianSchedule", () => {
  it("accepts the three known values and defaults to off", () => {
    expect(parseGuardianSchedule("off")).toBe("off");
    expect(parseGuardianSchedule("daily")).toBe("daily");
    expect(parseGuardianSchedule("weekly")).toBe("weekly");
    expect(parseGuardianSchedule("hourly")).toBe("off");
    expect(parseGuardianSchedule(null)).toBe("off");
    expect(parseGuardianSchedule(undefined)).toBe("off");
    expect(parseGuardianSchedule("")).toBe("off");
  });
});

describe("isGuardianDue", () => {
  const now = Date.UTC(2026, 11, 12, 12, 0, 0);

  it("never runs when off", () => {
    expect(isGuardianDue(now, "off", null)).toBe(false);
  });

  it("runs immediately when never run", () => {
    expect(isGuardianDue(now, "daily", null)).toBe(true);
    expect(isGuardianDue(now, "weekly", null)).toBe(true);
  });

  it("daily: due after 24h, not before", () => {
    const last = new Date(now - 25 * 3600_000).toISOString();
    expect(isGuardianDue(now, "daily", last)).toBe(true);
    const recent = new Date(now - 2 * 3600_000).toISOString();
    expect(isGuardianDue(now, "daily", recent)).toBe(false);
    const exact = new Date(now - 24 * 3600_000).toISOString();
    expect(isGuardianDue(now, "daily", exact)).toBe(true);
  });

  it("weekly: due after 7d, not before", () => {
    expect(isGuardianDue(now, "weekly", new Date(now - 8 * 86400_000).toISOString())).toBe(true);
    expect(isGuardianDue(now, "weekly", new Date(now - 2 * 86400_000).toISOString())).toBe(false);
  });

  it("an unparseable lastRunAt counts as never run", () => {
    expect(isGuardianDue(now, "daily", "garbage")).toBe(true);
  });
});

describe("snapshot parse/serialize/diff", () => {
  const snap = { finalUrl: "https://a/final", title: "A", ogImage: "https://a/img.png" };

  it("round-trips through JSON", () => {
    expect(parseGuardianSnapshot(serializeGuardianSnapshot(snap))).toEqual(snap);
  });

  it("returns null for garbage / non-JSON", () => {
    expect(parseGuardianSnapshot(null)).toBeNull();
    expect(parseGuardianSnapshot("")).toBeNull();
    expect(parseGuardianSnapshot("{not json")).toBeNull();
    expect(parseGuardianSnapshot("42")).toBeNull();
  });

  it("differs on finalUrl / title / ogImage changes only", () => {
    expect(snapshotsDiffer(snap, { ...snap })).toBe(false);
    expect(snapshotsDiffer(snap, { ...snap, finalUrl: "https://b/" })).toBe(true);
    expect(snapshotsDiffer(snap, { ...snap, title: "B" })).toBe(true);
    expect(snapshotsDiffer(snap, { ...snap, ogImage: null })).toBe(true);
    expect(snapshotsDiffer(null, snap)).toBe(false);
    expect(snapshotsDiffer(snap, null)).toBe(false);
  });

  it("snapshotDiff reports only the changed fields", () => {
    const diff = snapshotDiff(snap, { finalUrl: "https://b/", title: "A", ogImage: null });
    expect(diff).toEqual([
      { field: "finalUrl", from: "https://a/final", to: "https://b/" },
      { field: "ogImage", from: "https://a/img.png", to: "" },
    ]);
    expect(snapshotDiff(snap, { ...snap })).toEqual([]);
  });
});

describe("isCertExpiringSoon", () => {
  const now = Date.UTC(2026, 11, 12);

  it("fires within the warning horizon", () => {
    expect(isCertExpiringSoon(new Date(now + 5 * 86400_000).toISOString(), now)).toBe(true);
    expect(isCertExpiringSoon(new Date(now).toISOString(), now)).toBe(true); // today
  });

  it("stays quiet outside the horizon", () => {
    expect(
      isCertExpiringSoon(new Date(now + (CERT_EXPIRING_DAYS + 5) * 86400_000).toISOString(), now),
    ).toBe(false);
  });

  it("null / garbage never fire", () => {
    expect(isCertExpiringSoon(null, now)).toBe(false);
    expect(isCertExpiringSoon("nope", now)).toBe(false);
  });
});
