/**
 * Integration tests: product links (#17) through the real DB layer.
 *
 * Locks down the block-system wiring a new lifted link kind rides on:
 * createLink stores a `product` BLOCK (not a 'link' block with content
 * kind), the family-filtered queries return it, the projection carries
 * productConfig, the tri-state update writes/leaves it correctly, and the
 * /go ref resolution reaches product rows.
 */
import { describe, it, expect, beforeAll } from "vitest";
import "./integration-setup"; // temp DB, migrations, seed helpers
import { seedPage, db } from "./integration-setup";
import * as schema from "@/db/schema";

import {
  createLink,
  updateLink,
  getActiveLinks,
  getLink,
  getLinkByRef,
} from "@/server/queries";

let pageId: number;

beforeAll(() => {
  const page = seedPage();
  pageId = page.id;
});

describe("[integration] product links", () => {
  it("creates a product row as a lifted 'product' block with canonical productConfig", async () => {
    const link = await createLink({
      pageId,
      title: "Sticker pack",
      url: "https://buy.stripe.com/test_abc",
      type: "product",
      productConfig: '{"price":"$9.00"}',
      imageUrl: "https://cdn.example.com/stickers.jpg",
      description: "Five vinyl stickers.",
    });

    const block = db
      .select()
      .from(schema.blocks)
      .all()
      .find((b) => b.id === link.id);
    expect(block).toBeDefined();
    expect(block!.type).toBe("product");
    const content = JSON.parse(block!.contentJson!) as Record<string, unknown>;
    expect(content.productConfig).toBe('{"price":"$9.00"}');
    expect(content.url).toBe("https://buy.stripe.com/test_abc");
    expect(content.imageUrl).toBe("https://cdn.example.com/stickers.jpg");

    // The projection speaks the legacy LinkRow shape + productConfig.
    expect(link.type).toBe("product");
    expect(link.productConfig).toBe('{"price":"$9.00"}');
  });

  it("is returned by the family-filtered active query", async () => {
    const rows = await getActiveLinks(pageId);
    const product = rows.find((l) => l.type === "product");
    expect(product).toBeDefined();
    expect(product!.productConfig).toBe('{"price":"$9.00"}');
  });

  it("resolves through /go refs (numeric + slug)", async () => {
    const link = await createLink({
      pageId,
      title: "Course",
      url: "https://gumroad.com/l/course",
      type: "product",
      productConfig: '{"price":"$49"}',
      redirectSlug: "course",
    });
    expect((await getLink(link.id))!.type).toBe("product");
    expect((await getLinkByRef(String(link.id)))!.id).toBe(link.id);
    expect((await getLinkByRef("Course"))!.id).toBe(link.id);
    expect((await getLinkByRef("course"))!.redirectSlug).toBe("course");
  });

  it("writes productConfig only through the tri-state update", async () => {
    const created = await createLink({
      pageId,
      title: "Ebook",
      url: "https://buy.stripe.com/test_ebook",
      type: "product",
      productConfig: '{"price":"$19"}',
    });

    // Absent key = unchanged.
    await updateLink(created.id, { title: "Ebook v2" });
    expect((await getLink(created.id))!.productConfig).toBe('{"price":"$19"}');

    // Present key = write (including clearing).
    await updateLink(created.id, { productConfig: '{"price":"$25"}' });
    expect((await getLink(created.id))!.productConfig).toBe('{"price":"$25"}');
    await updateLink(created.id, { productConfig: null });
    expect((await getLink(created.id))!.productConfig).toBeNull();
  });

  it("clears productConfig when the type moves away from product", async () => {
    const created = await createLink({
      pageId,
      title: "Was a product",
      url: "https://buy.stripe.com/test_old",
      type: "product",
      productConfig: '{"price":"$5"}',
    });
    await updateLink(created.id, { type: "url", productConfig: null });
    const row = await getLink(created.id);
    expect(row!.type).toBe("url");
    expect(row!.productConfig).toBeNull();
  });
});
