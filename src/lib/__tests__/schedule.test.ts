import { describe, expect, it } from "vitest";
import { isWithinScheduleWindow, normalizeScheduleValue, parseScheduleTime } from "@/lib/schedule";

const at = (iso: string) => Date.parse(`${iso}Z`);

describe("parseScheduleTime", () => {
  it("reads datetime-local values as UTC", () => {
    expect(parseScheduleTime("2026-12-10T14:30")).toBe(at("2026-12-10T14:30:00"));
  });
  it("reads SQLite datetime values (space + seconds)", () => {
    expect(parseScheduleTime("2026-12-10 14:30:05")).toBe(at("2026-12-10T14:30:05"));
  });
  it("empty/malformed values are no bound", () => {
    expect(parseScheduleTime(null)).toBeNull();
    expect(parseScheduleTime("")).toBeNull();
    expect(parseScheduleTime("morgen")).toBeNull();
  });
});

describe("normalizeScheduleValue", () => {
  it("turns datetime-local values into SQLite's canonical shape", () => {
    expect(normalizeScheduleValue("2026-12-10T14:30")).toBe("2026-12-10 14:30:00");
  });
  it("keeps already canonical values (seconds included)", () => {
    expect(normalizeScheduleValue("2026-12-10 14:30:05")).toBe("2026-12-10 14:30:05");
  });
  it("empty or unparseable = no bound", () => {
    expect(normalizeScheduleValue(null)).toBeNull();
    expect(normalizeScheduleValue(undefined)).toBeNull();
    expect(normalizeScheduleValue("")).toBeNull();
    expect(normalizeScheduleValue("morgen")).toBeNull();
  });
  it("produces a value SQL string comparison reads correctly", () => {
    // The historical bug: '...T...' > '... ...' on the same day, so a start
    // earlier today still counted as future. Canonical values compare fine.
    const start = normalizeScheduleValue("2026-12-10T09:00")!;
    expect(start < "2026-12-10 12:00:00").toBe(true);
    expect("2026-12-10T09:00" < "2026-12-10 12:00:00").toBe(false);
  });
});

describe("isWithinScheduleWindow", () => {
  const now = at("2026-12-10T12:00:00");
  it("no window = always inside", () => {
    expect(isWithinScheduleWindow(null, null, now)).toBe(true);
  });
  it("before start / after end are outside", () => {
    expect(isWithinScheduleWindow("2026-12-10T12:01", null, now)).toBe(false);
    expect(isWithinScheduleWindow(null, "2026-12-10T11:59", now)).toBe(false);
  });
  it("inside the window", () => {
    expect(isWithinScheduleWindow("2026-12-10T11:00", "2026-12-10T13:00", now)).toBe(true);
  });
  it("open-ended bounds", () => {
    expect(isWithinScheduleWindow("2026-12-10T11:00", null, now)).toBe(true);
    expect(isWithinScheduleWindow(null, "2026-12-10T13:00", now)).toBe(true);
  });
});
