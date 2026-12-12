/**
 * Integration tests: saved link filters (v1.7) — PRIVATE per admin account.
 * Real DB layer (sql.js temp database, fresh migrations).
 */
import { describe, it, expect, beforeAll } from "vitest";
import "./integration-setup";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  getSavedFilters,
  getSavedFilter,
  countSavedFilters,
  createSavedFilter,
  deleteSavedFilter,
} from "@/server/queries/saved-filters";

let userA: number;
let userB: number;

beforeAll(async () => {
  const a = await db
    .insert(users)
    .values({ username: "filter-a", passwordHash: "x" })
    .returning();
  const b = await db
    .insert(users)
    .values({ username: "filter-b", passwordHash: "x" })
    .returning();
  userA = a[0].id;
  userB = b[0].id;
});

describe("[integration] saved link filters", () => {
  it("creates and lists filters for a user, newest last", async () => {
    await createSavedFilter(userA, "Press", '{"tags":["press"]}');
    await createSavedFilter(userA, "Media", '{"tags":["press","news"]}');
    const rows = await getSavedFilters(userA);
    expect(rows.map((r) => r.name)).toEqual(["Press", "Media"]);
    expect(await countSavedFilters(userA)).toBe(2);
  });

  it("filters are PRIVATE per account: user B never sees user A's rows", async () => {
    const rows = await getSavedFilters(userB);
    expect(rows).toEqual([]);
    expect(await countSavedFilters(userB)).toBe(0);
  });

  it("getSavedFilter is ownership-scoped: another user's id reads null", async () => {
    const own = await getSavedFilter(1, userA);
    expect(own?.name).toBe("Press");
    const foreign = await getSavedFilter(1, userB);
    expect(foreign).toBeNull();
  });

  it("deleteSavedFilter removes only the owning user's row", async () => {
    const removed = await deleteSavedFilter(2, userA);
    expect(removed).toBe(true);
    expect(await getSavedFilter(2, userA)).toBeNull();
    // user B cannot delete user A's remaining row — and it survives.
    const foreignDelete = await deleteSavedFilter(1, userB);
    expect(foreignDelete).toBe(false);
    expect(await getSavedFilter(1, userA)).not.toBeNull();
  });

  it("deleting a user cascades their saved filters", async () => {
    await db.delete(users).where(eq(users.id, userA));
    expect(await getSavedFilters(userA)).toEqual([]);
  });
});
