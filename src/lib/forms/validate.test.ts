import { describe, expect, it } from "vitest";

import {
  normalizeFileConfig,
  validateFile,
  validateSubmission,
  type FormFieldDef,
} from "./validate";

const field = (over: Partial<FormFieldDef> & { id: number; type: FormFieldDef["type"] }): FormFieldDef => ({
  label: over.label ?? `Field ${over.id}`,
  required: false,
  ...over,
});

describe("validateSubmission - required / empty handling", () => {
  it("flags a missing required field and stores null for a missing optional one", () => {
    const fields = [
      field({ id: 1, type: "text", required: true }),
      field({ id: 2, type: "text" }),
    ];
    const r = validateSubmission(fields, {});
    expect(r.errors["1"]).toBe("Field 1 is required.");
    expect(r.values["1"]).toBeUndefined();
    expect(r.values["2"]).toBeNull();
    expect(Object.keys(r.errors)).toHaveLength(1);
  });

  it("accepts an empty non-required field of any type", () => {
    const fields = [
      field({ id: 1, type: "email" }),
      field({ id: 2, type: "file", fileConfig: { accept: ["pdf"], maxSizeMb: 2 } }),
    ];
    const r = validateSubmission(fields, {});
    expect(r.errors).toEqual({});
    expect(r.values["1"]).toBeNull();
    expect(r.values["2"]).toEqual([]);
  });

  it("trims whitespace-only input to empty", () => {
    const r = validateSubmission([field({ id: 1, type: "text", required: true })], { "1": "   " });
    expect(r.errors["1"]).toBe("Field 1 is required.");
  });
});

describe("validateSubmission - typed fields", () => {
  it("rejects a malformed email and accepts a valid one", () => {
    const f = [field({ id: 1, type: "email", required: true })];
    expect(validateSubmission(f, { "1": "not-an-email" }).errors["1"]).toBeDefined();
    const ok = validateSubmission(f, { "1": "someone@example.co" });
    expect(ok.errors).toEqual({});
    expect(ok.values["1"]).toBe("someone@example.co");
  });

  it("validates phone leniently (international formats)", () => {
    const f = [field({ id: 1, type: "phone", required: true })];
    expect(validateSubmission(f, { "1": "+212 6 61-00-00-00" }).errors).toEqual({});
    expect(validateSubmission(f, { "1": "abc" }).errors["1"]).toBeDefined();
  });

  it("requires http(s) URLs", () => {
    const f = [field({ id: 1, type: "url", required: true })];
    expect(validateSubmission(f, { "1": "https://ok.example" }).errors).toEqual({});
    expect(validateSubmission(f, { "1": "javascript:alert(1)" }).errors["1"]).toBeDefined();
  });

  it("rejects non-numeric number values", () => {
    const f = [field({ id: 1, type: "number", required: true })];
    expect(validateSubmission(f, { "1": "42" }).errors).toEqual({});
    expect(validateSubmission(f, { "1": "4x2" }).errors["1"]).toBeDefined();
  });

  it("validates ISO dates only", () => {
    const f = [field({ id: 1, type: "date", required: true })];
    expect(validateSubmission(f, { "1": "2026-12-25" }).errors).toEqual({});
    expect(validateSubmission(f, { "1": "25/12/2026" }).errors["1"]).toBeDefined();
  });

  it("enforces maxLength on text", () => {
    const f = [field({ id: 1, type: "text", maxLength: 5 })];
    expect(validateSubmission(f, { "1": "12345" }).errors).toEqual({});
    expect(validateSubmission(f, { "1": "123456" }).errors["1"]).toBe(
      "Field 1 must be at most 5 characters.",
    );
  });
});

describe("validateSubmission - choice fields", () => {
  const choices = [field({ id: 1, type: "dropdown", required: true, options: ["A", "B"] })];

  it("accepts only values from the options list", () => {
    expect(validateSubmission(choices, { "1": "A" }).values["1"]).toBe("A");
    const bad = validateSubmission(choices, { "1": "<script>" });
    expect(bad.errors["1"]).toBe("Invalid selection for Field 1.");
  });

  it("checkboxes accept arrays from the options list", () => {
    const f = [field({ id: 1, type: "checkboxes", options: ["a", "b", "c"] })];
    const ok = validateSubmission(f, { "1": ["a", "c"] });
    expect(ok.values["1"]).toEqual(["a", "c"]);
    const bad = validateSubmission(f, { "1": ["a", "evil"] });
    expect(bad.errors["1"]).toBeDefined();
  });

  it("required checkboxes reject an empty array", () => {
    const f = [field({ id: 1, type: "checkboxes", required: true, options: ["a"] })];
    expect(validateSubmission(f, { "1": [] }).errors["1"]).toBe("Field 1 is required.");
  });

  it("radio behaves like dropdown", () => {
    const f = [field({ id: 1, type: "radio", required: true, options: ["yes", "no"] })];
    expect(validateSubmission(f, { "1": "yes" }).errors).toEqual({});
    expect(validateSubmission(f, { "1": "maybe" }).errors["1"]).toBeDefined();
  });
});

describe("validateSubmission - file + consent", () => {
  it("accepts the injected upload path for a required file field", () => {
    const f = [field({ id: 1, type: "file", required: true, fileConfig: { accept: ["pdf"], maxSizeMb: 2 } })];
    const r = validateSubmission(f, { "1": ["form-submissions/7/1/resume.pdf"] });
    expect(r.errors).toEqual({});
    expect(r.values["1"]).toEqual(["form-submissions/7/1/resume.pdf"]);
  });

  it("flags a missing required file", () => {
    const f = [field({ id: 1, type: "file", required: true, fileConfig: { accept: ["pdf"], maxSizeMb: 2 } })];
    expect(validateSubmission(f, {}).errors["1"]).toBe("Field 1 is required.");
  });

  it("stores consent as the raw marker", () => {
    const f = [field({ id: 1, type: "consent", required: true, label: "I agree" })];
    const r = validateSubmission(f, { "1": "on" });
    expect(r.errors).toEqual({});
    expect(r.values["1"]).toBe("on");
  });
});

describe("validateSubmission - hardening", () => {
  it("ignores input for fields that do not exist on the form", () => {
    const r = validateSubmission([field({ id: 1, type: "text" })], {
      "1": "ok",
      "999": "<script>alert(1)</script>",
    });
    expect(r.errors).toEqual({});
    expect(r.values["999"]).toBeUndefined();
  });

  it("never lets a raw object/array leak into a scalar field", () => {
    const r = validateSubmission([field({ id: 1, type: "text" })], { "1": { evil: true } });
    expect(r.values["1"]).toBeNull();
  });
});

describe("validateFile", () => {
  const cfg = { accept: ["pdf", "docx"], maxSizeMb: 2 };

  it("accepts listed extensions case-insensitively", () => {
    expect(validateFile(cfg, "Resume.PDF", 1024)).toBeNull();
    expect(validateFile(cfg, "cv.docx", 1024)).toBeNull();
  });

  it("rejects unlisted extensions and extension-less names", () => {
    expect(validateFile(cfg, "evil.exe", 1)).toBe("Allowed file types: .pdf, .docx.");
    expect(validateFile(cfg, "noext", 1)).toBe("Allowed file types: .pdf, .docx.");
  });

  it("enforces the size cap", () => {
    expect(validateFile(cfg, "big.pdf", 3 * 1024 * 1024)).toBe("File exceeds the 2 MB limit.");
  });
});

describe("normalizeFileConfig", () => {
  it("normalizes dots, case and junk out of the accept list", () => {
    expect(normalizeFileConfig({ accept: [".PDF", " docx ", "!!", "png"], maxSizeMb: 5.25 })).toEqual({
      accept: ["pdf", "docx", "png"],
      maxSizeMb: 5.3,
    });
  });

  it("returns null for empty accept, non-positive or oversized caps", () => {
    expect(normalizeFileConfig({ accept: [], maxSizeMb: 2 })).toBeNull();
    expect(normalizeFileConfig({ accept: ["pdf"], maxSizeMb: 0 })).toBeNull();
    expect(normalizeFileConfig({ accept: ["pdf"], maxSizeMb: 99 })).toBeNull();
    expect(normalizeFileConfig(null)).toBeNull();
  });
});
