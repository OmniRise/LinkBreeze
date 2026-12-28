/**
 * Integration test: backup → mutate → restore round-trip.
 *
 * Verifies that exportBackupPayload() + restoreBackup() preserve exact data
 * integrity across a full cycle, using the same sql.js (WASM SQLite) in-memory
 * database setup as the other integration tests.
 *
 * Follows the pattern in src/server/queries/__tests__/links.integration.test.ts:
 * imports "./integration-setup" (relative to queries/__tests__) which mocks
 * @/db with a real sql.js + drizzle connection, runs migrations, and mocks
 * @/lib/auth with a valid session.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { eq } from "drizzle-orm";

// Pull in the integration DB setup BEFORE importing any module that touches
// @/db. This mocks @/db with a sql.js connection and @/lib/auth with a valid
// session, exactly like the queries-layer integration tests.
import "../../queries/__tests__/integration-setup";
import { db } from "../../queries/__tests__/integration-setup";
import * as schema from "@/db/schema";
import { linkInsertToContent, projectBlockToLinkRow } from "@/server/blocks";

// data.ts imports next/cache (revalidatePath) and @/lib/demo (demoBlock).
// Neither is covered by integration-setup, so mock them here before importing
// the action. demoBlock → null so we're not in read-only demo mode.
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/demo", () => ({
  demoBlock: vi.fn(() => null),
}));

// Import the server actions AFTER the mocks above are registered.
import {
  exportBackupPayload,
  restoreBackup,
} from "@/server/actions/data";

/**
 * Build a FormData carrying a backup payload as the "file" entry, mirroring
 * how the UI submits the restore form.
 */
function backupFormData(payload: unknown): FormData {
  const fd = new FormData();
  fd.set(
    "file",
    new File([JSON.stringify(payload)], "backup.json", {
      type: "application/json",
    }),
  );
  return fd;
}

describe("[integration] backup → restore round-trip", () => {
  // Snapshot captured from exportBackupPayload() against the seed data.
  // Typed loosely (the backup wire format) so field-level assertions stay
  // readable below.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let snapshot: any;

  beforeAll(() => {
    // ── Seed known data into the four backed-up tables ────────────────
    // 1 profile row
    db.insert(schema.profile)
      .values({
        id: 1,
        displayName: "Ada Lovelace",
        bio: "First programmer",
        avatarUrl: "https://example.com/ada.png",
        badgeText: "Founder",
        socialLinks: '[{"platform":"x","url":"https://x.com/ada"}]',
      })
      .run();

    // 3 link rows
    const linkSeed = [
      {
        title: "GitHub",
        url: "https://github.com/ada",
        type: "url",
        orderIndex: 0,
        description: "My code",
        isActive: true,
        isHighlighted: true,
      },
      {
        title: "Blog",
        url: "https://ada.example.com",
        type: "url",
        orderIndex: 1,
        description: null,
        isActive: true,
        isHighlighted: false,
      },
      {
        title: "Contact",
        url: "mailto:ada@example.com",
        type: "email",
        orderIndex: 2,
        description: "Email me",
        isActive: false,
        isHighlighted: false,
      },
    ];
    for (const l of linkSeed) {
      // 0061: links live in `blocks` — same values, content_json payload.
      db.insert(schema.blocks)
        .values({
          pageId: 1,
          type: "link",
          contentJson: linkInsertToContent(l),
          orderIndex: l.orderIndex,
          zone: "flow",
          isActive: l.isActive,
        })
        .run();
    }

    // 2 settings rows
    db.insert(schema.settings)
      .values([
        { key: "siteTitle", value: "Ada's Links" },
        { key: "analyticsRetentionDays", value: "30" },
      ])
      .run();

    // 2 theme rows
    db.insert(schema.themes)
      .values([
        {
          name: "Midnight",
          isActive: true,
          isPreset: false,
          mode: "dark",
          primaryColor: "#0f3460",
        },
        {
          name: "Daylight",
          isActive: false,
          isPreset: true,
          mode: "light",
          primaryColor: "#ffffff",
        },
      ])
      .run();

    // 1 uploaded font row (#82) + a theme using it
    db.insert(schema.customFonts)
      .values({
        id: 5,
        name: "Brand Sans",
        family: "LB Custom 5",
        filename: "brand-sans.woff2",
        url: "/api/uploads/aaaabbbb.woff2",
        sizeBytes: 20480,
        format: "woff2",
      })
      .run();
    db.insert(schema.themes)
      .values({
        name: "Branded",
        isActive: false,
        isPreset: false,
        mode: "dark",
        fontFamily: "custom:5",
      })
      .run();
    // Dangling reference: custom font id 99 is NOT in the backup's font set
    // (seeded directly here, missing from custom_fonts) — restore must reset
    // this theme to inter rather than keep the dead reference.
    db.insert(schema.themes)
      .values({
        name: "Dangling",
        isActive: false,
        isPreset: false,
        mode: "dark",
        fontFamily: "custom:99",
      })
      .run();

    // Also seed an analytics row so we can assert restore leaves analytics
    // untouched.
    db.insert(schema.analyticsPageviews)
      .values({
        pageId: 1,
        visitorHash: "hash-aaa",
        date: "2026-01-01",
        referrer: "https://google.com",
        country: "US",
        deviceType: "desktop",
      })
      .run();
  });

  it("captures a snapshot reflecting the seed data", async () => {
    snapshot = await exportBackupPayload();

    expect(snapshot.version).toBe(1);
    expect(snapshot.exportedAt).toBeTruthy();
    expect(snapshot.profile).toHaveLength(1);
    expect(snapshot.links).toHaveLength(3);
    expect(snapshot.settings).toHaveLength(2);
    expect(snapshot.themes).toHaveLength(4);
    // Custom fonts ride along (#82) — rows only.
    expect(snapshot.customFonts).toHaveLength(1);
    expect(snapshot.customFonts?.[0]?.name).toBe("Brand Sans");
  });

  it("restores the exact seed data after the DB is mutated", async () => {
    // Re-capture in case the previous test ran out of order or snapshot is
    // undefined (defensive — beforeAll ordering makes this a no-op normally).
    if (!snapshot) snapshot = await exportBackupPayload();

    // ── Mutate the DB after the snapshot ──────────────────────────────
    // add two extra links (link-family blocks — 0061)
    db.insert(schema.blocks)
      .values([
        {
          pageId: 1,
          type: "link",
          contentJson: linkInsertToContent({
            title: "New Link 1",
            url: "https://new1.example.com",
            type: "url",
          }),
          orderIndex: 10,
          zone: "flow",
        },
        {
          pageId: 1,
          type: "link",
          contentJson: linkInsertToContent({
            title: "New Link 2",
            url: "https://new2.example.com",
            type: "url",
          }),
          orderIndex: 11,
          zone: "flow",
        },
      ])
      .run();
    // change the profile
    db.update(schema.profile)
      .set({ displayName: "Changed Name", bio: "Changed bio" })
      .where(eqProfileId(1))
      .run();
    // delete one theme
    db.delete(schema.themes).run(); // wipe all themes to prove restore brings them back

    // Sanity: the DB is now in a mutated state.
    const mutatedLinks = db
      .select()
      .from(schema.blocks)
      .all()
      .filter((b) => b.type === "link");
    expect(mutatedLinks.length).toBe(5);
    const mutatedThemes = db.select().from(schema.themes).all();
    expect(mutatedThemes.length).toBe(0);

    // ── Restore from the snapshot ─────────────────────────────────────
    const result = await restoreBackup(backupFormData(snapshot));
    expect(result).toEqual({ success: true });

    // ── Verify exact restoration of each table ────────────────────────
    // profile: 1 row, original values
    const profileRows = db.select().from(schema.profile).all();
    expect(profileRows).toHaveLength(1);
    expect(profileRows[0]!.displayName).toBe("Ada Lovelace");
    expect(profileRows[0]!.bio).toBe("First programmer");
    expect(profileRows[0]!.avatarUrl).toBe("https://example.com/ada.png");
    expect(profileRows[0]!.badgeText).toBe("Founder");
    expect(profileRows[0]!.socialLinks).toBe(
      '[{"platform":"x","url":"https://x.com/ada"}]',
    );

    // links: 3 rows, original field values (projected from blocks — 0061)
    const linkRows = db
      .select()
      .from(schema.blocks)
      .all()
      .filter((b) => b.type === "link")
      .map(projectBlockToLinkRow);
    expect(linkRows).toHaveLength(3);
    const byOrder = [...linkRows].sort((a, b) => a.orderIndex - b.orderIndex);

    expect(byOrder[0]!.title).toBe("GitHub");
    expect(byOrder[0]!.url).toBe("https://github.com/ada");
    expect(byOrder[0]!.type).toBe("url");
    expect(byOrder[0]!.description).toBe("My code");
    expect(byOrder[0]!.isHighlighted).toBe(true);
    expect(byOrder[0]!.isActive).toBe(true);

    expect(byOrder[1]!.title).toBe("Blog");
    expect(byOrder[1]!.url).toBe("https://ada.example.com");
    expect(byOrder[1]!.description).toBeNull();

    expect(byOrder[2]!.title).toBe("Contact");
    expect(byOrder[2]!.url).toBe("mailto:ada@example.com");
    expect(byOrder[2]!.type).toBe("email");
    expect(byOrder[2]!.isActive).toBe(false);

    // settings: 2 rows, original key/value pairs
    const settingRows = db.select().from(schema.settings).all();
    expect(settingRows).toHaveLength(2);
    const settingMap = Object.fromEntries(
      settingRows.map((s) => [s.key, s.value]),
    );
    expect(settingMap["siteTitle"]).toBe("Ada's Links");
    expect(settingMap["analyticsRetentionDays"]).toBe("30");

    // themes: original names + cosmetic values (2 seeded + Branded + Dangling)
    const themeRows = db.select().from(schema.themes).all();
    expect(themeRows).toHaveLength(4);
    const themeByName = Object.fromEntries(
      themeRows.map((t) => [t.name, t]),
    );
    expect(themeByName["Midnight"]).toBeDefined();
    expect(themeByName["Midnight"].isActive).toBe(true);
    expect(themeByName["Midnight"].isPreset).toBe(false);
    expect(themeByName["Midnight"].primaryColor).toBe("#0f3460");
    expect(themeByName["Daylight"]).toBeDefined();
    expect(themeByName["Daylight"].mode).toBe("light");

    // Custom fonts restored with rows intact (#82), including the id the
    // Branded theme references.
    const fontRows = db.select().from(schema.customFonts).all();
    expect(fontRows).toHaveLength(1);
    expect(fontRows[0]!.id).toBe(5);
    expect(fontRows[0]!.family).toBe("LB Custom 5");
    expect(themeByName["Branded"].fontFamily).toBe("custom:5");

    // The dangling custom:99 ref (font not in the backup) is reset to inter.
    expect(themeByName["Dangling"].fontFamily).toBe("inter");

    // ── Analytics must be untouched by restore ────────────────────────
    const pageviewRows = db.select().from(schema.analyticsPageviews).all();
    expect(pageviewRows).toHaveLength(1);
    expect(pageviewRows[0]!.visitorHash).toBe("hash-aaa");
    expect(pageviewRows[0]!.referrer).toBe("https://google.com");
  });

  // ── Edge cases ─────────────────────────────────────────────────────

  it("rejects invalid JSON with an error and does not mutate data", async () => {
    const fd = new FormData();
    fd.set(
      "file",
      new File(["{not valid json"], "bad.json", { type: "application/json" }),
    );
    const result = await restoreBackup(fd);
    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/invalid json/i);

    // Data should be unchanged — still 3 links from the successful restore.
    expect(
      db.select().from(schema.blocks).all().filter((b) => b.type === "link"),
    ).toHaveLength(3);
  });

  it("rejects an unsupported backup version with an error", async () => {
    const payload = {
      ...snapshot,
      version: 99,
    };
    const result = await restoreBackup(backupFormData(payload));
    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(
      /unsupported backup version/i,
    );
    // unchanged
    expect(
      db.select().from(schema.blocks).all().filter((b) => b.type === "link"),
    ).toHaveLength(3);
  });

  it("rejects malformed row data with an error and does not mutate data", async () => {
    // A link row missing the required `title` field should fail Zod validation.
    const payload = {
      version: 1,
      exportedAt: "2026-01-01T00:00:00.000Z",
      profile: [],
      settings: [],
      themes: [],
      links: [
        // Intentionally malformed: missing required `title` field.
        { url: "https://example.com" },
      ],
    };
    const result = await restoreBackup(backupFormData(payload));
    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/malformed/i);
    // unchanged
    expect(
      db.select().from(schema.blocks).all().filter((b) => b.type === "link"),
    ).toHaveLength(3);
  });
});

// ── Regression: restore fidelity on a NON-DEFAULT page + canonical
// empty-url kinds (blocks E2E round-trip findings, 2026-12) ────────────────
// Two inherited restore defects this locks down:
// 1. linkRowSchema stripped pageId, so every restored link collapsed onto
//    page 1 (DDL default) — a non-default page lost all its content.
// 2. The URL sanitizer prefilter required a truthy url, deleting exactly
//    the canonical empty-url kinds (vcard/calendar/divider) on restore.
describe("[integration] restore fidelity: non-default page + empty-url kinds", () => {
  it("survives a full export -> restore round-trip with page ownership and empty-url kinds intact", async () => {
    // Second page + one section + one header block + four link-family
    // blocks, two of which carry the canonical EMPTY url.
    db.insert(schema.pages)
      .values({ id: 2, slug: "second-page", title: "Second", isDefault: false })
      .run();
    db.insert(schema.linkSections)
      .values({ id: 9, pageId: 2, title: "Extras", orderIndex: 0 })
      .run();
    db.insert(schema.blocks)
      .values({
        id: 900,
        pageId: 2,
        type: "section_header",
        contentJson: null,
        sectionId: 9,
        orderIndex: -1,
        zone: "flow",
        isActive: true,
      })
      .run();
    const seed = [
      { id: 901, kind: "url", title: "Second page link", url: "https://second.example" },
      { id: 902, kind: "vcard", title: "Save contact", url: "", vcardConfig: '{"v":1}' },
      { id: 903, kind: "calendar", title: "Event", url: "", calendarConfig: '{"v":1}' },
      { id: 904, kind: "divider", title: "", url: "" },
      {
        id: 905,
        kind: "feed",
        title: "Latest posts",
        url: "https://blog.example/feed.xml",
        feedConfig: '{"itemCount":5,"refreshMinutes":30}',
      },
    ];
    for (const l of seed) {
      // Kind -> block type per the element contract: embed/divider/calendar/
      // feed lift to their own block type; vcard is a LINK kind and
      // rides content_json.type inside a 'link' block (production shape).
      const blockType = ["embed", "divider", "calendar", "feed"].includes(l.kind) ? l.kind : "link";
      db.insert(schema.blocks)
        .values({
          id: l.id,
          pageId: 2,
          type: blockType,
          contentJson: linkInsertToContent({
            type: l.kind,
            title: l.title,
            url: l.url,
            ...(l.kind === "vcard" ? { vcardConfig: l.vcardConfig } : {}),
            ...(l.kind === "calendar" ? { calendarConfig: l.calendarConfig } : {}),
            ...(l.kind === "feed" ? { feedConfig: l.feedConfig } : {}),
          }),
          sectionId: l.kind === "url" ? 9 : null,
          orderIndex: 1,
          zone: "flow",
          isActive: true,
        })
        .run();
    }

    const payload = await exportBackupPayload();
    const result = await restoreBackup(backupFormData(payload));
    expect(result.success).toBe(true);

    // All five link-family blocks survive, ON PAGE 2 (not collapsed to 1).
    const page2 = db
      .select()
      .from(schema.blocks)
      .all()
      .filter((b) => b.pageId === 2 && b.type !== "section_header");
    expect(page2).toHaveLength(5);
    // vcard is a LINK kind (content_json.type); calendar/divider/feed lift.
    expect(new Set(page2.map((b) => b.type))).toEqual(
      new Set(["link", "calendar", "divider", "feed"]),
    );
    // The url link keeps its section; content round-trips.
    const urlBlock = page2.find(
      (b) => b.type === "link" && JSON.parse(b.contentJson!).type === "url",
    );
    expect(urlBlock?.sectionId).toBe(9);
    expect(JSON.parse(urlBlock!.contentJson!)).toMatchObject({
      title: "Second page link",
      url: "https://second.example",
    });
    // The empty-url kinds keep their per-type configs.
    const vcardBlock = page2.find(
      (b) => b.type === "link" && JSON.parse(b.contentJson!).type === "vcard",
    );
    expect(JSON.parse(vcardBlock!.contentJson!)).toMatchObject({
      vcardConfig: '{"v":1}',
    });
    expect(JSON.parse(page2.find((b) => b.type === "calendar")!.contentJson!)).toMatchObject({
      calendarConfig: '{"v":1}',
    });
    // Feed (#16): the lifted block keeps its config and its feed URL.
    expect(JSON.parse(page2.find((b) => b.type === "feed")!.contentJson!)).toMatchObject({
      url: "https://blog.example/feed.xml",
      feedConfig: '{"itemCount":5,"refreshMinutes":30}',
    });
    // The section + its header block survive together.
    expect(db.select().from(schema.linkSections).all().some((s) => s.id === 9)).toBe(true);
    const headers = db
      .select()
      .from(schema.blocks)
      .all()
      .filter((b) => b.type === "section_header" && b.sectionId === 9);
    expect(headers).toHaveLength(1);
    expect(headers[0]!.pageId).toBe(2);
  });
});

// ── Helpers ────────────────────────────────────────────────────────────

/** Tiny helper so the profile update above reads cleanly. */
function eqProfileId(id: number) {
  return eq(schema.profile.id, id);
}
