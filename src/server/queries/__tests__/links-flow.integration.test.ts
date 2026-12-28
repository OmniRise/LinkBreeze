/**
 * Integration tests: guided visitor flows (#19) through the real DB layer.
 *
 * Locks down the block-system wiring a new lifted link kind rides on:
 * createLink stores a `flow` BLOCK (not a 'link' block with content kind),
 * the family-filtered queries return it, the projection carries flowConfig,
 * the tri-state update writes/leaves it correctly, and the /go ref
 * resolution reaches flow rows.
 */
import { describe, it, expect, beforeAll } from "vitest";
import "./integration-setup"; // temp DB, migrations, seed helpers
import { seedPage, db } from "./integration-setup";
import * as schema from "@/db/schema";

import {
  createLink,
  updateLink,
  deleteLink,
  getActiveLinks,
  getLink,
  getLinkByRef,
} from "@/server/queries";

let pageId: number;

beforeAll(() => {
  const page = seedPage();
  pageId = page.id;
});

const CANONICAL = JSON.stringify({
  v: 1,
  steps: [
    {
      title: "Who are you?",
      options: [
        { label: "A fan", url: null, next: 1 },
        { label: "Hire me", url: "https://example.com/hire", next: null },
      ],
    },
    { title: "For fans", options: [{ label: "Newsletter", url: "https://example.com/sub", next: null }] },
  ],
});

describe("[integration] guided visitor flow links", () => {
  it("creates a flow row as a lifted 'flow' block with the canonical flowConfig", async () => {
    const link = await createLink({
      pageId,
      title: "Choose your path",
      url: "",
      type: "flow",
      flowConfig: CANONICAL,
    });

    const block = db
      .select()
      .from(schema.blocks)
      .all()
      .find((b) => b.id === link.id);
    expect(block).toBeDefined();
    expect(block!.type).toBe("flow");
    const content = JSON.parse(block!.contentJson!) as Record<string, unknown>;
    expect(content.flowConfig).toBe(CANONICAL);
    expect(content.type).toBe("flow");
    expect(content.url).toBe("");

    // The projection speaks the legacy LinkRow shape + flowConfig.
    expect(link.type).toBe("flow");
    expect(link.flowConfig).toBe(CANONICAL);
  });

  it("is returned by the family-filtered active/all queries", async () => {
    const rows = await getActiveLinks(pageId);
    const flow = rows.find((l) => l.type === "flow");
    expect(flow).toBeDefined();
    expect(flow!.flowConfig).toBe(CANONICAL);
  });

  it("updates the config tri-state: present writes, absent leaves untouched", async () => {
    const link = await createLink({
      pageId,
      title: "Flow tri-state",
      url: "",
      type: "flow",
      flowConfig: CANONICAL,
    });

    // Absent key = untouched (an unrelated edit must not clobber the config).
    await updateLink(link.id, { title: "Flow renamed" });
    const afterRename = await getLink(link.id);
    expect(afterRename!.flowConfig).toBe(CANONICAL);
    expect(afterRename!.title).toBe("Flow renamed");

    // Present key = write (null clears, canonical JSON replaces).
    await updateLink(link.id, { flowConfig: null });
    const afterClear = await getLink(link.id);
    expect(afterClear!.flowConfig).toBeNull();
  });

  it("resolves through the /go ref namespace like every link-family row", async () => {
    const link = await createLink({
      pageId,
      title: "Flow /go",
      url: "",
      type: "flow",
      flowConfig: CANONICAL,
    });
    const byRef = await getLinkByRef(String(link.id));
    expect(byRef).toBeDefined();
    expect(byRef!.type).toBe("flow");
    expect(byRef!.flowConfig).toBe(CANONICAL);
  });

  it("deletes cleanly through the family-guarded deleteLink", async () => {
    const link = await createLink({
      pageId,
      title: "Flow delete",
      url: "",
      type: "flow",
      flowConfig: CANONICAL,
    });
    await deleteLink(link.id);
    expect(await getLink(link.id)).toBeNull();
  });
});
