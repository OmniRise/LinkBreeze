/**
 * Integration tests: feed links (#16) through the real DB layer.
 *
 * Locks down the block-system wiring a new lifted link kind rides on:
 * createLink stores a `feed` BLOCK (not a 'link' block with content
 * kind), the family-filtered queries return it, the projection carries
 * feedConfig, the tri-state update writes/leaves it correctly, and the
 * /go ref resolution reaches feed rows.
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

describe("[integration] feed links", () => {
  it("creates a feed row as a lifted 'feed' block with canonical feedConfig", async () => {
    const link = await createLink({
      pageId,
      title: "Latest posts",
      url: "https://blog.example/feed.xml",
      type: "feed",
      feedConfig: '{"itemCount":5,"refreshMinutes":30}',
    });

    const block = db
      .select()
      .from(schema.blocks)
      .all()
      .find((b) => b.id === link.id);
    expect(block).toBeDefined();
    expect(block!.type).toBe("feed");
    const content = JSON.parse(block!.contentJson!) as Record<string, unknown>;
    expect(content.feedConfig).toBe('{"itemCount":5,"refreshMinutes":30}');
    expect(content.url).toBe("https://blog.example/feed.xml");

    // The projection speaks the legacy LinkRow shape + feedConfig.
    expect(link.type).toBe("feed");
    expect(link.feedConfig).toBe('{"itemCount":5,"refreshMinutes":30}');
  });

  it("is returned by the family-filtered active/all queries", async () => {
    const rows = await getActiveLinks(pageId);
    const feed = rows.find((l) => l.type === "feed");
    expect(feed).toBeDefined();
    expect(feed!.feedConfig).toBe('{"itemCount":5,"refreshMinutes":30}');
  });

  it("updates the config tri-state: present writes, absent leaves untouched", async () => {
    const link = await createLink({
      pageId,
      title: "Feed tri-state",
      url: "https://tri.example/feed.xml",
      type: "feed",
      feedConfig: '{"itemCount":3,"refreshMinutes":60}',
    });

    // Absent key = untouched (an unrelated edit must not clobber the config).
    await updateLink(link.id, { title: "Feed renamed" });
    const afterRename = await getLink(link.id);
    expect(afterRename!.feedConfig).toBe('{"itemCount":3,"refreshMinutes":60}');
    expect(afterRename!.title).toBe("Feed renamed");

    // Present key = write (null clears, canonical JSON replaces).
    await updateLink(link.id, { feedConfig: '{"itemCount":8,"refreshMinutes":240}' });
    const afterWrite = await getLink(link.id);
    expect(afterWrite!.feedConfig).toBe('{"itemCount":8,"refreshMinutes":240}');
  });

  it("resolves through the /go ref namespace like every link-family row", async () => {
    const link = await createLink({
      pageId,
      title: "Feed /go",
      url: "https://gores.example/feed.xml",
      type: "feed",
    });
    const byRef = await getLinkByRef(String(link.id));
    expect(byRef).toBeDefined();
    expect(byRef!.type).toBe("feed");
    expect(byRef!.url).toBe("https://gores.example/feed.xml");
  });

  it("deletes cleanly through the family-guarded deleteLink", async () => {
    const link = await createLink({
      pageId,
      title: "Feed delete",
      url: "https://del.example/feed.xml",
      type: "feed",
    });
    await deleteLink(link.id);
    expect(await getLink(link.id)).toBeNull();
  });
});
