/**
 * REST v1 wire tests: product links (#17) through the public API — create
 * and PUT encode productConfig end to end (the api-links write path, not
 * just the admin action), the wire row carries productConfig, and the
 * config clears when the type moves away.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import "../../../../server/queries/__tests__/integration-setup";
import { seedPage, db } from "../../../../server/queries/__tests__/integration-setup";
import * as schema from "@/db/schema";
import { LINK_FAMILY_BLOCK_TYPES } from "@/server/blocks";
import { NextRequest } from "next/server";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { POST as createRoute } from "@/app/api/v1/links/route";
import { PUT as putRoute } from "@/app/api/v1/links/[id]/route";
import { createApiKey } from "@/server/api-keys";

let KEY = "";
let ipCounter = 0;

function req(
  path: string,
  body: unknown,
  method = "POST",
): NextRequest {
  ipCounter += 1;
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: ["Bearer", KEY].join(" "),
      "x-forwarded-for": `10.101.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`,
    },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  KEY = (await createApiKey()).key;
  seedPage({ slug: "product-api-page", title: "Product API Page" });
});

describe("[integration] REST v1 product links", () => {
  it("creates a product with canonical productConfig through POST", async () => {
    const res = await createRoute(
      req("/api/v1/links", {
        pageSlug: "product-api-page",
        title: "API Stickers",
        url: "https://buy.stripe.com/api_test",
        type: "product",
        productPrice: "  $12.00  ",
        description: "From the API.",
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data.type).toBe("product");
    expect(body.data.productConfig).toBe('{"price":"$12.00"}');

    const block = db
      .select()
      .from(schema.blocks)
      .all()
      .find((b) => b.id === body.data.id);
    expect(block!.type).toBe("product");
    expect(LINK_FAMILY_BLOCK_TYPES).toContain("product");
  });

  it("defaults the price to an empty string when absent", async () => {
    const res = await createRoute(
      req("/api/v1/links", {
        pageSlug: "product-api-page",
        title: "Priceless",
        url: "https://gumroad.com/l/priceless",
        type: "product",
      }),
    );
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data.productConfig).toBe('{"price":""}');
  });

  it("updates the price through PUT and clears it on a type switch", async () => {
    const created = await createRoute(
      req("/api/v1/links", {
        pageSlug: "product-api-page",
        title: "API Ebook",
        url: "https://buy.stripe.com/api_ebook",
        type: "product",
        productPrice: "$19",
      }),
    );
    const createdBody = (await created.json()) as { data: { id: number } };
    const { id } = createdBody.data;

    const updated = await putRoute(
      req(`/api/v1/links/${id}`, { productPrice: "$25" }, "PUT"),
      { params: Promise.resolve({ id: String(id) }) },
    );
    expect(updated.status).toBe(200);
    const updatedBody = (await updated.json()) as { data: Record<string, unknown> };
    expect(updatedBody.data.productConfig).toBe('{"price":"$25"}');

    const cleared = await putRoute(
      req(`/api/v1/links/${id}`, { type: "url" }, "PUT"),
      { params: Promise.resolve({ id: String(id) }) },
    );
    const clearedBody = (await cleared.json()) as { data: Record<string, unknown> };
    expect(clearedBody.data.type).toBe("url");
    expect(clearedBody.data.productConfig).toBeNull();
  });
});
