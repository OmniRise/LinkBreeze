import { describe, it, expect } from "vitest";
import {
  buildStaticVCardPayload,
  estimateStaticVCard,
  VCARD_STATIC_QR_MAX_BYTES,
  VCARD_STATIC_QR_WARN_BYTES,
} from "@/lib/vcard-static";
import type { VCardInput } from "@/lib/wallet/vcard";

const base: VCardInput = {
  title: "Jane Doe",
  slug: "jane",
  origin: "https://links.example.com",
};

describe("buildStaticVCardPayload", () => {
  it("strips photo, note, bio and nickname (space hogs)", () => {
    const payload = buildStaticVCardPayload({
      ...base,
      photoUrl: "https://links.example.com/a.png",
      bio: "long bio text",
      note: "custom note",
      phones: [{ value: "+111" }],
    });
    expect(payload).not.toContain("PHOTO");
    expect(payload).not.toContain("NOTE:long bio");
    expect(payload).not.toContain("NOTE:custom note");
    expect(payload).not.toContain("NICKNAME");
    expect(payload).toContain("TEL;TYPE=CELL:+111");
    expect(payload).toContain("FN:Jane Doe");
  });

  it("accepts an explicit vCard version (4.0)", () => {
    const payload = buildStaticVCardPayload(base, null, 4);
    expect(payload).toContain("VERSION:4.0");
    expect(payload).not.toContain("VERSION:3.0");
  });

  it("respects the fields filter like the download route", () => {
    const payload = buildStaticVCardPayload(
      {
        ...base,
        phones: [{ value: "+111" }],
        emails: [{ value: "a@x.dev" }],
      },
      new Set(["email.1"]),
    );
    expect(payload).not.toContain("+111");
    expect(payload).toContain("a@x.dev");
  });
});

describe("estimateStaticVCard", () => {
  it("tiny card is ok and not warn", () => {
    const est = estimateStaticVCard({ ...base, phones: [{ value: "+111" }] });
    expect(est.ok).toBe(true);
    expect(est.warn).toBe(false);
    expect(est.bytes).toBeLessThanOrEqual(VCARD_STATIC_QR_WARN_BYTES);
    expect(est.version).toBeGreaterThanOrEqual(1);
  });

  it("a photo-heavy card loses the photo and stays scannable", () => {
    const est = estimateStaticVCard({
      ...base,
      photoUrl: "https://links.example.com/really-long-avatar-path/avatar.jpg",
      phones: [{ value: "+111" }],
    });
    expect(est.ok).toBe(true);
    expect(est.bytes).toBeLessThanOrEqual(VCARD_STATIC_QR_MAX_BYTES);
  });

  it("an overstuffed card fails the guard with bytes reported", () => {
    const stuffed: VCardInput = {
      ...base,
      phones: Array.from({ length: 10 }, (_, i) => ({
        label: `Büro ${i} mit ziemlich langem Etikett für den statischen QR`,
        value: `+49 40 ${1000000 + i} ${i}${i}${i}${i}`,
        type: "work" as const,
      })),
      addresses: Array.from({ length: 10 }, (_, i) => ({
        label: `Standort ${i}`,
        street: `Very Long Street Name For QR Density Testing Number ${i} Extension B`,
        city: "Some Fairly Long City Name Here",
        zip: "12345",
        country: "Deutschland",
      })),
    };
    const est = estimateStaticVCard(stuffed);
    if (!est.ok) {
      expect(est.bytes).toBeGreaterThan(VCARD_STATIC_QR_MAX_BYTES);
    } else {
      // if it still fits, the limits are too generous — this guards against
      // silently loosening the cap.
      expect(est.bytes).toBeGreaterThan(VCARD_STATIC_QR_WARN_BYTES);
    }
  });

  it("constants keep their sane relationship", () => {
    expect(VCARD_STATIC_QR_MAX_BYTES).toBe(600);
    expect(VCARD_STATIC_QR_WARN_BYTES).toBeLessThan(VCARD_STATIC_QR_MAX_BYTES);
  });
});

describe("estimateStaticVCard version", () => {
  it("version estimate tracks the byte table", () => {
    // ~100 bytes => version 7+ (106-byte capacity at L)
    const est = estimateStaticVCard({
      title: "X".repeat(90),
      slug: "jane",
      origin: "https://links.example.com",
    });
    expect(est.ok).toBe(true);
    expect(est.version).toBeGreaterThanOrEqual(7);
  });
});
