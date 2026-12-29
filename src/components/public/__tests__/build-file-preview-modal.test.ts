import { describe, it, expect } from "vitest";
import {
  buildFilePreviewDialogHtml,
  filePreviewOpenHandler,
  isFilePreviewLink,
} from "@/components/public/build-file-preview-modal";
import type { LinkRow } from "@/server/queries";

const baseLink = {
  id: 12,
  title: "Speisekarte",
  description: null,
  type: "file",
  url: "/api/uploads/abc123.pdf",
  filePreview: true,
} as unknown as LinkRow;

describe("isFilePreviewLink", () => {
  it("requires type=file + preview on + a site-relative path", () => {
    expect(isFilePreviewLink(baseLink)).toBe(true);
    expect(isFilePreviewLink({ ...baseLink, filePreview: false } as LinkRow)).toBe(false);
    expect(isFilePreviewLink({ ...baseLink, type: "url" } as LinkRow)).toBe(false);
  });

  it("never previews external or protocol-relative targets", () => {
    expect(isFilePreviewLink({ ...baseLink, url: "https://example.com/x.pdf" } as LinkRow)).toBe(false);
    expect(isFilePreviewLink({ ...baseLink, url: "http://example.com/x.pdf" } as LinkRow)).toBe(false);
    expect(isFilePreviewLink({ ...baseLink, url: "//evil.example/x.pdf" } as LinkRow)).toBe(false);
  });
});

describe("file preview dialog rendering", () => {
  it("builds a dialog with a stable id and the open handler targets it", () => {
    const html = buildFilePreviewDialogHtml(baseLink);
    expect(html).toContain('<dialog id="lb-file-12"');
    expect(html).toContain("lb-file-dialog");
    const handler = filePreviewOpenHandler(baseLink);
    expect(handler).toContain("lb-file-12");
    expect(handler).toContain("showModal()");
    expect(handler).toContain("type:'open'");
  });

  it("embeds the PDF as a same-origin object with a fallback", () => {
    const html = buildFilePreviewDialogHtml(baseLink);
    expect(html).toContain('type="application/pdf"');
    expect(html).toContain('data="/api/uploads/abc123.pdf"');
    expect(html).toContain("lb-file-fallback");
    expect(html).toContain("Inline preview is not available");
  });

  it("always offers the persistent open/download action", () => {
    const html = buildFilePreviewDialogHtml(baseLink);
    expect(html).toContain('href="/api/uploads/abc123.pdf"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("Open PDF");
  });

  it("escapes hostile titles and urls (output encoding)", () => {
    const html = buildFilePreviewDialogHtml({
      ...baseLink,
      title: '"><script>alert(1)</script>',
    } as LinkRow);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
  });
});
