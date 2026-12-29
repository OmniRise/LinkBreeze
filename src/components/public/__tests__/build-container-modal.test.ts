import { describe, it, expect } from "vitest";
import {
  buildContainerDialogHtml,
  containerOpenHandler,
} from "@/components/public/build-container-modal";
import type { LinkRow } from "@/server/queries";

const baseLink = {
  id: 42,
  title: "Projekte",
  description: null,
  type: "container",
  url: "",
  redirectSlug: null,
  containerConfig: null,
} as unknown as LinkRow;

const cfg = (items: unknown[]) => JSON.stringify(items);

describe("container dialog rendering", () => {
  it("builds a dialog with a stable id and the card open handler targets it", () => {
    const html = buildContainerDialogHtml(baseLink);
    expect(html).toContain('<dialog id="lb-container-42"');
    expect(html).toContain("lb-popup-dialog");
    expect(containerOpenHandler(baseLink)).toContain("lb-container-42");
    expect(containerOpenHandler(baseLink)).toContain("showModal()");
    expect(containerOpenHandler(baseLink)).toContain("type:'open'");
  });

  it("renders items as full-width buttons riding /go?c=<id>", () => {
    const html = buildContainerDialogHtml({
      ...baseLink,
      containerConfig: cfg([
        { id: 3, label: "Docs", url: "https://docs.example.com" },
        { id: 4, label: "Shop", url: "https://shop.example.com", slug: "shop" },
      ]),
    } as LinkRow);
    expect(html).toContain('href="/go/42?c=3"');
    expect(html).toContain('href="/go/shop"');
    expect(html).toContain(">Docs<");
    expect(html).toContain(">Shop<");
    expect(html).toContain('target="_blank"');
  });

  it("uses the link's redirect slug as the ref", () => {
    const html = buildContainerDialogHtml({
      ...baseLink,
      redirectSlug: "folder",
      containerConfig: cfg([{ id: 3, label: "Docs", url: "https://docs.example.com" }]),
    } as LinkRow);
    expect(html).toContain('href="/go/folder?c=3"');
  });

  it("drops expired and target-less items at render time", () => {
    const html = buildContainerDialogHtml({
      ...baseLink,
      containerConfig: cfg([
        { id: 1, label: "Past", url: "https://past.example.com", scheduleEnd: "2020-01-01 00:00:00" },
        { id: 2, label: "Future", url: "https://future.example.com", scheduleStart: "2099-01-01 00:00:00" },
        { id: 3, label: "Dead", url: "" },
        { id: 4, label: "Live", url: "https://live.example.com" },
      ]),
    } as LinkRow);
    expect(html).not.toContain("Past");
    expect(html).not.toContain("Future");
    expect(html).not.toContain("Dead");
    expect(html).toContain(">Live<");
  });

  it("renders nothing when no item survives and shows the muted description", () => {
    const html = buildContainerDialogHtml({ ...baseLink, description: "Kleine Auswahl" } as LinkRow);
    expect(html).not.toContain("lb-popup-cta");
    expect(html).toContain("Kleine Auswahl");
  });

  it("escapes user-controlled fields (title, description, labels)", () => {
    const html = buildContainerDialogHtml({
      ...baseLink,
      title: 'Nice <script>alert(1)</script> "title"',
      description: 'Desc & "quotes"',
      containerConfig: cfg([{ id: 1, label: "<b>bold</b>", url: "https://x.example.com" }]),
    } as LinkRow);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&quot;");
    expect(html).toContain("&amp;");
    expect(html).not.toContain("<b>bold</b>");
  });

  it("carries the theme skin attribute", () => {
    const html = buildContainerDialogHtml(baseLink, { linkStyle: "neon" });
    expect(html).toContain('data-lb-skin="neon"');
  });
});
