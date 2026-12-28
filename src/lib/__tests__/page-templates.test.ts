import { describe, it, expect } from "vitest";
import {
  PAGE_TEMPLATES,
  PAGE_TEMPLATE_IDS,
  getPageTemplate,
  templateLinkCount,
} from "@/lib/page-templates";

/**
 * Registry integrity for the template gallery (ROADMAP #15).
 *
 * Every template must be safe to seed through createSection/createLink and
 * safe to render as-is: ids unique, sections non-empty, links carry title +
 * https://example.com placeholder URLs (RFC 2606 — a fresh template is
 * publishable with zero user data), section icons are dashed lucide names
 * (#91 contract), and at most one highlighted CTA per template.
 */

const LUCIDE_DASHED = /^[a-z0-9]+(-[a-z0-9]+)*$/;

describe("page template registry", () => {
  it("exposes exactly the five roadmap-named presets", () => {
    expect(PAGE_TEMPLATES.map((t) => t.id)).toEqual([...PAGE_TEMPLATE_IDS]);
    expect(PAGE_TEMPLATE_IDS).toEqual([
      "creator",
      "business",
      "event",
      "portfolio",
      "link-hub",
    ]);
  });

  it("has unique ids", () => {
    const ids = PAGE_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(PAGE_TEMPLATES.map((t) => [t.id, t] as const))(
    "%s: sections well-formed, links publishable as-is",
    (_id, template) => {
      expect(template.sections.length).toBeGreaterThanOrEqual(2);
      const linkTitles: string[] = [];
      for (const section of template.sections) {
        expect(section.title.trim().length).toBeGreaterThan(0);
        if (section.icon !== undefined) {
          expect(section.icon).toMatch(LUCIDE_DASHED);
        }
        expect(section.links.length).toBeGreaterThanOrEqual(2);
        for (const link of section.links) {
          expect(link.title.trim().length).toBeGreaterThan(0);
          expect(link.url).toMatch(/^https:\/\/example\.com(\/|$)/);
          linkTitles.push(link.title);
        }
      }
      // Duplicate card titles inside one template would look broken on the
      // seeded page and confuse click analytics attribution.
      expect(new Set(linkTitles).size).toBe(linkTitles.length);
    },
  );

  it.each(PAGE_TEMPLATES.map((t) => [t.id, t] as const))(
    "%s: at most one highlighted CTA",
    (_id, template) => {
      const highlighted = template.sections
        .flatMap((s) => s.links)
        .filter((l) => l.isHighlighted).length;
      expect(highlighted).toBeLessThanOrEqual(1);
    },
  );

  it("getPageTemplate resolves known ids and fails closed on unknown", () => {
    for (const id of PAGE_TEMPLATE_IDS) {
      expect(getPageTemplate(id)?.id).toBe(id);
    }
    expect(getPageTemplate("nope")).toBeNull();
    expect(getPageTemplate("")).toBeNull();
  });

  it("templateLinkCount counts every seeded link", () => {
    const template = getPageTemplate("creator")!;
    const manual = template.sections.reduce((n, s) => n + s.links.length, 0);
    expect(templateLinkCount(template)).toBe(manual);
    expect(templateLinkCount(template)).toBeGreaterThan(0);
  });
});
