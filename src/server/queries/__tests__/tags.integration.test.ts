/**
 * Integration tests: link tags (v1.7) through the real DB layer (sql.js
 * temp database, fresh migrations) — join-table CRUD, replace semantics,
 * cascade delete, and the read map.
 */
import { describe, it, expect, beforeAll } from "vitest";
import "./integration-setup";
import { seedPage } from "./integration-setup";
import { createLink, deleteLink, getAllLinks } from "@/server/queries";
import { getTagsForLinks, setLinkTags } from "@/server/queries/tags";

let pageId: number;

beforeAll(() => {
  const page = seedPage();
  pageId = page.id;
});

describe("[integration] link tags CRUD", () => {
  it("writes and reads back a tag set", async () => {
    const link = await createLink({ pageId, title: "Tagged", url: "https://a.example" });
    await setLinkTags(link.id, ["press", "news"]);
    const map = await getTagsForLinks([link.id]);
    expect(map.get(link.id)).toEqual(["press", "news"]);
  });

  it("replace semantics: setting tags removes the previous set", async () => {
    const link = await createLink({ pageId, title: "Replace", url: "https://b.example" });
    await setLinkTags(link.id, ["one", "two"]);
    await setLinkTags(link.id, ["three"]);
    const map = await getTagsForLinks([link.id]);
    expect(map.get(link.id)).toEqual(["three"]);
  });

  it("an empty array clears every tag on the link", async () => {
    const link = await createLink({ pageId, title: "Clear", url: "https://c.example" });
    await setLinkTags(link.id, ["temp"]);
    await setLinkTags(link.id, []);
    const map = await getTagsForLinks([link.id]);
    expect(map.has(link.id)).toBe(false);
  });

  it("normalizes on write (trim/lowercase/dedupe) so the unique pair holds", async () => {
    const link = await createLink({ pageId, title: "Norm", url: "https://d.example" });
    await setLinkTags(link.id, ["  Press ", "PRESS", "press"]);
    const map = await getTagsForLinks([link.id]);
    expect(map.get(link.id)).toEqual(["press"]);
  });

  it("unsets links are simply missing from the map; empty input = empty map", async () => {
    await createLink({ pageId, title: "Untagged", url: "https://e.example" });
    const links = await getAllLinks(pageId);
    const map = await getTagsForLinks(links.map((l) => l.id));
    expect(map.size).toBeLessThanOrEqual(links.length);
    expect(await getTagsForLinks([])).toEqual(new Map());
  });

  it("deleting a link cascades its tag rows", async () => {
    const link = await createLink({ pageId, title: "Doomed", url: "https://f.example" });
    await setLinkTags(link.id, ["ghost"]);
    await deleteLink(link.id);
    const map = await getTagsForLinks([link.id]);
    expect(map.has(link.id)).toBe(false);
  });
});
