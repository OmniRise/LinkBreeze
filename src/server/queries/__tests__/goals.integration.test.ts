/**
 * Integration tests: conversion-goal aggregation (queries/goals.ts) over
 * real SQLite (sql.js) + goal persistence through createLink/updateLink.
 */
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import "./integration-setup";
import { seedPage, seedLink, db } from "./integration-setup";
import * as schema from "@/db/schema";
import { getGoalsOverview } from "@/server/queries/goals";

function freshPage(): number {
  // NOTE: this branch is cut from develop (no 0062) — page_snapshots does
  // not exist here; pages delete cascades blocks/sections/forms.
  db.delete(schema.pages).run();
  return seedPage().id;
}

describe("[integration] getGoalsOverview", () => {
  it("aggregates per-goal links + clicks and page conversion sources", async () => {
    const pageId = freshPage();
    seedLink({ pageId, title: "Signup CTA", goal: "signup", clicksCount: 12 });
    seedLink({ pageId, title: "Second signup", goal: "signup", clicksCount: 8, orderIndex: 1 });
    seedLink({ pageId, title: "Newsletter CTA", goal: "newsletter", clicksCount: 5, orderIndex: 2 });
    seedLink({ pageId, title: "No goal", clicksCount: 99, orderIndex: 3 });
    // Conversion sources: one intake form with two submissions + one subscriber.
    const form = db
      .insert(schema.forms)
      .values({ pageId, title: "Contact", placement: "flow" })
      .returning()
      .get();
    db.insert(schema.formSubmissions)
      .values([{ formId: form.id, data: "{}" }, { formId: form.id, data: "{}" }])
      .run();
    db.insert(schema.subscribers).values({ email: "a@example.com" }).run();
    db.update(schema.pages).set({ viewsCount: 500 }).where(eq(schema.pages.id, pageId)).run();

    const overview = await getGoalsOverview(pageId);
    expect(overview.pageViews).toBe(500);
    expect(overview.submissions).toBe(2);
    expect(overview.subscribers).toBe(1);
    expect(overview.goals).toHaveLength(2);
    const signup = overview.goals.find((g) => g.goal === "signup")!;
    expect(signup.links).toBe(2);
    expect(signup.clicks).toBe(20);
    const newsletter = overview.goals.find((g) => g.goal === "newsletter")!;
    expect(newsletter.links).toBe(1);
    expect(newsletter.clicks).toBe(5);
  });

  it("returns empty goals for a page without marked links", async () => {
    const pageId = freshPage();
    seedLink({ pageId, title: "Plain" });
    const overview = await getGoalsOverview(pageId);
    expect(overview.goals).toHaveLength(0);
  });
});
