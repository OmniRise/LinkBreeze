import { describe, expect, it } from "vitest";
import {
  encodeFlowConfig,
  normalizeFlowConfig,
  parseFlowConfig,
  resolveFlowAdvance,
  resolveFlowOptionUrl,
} from "@/lib/flow-config";

const twoStepFlow = {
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
};

describe("normalizeFlowConfig", () => {
  it("keeps a valid two-screen flow intact", () => {
    const config = normalizeFlowConfig(twoStepFlow);
    expect(config).not.toBeNull();
    expect(config!.steps).toHaveLength(2);
    expect(config!.steps[0].options).toHaveLength(2);
    expect(config!.steps[0].options[0]).toEqual({ label: "A fan", url: null, next: 1 });
    expect(config!.steps[0].options[1]).toEqual({
      label: "Hire me",
      url: "https://example.com/hire",
      next: null,
    });
  });

  it("accepts the raw dialog draft shape and normalizes it", () => {
    const draft = {
      steps: [
        {
          title: " Pick one ",
          options: [
            { label: "Shop", url: "https://example.com/shop" },
            { label: "Learn more", next: 1 },
          ],
        },
        { title: "", options: [{ label: "About", url: "https://example.com/about" }] },
      ],
    };
    const config = normalizeFlowConfig(draft);
    expect(config).toEqual({
      v: 1,
      steps: [
        {
          title: "Pick one",
          options: [
            { label: "Shop", url: "https://example.com/shop", next: null },
            { label: "Learn more", url: null, next: 1 },
          ],
        },
        {
          title: "",
          options: [{ label: "About", url: "https://example.com/about", next: null }],
        },
      ],
    });
  });

  it("drops options without a label and options with no valid target", () => {
    const config = normalizeFlowConfig({
      steps: [
        {
          title: "Screen",
          options: [
            { label: "   ", url: "https://example.com" },
            { label: "No target" },
            { label: "Bad scheme", url: "javascript:alert(1)" },
            { label: "Dangling", next: 5 },
            { label: "Kept", url: "https://example.com/kept" },
          ],
        },
      ],
    });
    expect(config).toEqual({
      v: 1,
      steps: [
        { title: "Screen", options: [{ label: "Kept", url: "https://example.com/kept", next: null }] },
      ],
    });
  });

  it("drops a screen left with no options and remaps targets (fixpoint)", () => {
    // Submitted screen 1 has no options; screen 2's option pointed at it.
    // After the drop, the surviving screens renumber and old index 2
    // becomes output index 1.
    const config = normalizeFlowConfig({
      steps: [
        { title: "One", options: [{ label: "To three", next: 2 }] },
        { title: "Two", options: [{ label: "Empty target", next: 9 }] },
        { title: "Three", options: [{ label: "Done", url: "https://example.com" }] },
      ],
    });
    expect(config).toEqual({
      v: 1,
      steps: [
        { title: "One", options: [{ label: "To three", url: null, next: 1 }] },
        { title: "Three", options: [{ label: "Done", url: "https://example.com", next: null }] },
      ],
    });
  });

  it("rejects self-referential screen targets", () => {
    const config = normalizeFlowConfig({
      steps: [
        { title: "One", options: [{ label: "Loop", next: 0 }] },
        { title: "Two", options: [{ label: "Out", url: "https://example.com" }] },
      ],
    });
    expect(config!.steps).toHaveLength(1);
    expect(config!.steps[0].title).toBe("Two");
  });

  it("returns null for garbage input", () => {
    expect(normalizeFlowConfig(null)).toBeNull();
    expect(normalizeFlowConfig(undefined)).toBeNull();
    expect(normalizeFlowConfig("")).toBeNull();
    expect(normalizeFlowConfig("not json")).toBeNull();
    expect(normalizeFlowConfig([])).toBeNull();
    expect(normalizeFlowConfig({ steps: [] })).toBeNull();
    expect(normalizeFlowConfig({ steps: [{ title: "Empty screen", options: [] }] })).toBeNull();
  });

  it("clamps oversized strings and counts", () => {
    const steps = Array.from({ length: 12 }, (_, i) => ({
      title: `Screen ${i}`,
      options: [{ label: `Option ${i}`, url: "https://example.com" }],
    }));
    steps[0].title = "x".repeat(500);
    steps[0].options[0].label = "y".repeat(500);
    const config = normalizeFlowConfig({ steps });
    expect(config!.steps).toHaveLength(8);
    expect(config!.steps[0].title).toHaveLength(120);
    expect(config!.steps[0].options[0].label).toHaveLength(80);
  });

  it("caps options per screen at 10", () => {
    const options = Array.from({ length: 14 }, (_, i) => ({
      label: `Option ${i}`,
      url: "https://example.com",
    }));
    const config = normalizeFlowConfig({ steps: [{ title: "Big", options }] });
    expect(config!.steps[0].options).toHaveLength(10);
  });

  it("never lets a null screen target coerce to screen 0", () => {
    const config = normalizeFlowConfig({
      steps: [
        { title: "One", options: [{ label: "Null target", next: null }] },
        { title: "Two", options: [{ label: "Out", url: "https://example.com" }] },
      ],
    });
    // The null-target option is dead: screen 0 has no options and dies.
    expect(config!.steps).toHaveLength(1);
    expect(config!.steps[0].title).toBe("Two");
  });
});

describe("encodeFlowConfig / parseFlowConfig", () => {
  it("round-trips through the canonical JSON string", () => {
    const encoded = encodeFlowConfig(twoStepFlow);
    expect(encoded).not.toBeNull();
    expect(JSON.parse(encoded!)).toEqual(twoStepFlow);
    expect(parseFlowConfig(encoded)).toEqual(twoStepFlow);
  });

  it("encodes nothing when nothing valid remains", () => {
    expect(encodeFlowConfig({ steps: [] })).toBeNull();
    expect(encodeFlowConfig("garbage")).toBeNull();
  });

  it("parse degrades on malformed stored strings", () => {
    expect(parseFlowConfig(null)).toBeNull();
    expect(parseFlowConfig("")).toBeNull();
    expect(parseFlowConfig("{broken")).toBeNull();
  });
});

describe("resolveFlowAdvance", () => {
  const config = parseFlowConfig(encodeFlowConfig(twoStepFlow))!;

  it("resolves an advancing option", () => {
    expect(resolveFlowAdvance(config, 0, 0)).toBe(1);
  });

  it("returns null for terminal options and bad indices", () => {
    expect(resolveFlowAdvance(config, 0, 1)).toBeNull(); // url option
    expect(resolveFlowAdvance(config, 5, 0)).toBeNull(); // no such screen
    expect(resolveFlowAdvance(config, 0, 9)).toBeNull(); // no such option
    expect(resolveFlowAdvance(config, -1, 0)).toBeNull();
  });
});

describe("resolveFlowOptionUrl", () => {
  const config = parseFlowConfig(encodeFlowConfig(twoStepFlow))!;

  it("resolves a terminal option URL", () => {
    expect(resolveFlowOptionUrl(config, 0, 1)).toBe("https://example.com/hire");
    expect(resolveFlowOptionUrl(config, 1, 0)).toBe("https://example.com/sub");
  });

  it("returns null for advancing options and bad indices", () => {
    expect(resolveFlowOptionUrl(config, 0, 0)).toBeNull();
    expect(resolveFlowOptionUrl(config, 3, 0)).toBeNull();
    expect(resolveFlowOptionUrl(config, 0, 7)).toBeNull();
  });
});
