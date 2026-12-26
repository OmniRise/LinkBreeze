import { sanitizeThemeFields } from "@/lib/theme-schema";
import { encodeCtaConfig } from "@/lib/cta-config";
import { z } from "zod";
import { inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  profile,
  blocks,
  linkSections,
  settings,
  themes,
  customFonts,
} from "@/db/schema";
import {
  LINK_CONTENT_KEYS,
  LINK_FAMILY_BLOCK_TYPES,
  linkRowToBlockValues,
  projectBlockToLinkRow,
  type BlockRow,
} from "@/server/blocks";
import { revalidatePath } from "next/cache";
import {
  type ActionResult,
  validationError,
  ErrorCode,
} from "@/lib/errors";
import { normalizeSlug, slugError } from "@/lib/link-slug";
import { isAllowedLinkUrl } from "@/lib/link-url";
import { normalizeGoal } from "@/lib/link-goals";
import { parseAbConfig, serializeAbConfig } from "@/lib/ab-test";
import { rebuildCtaSlugMap } from "@/server/cta-slug-map";
import { parseCustomFontId } from "@/lib/custom-fonts";
import { normalizeScheduleValue } from "@/lib/schedule";
import {
  type ProfileRow,
  type LinkRow,
  type ThemeRow,
} from "@/server/queries";

/**
 * Backup serialization + restore core (#83).
 *
 * The SINGLE restore path: manual upload restore (`restoreBackup` in
 * actions/data.ts) and scheduled-backup restore (actions/backups.ts) both
 * end in `applyBackupPayload`. Server-only module — imports `@/db`, never
 * reachable from a client component.
 */

export const SUPPORTED_BACKUP_VERSION = 1;

// Zod schemas validating the shape of each table's rows. Unknown fields are
// stripped so a backup from a newer version with extra columns can't corrupt
// the DB insert.
const profileRowSchema = z.object({
  id: z.number().optional(),
  avatarUrl: z.string().nullable().optional(),
  displayName: z.string().optional(),
  bio: z.string().optional(),
  badgeText: z.string().nullable().optional(),
  socialLinks: z.string().optional(),
});

const linkRowSchema = z.object({
  id: z.number().optional(),
  // Page ownership — WITHOUT this, zod stripped pageId and every restored
  // link collapsed onto page 1 (DDL default), wiping non-default pages'
  // content on restore. Optional so pre-multi-page backups still restore.
  pageId: z.number().optional(),
  orderIndex: z.number().optional(),
  type: z.string().optional(),
  title: z.string(),
  description: z.string().nullable().optional(),
  url: z.string(),
  icon: z.string().nullable().optional(),
  isHighlighted: z.boolean().optional(),
  isActive: z.boolean().optional(),
  // Canonicalized on restore: pre-0046 backups may carry datetime-local
  // values ('...T...'), which SQL string comparison would misread.
  scheduleStart: z.string().nullable().optional().transform((v) => (v === undefined ? undefined : normalizeScheduleValue(v))),
  scheduleEnd: z.string().nullable().optional().transform((v) => (v === undefined ? undefined : normalizeScheduleValue(v))),
  ctaScheduleStart: z.string().nullable().optional().transform((v) => (v === undefined ? undefined : normalizeScheduleValue(v))),
  ctaScheduleEnd: z.string().nullable().optional().transform((v) => (v === undefined ? undefined : normalizeScheduleValue(v))),
  // Multi-CTA list: canonicalized (bad JSON/entries drop to null) so a
  // hand-edited or old backup can never inject a malformed config.
  ctaConfig: z.string().nullable().optional().transform((v) => (v === undefined ? undefined : encodeCtaConfig(v))),
  clicksCount: z.number().optional(),
  sectionId: z.number().nullable().optional(),
  // #96: optional so pre-slug backups restore cleanly. Sanitized below —
  // invalid entries become null and duplicates collapse first-wins, because
  // the column's UNIQUE index would otherwise reject the whole restore.
  redirectSlug: z.string().nullable().optional(),
  // Conversion goal (v2 arc): optional so pre-goal backups restore cleanly;
  // sanitized below (unknown values → null).
  goal: z.string().nullable().optional(),
  // #81: optional so pre-A/B backups restore cleanly. Sanitized below —
  // malformed JSON, invalid weights, or a non-allowlisted variant B URL
  // drops the config to null (link keeps working, test data in archived
  // click rows is untouched; an archived test stays archived, never
  // resurrected into a live split).
  abConfig: z.string().nullable().optional(),
  // ─── Strip-fix (block system foundation): these fields were silently
  // dropped by zod before 0061 — every restore lost vCard cards, calendar
  // events, popup cards, icon picks and guardian state. All optional so old
  // backups restore unchanged.
  iconUrl: z.string().nullable().optional(),
  customIconUrl: z.string().nullable().optional(),
  iconMode: z.string().optional(),
  autoIcon: z.boolean().optional(),
  imageUrl: z.string().nullable().optional(),
  cardStyle: z.string().optional(),
  popupText: z.string().nullable().optional(),
  ctaLabel: z.string().nullable().optional(),
  popupFooterSource: z.string().nullable().optional(),
  popupFooterText: z.string().nullable().optional(),
  vcardConfig: z.string().nullable().optional(),
  calendarConfig: z.string().nullable().optional(),
  healthStatus: z.string().nullable().optional(),
  healthCheckedAt: z.string().nullable().optional(),
  healthChanged: z.boolean().optional(),
  guardianFallback: z.boolean().optional(),
  guardianSnapshot: z.string().nullable().optional(),
  guardianPrevSnapshot: z.string().nullable().optional(),
  certExpiresAt: z.string().nullable().optional(),
  createdAt: z.string().optional(),
});

const settingRowSchema = z.object({
  key: z.string(),
  value: z.string(),
});

// v1.3: link sections. Optional so backups from before 1.3 (which have no
// sections) still restore cleanly — links fall back to uncategorized.
const sectionRowSchema = z.object({
  id: z.number().optional(),
  pageId: z.number(),
  title: z.string(),
  icon: z.string().nullable().optional(),
  orderIndex: z.number().optional(),
  createdAt: z.string().optional(),
});

const themeRowSchema = z.object({
  id: z.number().optional(),
  name: z.string(),
  // Background
  backgroundType: z.string().optional(),
  backgroundValue: z.string().optional(),
  backgroundAngle: z.string().optional(),
  backgroundImageUrl: z.string().optional(),
  overlayColor: z.string().optional(),
  overlayOpacity: z.string().optional(),
  // Colors
  primaryColor: z.string().optional(),
  secondaryColor: z.string().optional(),
  cardBackground: z.string().optional(),
  cardBorderColor: z.string().optional(),
  textColor: z.string().optional(),
  mutedTextColor: z.string().optional(),
  mode: z.string().optional(),
  // Typography
  fontFamily: z.string().optional(),
  cardFontFamily: z.string().optional(),
  fontScale: z.string().optional(),
  fontWeight: z.string().optional(),
  letterSpacing: z.string().optional(),
  // Card
  linkStyle: z.string().optional(),
  animationType: z.string().optional(),
  radius: z.string().optional(),
  buttonSize: z.string().optional(),
  borderWidth: z.string().optional(),
  shadowStrength: z.string().optional(),
  hoverEffect: z.string().optional(),
  // Layout
  containerWidth: z.string().optional(),
  alignment: z.string().optional(),
  density: z.string().optional(),
  // Effects
  glow: z.string().optional(),
  glowColor: z.string().optional(),
  blur: z.string().optional(),
  noise: z.string().optional(),
  // Profile styling (1.3)
  avatarShape: z.string().optional(),
  avatarBorder: z.string().optional(),
  avatarFloat: z.string().optional(),
  avatarSize: z.string().optional(),
  dividerStyle: z.string().optional(),
  dividerColor: z.string().optional(),
  dividerThickness: z.string().optional(),
  dividerWidth: z.string().optional(),
  profileLayout: z.string().optional(),
  textAnimation: z.string().optional(),
  // Meta
  isActive: z.boolean().optional(),
  isPreset: z.boolean().optional(),
});

/** Uploaded theme font row (#82) — rows only in backups. */
const customFontRowSchema = z.object({
  id: z.number().optional(),
  name: z.string().min(1).max(60),
  family: z.string().min(1).max(100),
  filename: z.string().min(1).max(120),
  url: z.string().min(1).max(500),
  sizeBytes: z.number().optional(),
  format: z.string().optional(),
  createdAt: z.string().optional(),
});

/**
 * Block-system dual emission: raw block rows for the self-contained types
 * (link-family + section_header). Forms are NOT backed up (no forms tables
 * in the payload), so form blocks are excluded — a same-instance restore
 * keeps its live form blocks, and a cross-instance restore would otherwise
 * dangle content_json.formId pointers at forms rows that do not exist.
 * Restore prefers this array over the flat `links` copy (it preserves
 * content keys the flat shape does not model); both stay in the payload so
 * OLDER LinkBreeze versions can still restore NEW backups from `links`.
 */
export const BACKUP_BLOCK_TYPES = [...LINK_FAMILY_BLOCK_TYPES, "section_header"] as string[];

const blockRowSchema = z.object({
  id: z.number().optional(),
  pageId: z.number(),
  type: z.enum(["link", "embed", "divider", "calendar", "section_header"]),
  contentJson: z.string().nullable().optional(),
  sectionId: z.number().nullable().optional(),
  orderIndex: z.number().optional(),
  zone: z.string().optional(),
  isActive: z.boolean().optional(),
  scheduleStart: z.string().nullable().optional(),
  scheduleEnd: z.string().nullable().optional(),
  clicksCount: z.number().optional(),
  redirectSlug: z.string().nullable().optional(),
  goal: z.string().nullable().optional(),
  healthStatus: z.string().nullable().optional(),
  healthCheckedAt: z.string().nullable().optional(),
  healthChanged: z.boolean().optional(),
  guardianFallback: z.boolean().optional(),
  guardianSnapshot: z.string().nullable().optional(),
  guardianPrevSnapshot: z.string().nullable().optional(),
  certExpiresAt: z.string().nullable().optional(),
  createdAt: z.string().optional(),
});

export interface BackupPayload {
  version: number;
  exportedAt: string;
  profile: ProfileRow[];
  links: LinkRow[];
  /** 0061 dual emission: raw block rows (link-family + section_header).
   *  Optional — pre-blocks backups have none and restore from `links`. */
  blocks?: Array<z.infer<typeof blockRowSchema>>;
  sections?: Array<{ id?: number; pageId: number; title: string; icon: string | null; orderIndex: number; createdAt?: string }>;
  settings: Array<{ key: string; value: string }>;
  themes: ThemeRow[];
  /** Uploaded theme fonts (#82) — rows only; files live in the uploads
   *  volume, which survives a restore (same as avatars/backgrounds). */
  customFonts?: Array<{
    id?: number;
    name: string;
    family: string;
    filename: string;
    url: string;
    sizeBytes?: number;
    format?: string;
    createdAt?: string;
  }>;
}

/** Project a validated backup block row to the flat LinkRow shape (defaults
 *  filled like the DB row reader), so the flat sanitizer pipeline applies. */
function backupBlockToLinkRow(row: z.infer<typeof blockRowSchema>): LinkRow {
  const blockRow: BlockRow = {
    id: row.id ?? 0,
    pageId: row.pageId,
    type: row.type,
    contentJson: row.contentJson ?? null,
    sectionId: row.sectionId ?? null,
    orderIndex: row.orderIndex ?? 0,
    zone: row.zone ?? "flow",
    isActive: row.isActive ?? true,
    scheduleStart: row.scheduleStart ?? null,
    scheduleEnd: row.scheduleEnd ?? null,
    clicksCount: row.clicksCount ?? 0,
    redirectSlug: row.redirectSlug ?? null,
    goal: row.goal ?? null,
    healthStatus: row.healthStatus ?? null,
    healthCheckedAt: row.healthCheckedAt ?? null,
    healthChanged: row.healthChanged ?? false,
    guardianFallback: row.guardianFallback ?? false,
    guardianSnapshot: row.guardianSnapshot ?? null,
    guardianPrevSnapshot: row.guardianPrevSnapshot ?? null,
    certExpiresAt: row.certExpiresAt ?? null,
    createdAt: row.createdAt ?? "",
  };
  return projectBlockToLinkRow(blockRow);
}

/** Snapshot of all regenerable config (not analytics — that's CSV-exportable). */
export async function getBackupPayload(): Promise<BackupPayload> {
  const [p, b, sec, s, t, cf] = await Promise.all([
    db.select().from(profile),
    // 0061: links live in `blocks` — export the link-family rows projected
    // back to the legacy LinkRow shape (payload format is unchanged).
    db.select().from(blocks),
    db.select().from(linkSections),
    db.select().from(settings),
    db.select().from(themes),
    db.select().from(customFonts),
  ]);
  return {
    version: SUPPORTED_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    profile: p,
    links: b
      .filter((row) => LINK_FAMILY_BLOCK_TYPES.includes(row.type))
      .map(projectBlockToLinkRow),
    // Dual emission: raw rows for the self-contained block types. The flat
    // `links` copy above keeps OLDER versions able to restore this payload.
    blocks: (b
      .filter((row) => BACKUP_BLOCK_TYPES.includes(row.type))
      .map((row) => ({
        id: row.id,
        pageId: row.pageId,
        type: row.type,
        contentJson: row.contentJson,
        sectionId: row.sectionId,
        orderIndex: row.orderIndex,
        zone: row.zone,
        isActive: row.isActive,
        scheduleStart: row.scheduleStart,
        scheduleEnd: row.scheduleEnd,
        clicksCount: row.clicksCount,
        redirectSlug: row.redirectSlug,
        goal: row.goal,
        healthStatus: row.healthStatus,
        healthCheckedAt: row.healthCheckedAt,
        healthChanged: row.healthChanged,
        guardianFallback: row.guardianFallback,
        guardianSnapshot: row.guardianSnapshot,
        guardianPrevSnapshot: row.guardianPrevSnapshot,
        certExpiresAt: row.certExpiresAt,
        createdAt: row.createdAt,
      })) as Array<z.infer<typeof blockRowSchema>>),
    sections: sec,
    settings: s,
    themes: t,
    customFonts: cf,
  };
}

/** Validate + transactionally apply a parsed backup payload. Rolls back on
 *  any error so a bad backup never wipes current data. This is the shared
 *  tail of BOTH restore entry points (manual upload + stored backup). */
export async function applyBackupPayload(
  input: unknown,
): Promise<ActionResult> {
  const parsed = input as BackupPayload;

  if (
    !parsed ||
    typeof parsed.version !== "number" ||
    !Array.isArray(parsed.profile) ||
    !Array.isArray(parsed.links) ||
    !Array.isArray(parsed.settings) ||
    !Array.isArray(parsed.themes)
  ) {
    return validationError("Not a valid LinkBreeze backup");
  }

  if (parsed.version !== SUPPORTED_BACKUP_VERSION) {
    return validationError(`Unsupported backup version. This instance expects version 1.`);
  }

  // Validate every row's shape before touching the DB. A malformed backup
  // file is rejected here instead of corrupting tables inside the transaction.
  const validatedProfile = z.array(profileRowSchema).safeParse(parsed.profile);
  const validatedLinks = z.array(linkRowSchema).safeParse(parsed.links);
  const validatedSettings = z.array(settingRowSchema).safeParse(parsed.settings);
  const validatedThemes = z.array(themeRowSchema).safeParse(parsed.themes);
  if (!validatedProfile.success || !validatedLinks.success || !validatedSettings.success || !validatedThemes.success) {
    return validationError("Backup contains malformed data — rows do not match the expected schema");
  }
  parsed.profile = validatedProfile.data as ProfileRow[];
  parsed.links = validatedLinks.data as LinkRow[];
  parsed.settings = validatedSettings.data as Array<{ key: string; value: string }>;
  parsed.themes = validatedThemes.data.map((theme) => {
    // Theme fields land in the public page's CSS — run the same import
    // sanitizer as the theme-file import path (drops invalid/CSS-unsafe
    // values; row fields are optional so the DB defaults apply).
    const { clean, dropped } = sanitizeThemeFields(theme);
    const safe = { ...theme } as Record<string, unknown>;
    for (const key of dropped) delete safe[key];
    return { ...safe, ...clean } as ThemeRow;
  });

  // Sections are optional (v1 backups have none). Validate when present.
  let sections: z.infer<typeof sectionRowSchema>[] = [];
  if (Array.isArray(parsed.sections) && parsed.sections.length > 0) {
    const validatedSections = z.array(sectionRowSchema).safeParse(parsed.sections);
    if (!validatedSections.success) {
      return validationError("Backup contains malformed sections");
    }
    sections = validatedSections.data;
    // Drop link section references to sections that don't exist in the backup
    // (e.g. hand-edited file) so the FK doesn't reject the restore.
    const sectionIds = new Set(sections.map((s) => s.id));
    parsed.links = parsed.links.map((l) =>
      l.sectionId != null && !sectionIds.has(l.sectionId)
        ? { ...l, sectionId: null }
        : l,
    );
  }

  // Re-validate link URLs against the scheme allowlist. A backup file could
  // carry javascript: or data: URLs that bypass the create/update validators
  // — these would be stored XSS on the public page. Drop offending rows.
  // NOTE: the allowlist call alone is the correct gate — it returns TRUE for
  // the canonical empty-url kinds (vcard/calendar/divider/text, whose url
  // column is legitimately ''). The old `link.url &&` truthiness prefilter
  // deleted exactly those rows on every restore (pre-existing data loss the
  // blocks round-trip E2E caught).
  parsed.links = parsed.links.filter(
    (link) => link.type !== undefined && isAllowedLinkUrl(link.type, link.url),
  );

  // Conversion goals (v2 arc): unknown values (hand-edited payloads) drop
  // to null — the dashboard only aggregates the known set.
  parsed.links = parsed.links.map((link) => ({ ...link, goal: normalizeGoal(link.goal) }));

  // #96 redirect slugs: never reject the restore over a bad/duplicate slug —
  // numeric /go/:id keeps working without one. Normalize; invalid → null;
  // duplicates collapse first-wins (the column is UNIQUE in SQLite).
  {
    const seenSlugs = new Set<string>();
    parsed.links = parsed.links.map((link) => {
      const normalized = normalizeSlug(link.redirectSlug ?? "");
      if (!normalized || slugError(normalized)) {
        return { ...link, redirectSlug: null };
      }
      if (seenSlugs.has(normalized)) {
        return { ...link, redirectSlug: null };
      }
      seenSlugs.add(normalized);
      return link;
    });
  }

  // #81 A/B configs: never reject a restore over a bad config — drop to
  // null instead. parseAbConfig validates JSON shape + weights (sum 100);
  // variant B's URL additionally goes through the SAME isAllowedLinkUrl
  // allowlist as the primary save path (repo security rule: every writer).
  // Archived tests restore as archived — a finished test can never come
  // back as a live split (serving only splits on status === "running").
  parsed.links = parsed.links.map((link) => {
    const raw = link.abConfig ?? null;
    // Only URL-type links may carry a test (#81 scope) — a converted link
    // loses its config on restore.
    if (link.type !== "url") return { ...link, abConfig: null };
    const config = parseAbConfig(raw);
    if (!config) return { ...link, abConfig: null };
    if (!isAllowedLinkUrl("url", config.urlB)) {
      return { ...link, abConfig: null };
    }
    return { ...link, abConfig: serializeAbConfig(config) };
  });

  // Custom fonts (#82): optional array (older backups have none). Rows only —
  // the files live in the uploads volume. A malformed array rejects the
  // restore like any other table.
  let fonts: z.infer<typeof customFontRowSchema>[] = [];
  if (Array.isArray(parsed.customFonts) && parsed.customFonts.length > 0) {
    const validatedFonts = z.array(customFontRowSchema).safeParse(parsed.customFonts);
    if (!validatedFonts.success) {
      return validationError("Backup contains malformed custom fonts");
    }
    fonts = validatedFonts.data;
  }

  // Themes referencing a custom font that isn't in the backup (or whose file
  // was never uploaded to this instance) would render a dangling "custom:<id>".
  // The resolver falls back safely, but reset the field so the theme UI shows
  // the truth: Inter.
  const fontIds = new Set(fonts.map((f) => f.id).filter((n): n is number => n != null));
  parsed.themes = parsed.themes.map((theme) =>
    theme.fontFamily && parseCustomFontId(theme.fontFamily) && !fontIds.has(parseCustomFontId(theme.fontFamily)!)
      ? { ...theme, fontFamily: "inter" }
      : theme,
  );

  // ─── Block-system restore source selection (0061 dual emission) ───
  // Prefer the raw `blocks` array when the payload carries one: it preserves
  // content keys the flat link shape does not model (future block payloads).
  // The flat `links` sanitizer pipeline above remains the SECURITY boundary —
  // every link-family block is projected to its flat twin, matched against
  // the sanitized rows by id, and only the sanitized values are merged back
  // into the block's content (unknown future keys ride along untouched).
  // Payloads without a blocks array (pre-blocks backups) restore from the
  // sanitized flat links exactly as before, plus synthesized header blocks.
  let linkBlocks: Array<typeof blocks.$inferInsert> = [];
  const headerBlocks: Array<typeof blocks.$inferInsert> = [];
  const rawBlocks = Array.isArray(parsed.blocks) ? parsed.blocks : [];
  if (rawBlocks.length > 0) {
    const validatedBlocks = z.array(blockRowSchema).safeParse(rawBlocks);
    if (!validatedBlocks.success) {
      return validationError("Backup contains malformed blocks");
    }
    const sectionIds = new Set(sections.map((s) => s.id));
    const sanitizedById = new Map(parsed.links.map((l) => [l.id, l]));
    const knownKeys = new Set<string>(LINK_CONTENT_KEYS);
    for (const row of validatedBlocks.data) {
      if (row.type === "section_header") {
        // Header blocks follow their section: drop ones pointing at
        // sections the restore does not carry (hand-edited payload).
        if (row.sectionId != null && sectionIds.has(row.sectionId)) {
          headerBlocks.push({
            ...(row.id !== undefined ? { id: row.id } : {}),
            pageId: row.pageId,
            type: "section_header",
            contentJson: null,
            sectionId: row.sectionId,
            orderIndex: -1,
            zone: "flow",
            isActive: true,
          });
        }
        continue;
      }
      const flat = backupBlockToLinkRow(row);
      const twin = sanitizedById.get(flat.id);
      if (!twin) continue; // inconsistent payload: flat copy is authoritative
      let originalContent: Record<string, unknown> = {};
      if (row.contentJson) {
        try {
          const parsedContent: unknown = JSON.parse(row.contentJson);
          if (parsedContent && typeof parsedContent === "object" && !Array.isArray(parsedContent)) {
            originalContent = parsedContent as Record<string, unknown>;
          }
        } catch {
          originalContent = {};
        }
      }
      const sanitizedKnown: Record<string, unknown> = {};
      for (const key of knownKeys) {
        if ((twin as unknown as Record<string, unknown>)[key] !== undefined) {
          sanitizedKnown[key] = (twin as unknown as Record<string, unknown>)[key];
        }
      }
      linkBlocks.push({
        ...linkRowToBlockValues(twin),
        // Belt and braces: page ownership comes from the RAW block row — the
        // flat twin can only carry it when the payload's linkRowSchema did.
        pageId: row.pageId,
        contentJson: JSON.stringify({ ...originalContent, ...sanitizedKnown }),
        zone: row.zone ?? "flow",
      });
    }
  } else {
    linkBlocks = parsed.links.map(linkRowToBlockValues);
    // Header blocks are derivable: one per restored section at order -1.
    for (const s of sections) {
      if (s.id === undefined) continue;
      headerBlocks.push({
        pageId: s.pageId,
        type: "section_header",
        contentJson: null,
        sectionId: s.id,
        orderIndex: -1,
        zone: "flow",
        isActive: true,
      });
    }
  }

  try {
    db.transaction((tx) => {
      tx.delete(profile).run();
      // 0061: the restore's block scope is the self-contained types —
      // form blocks survive (the forms engine tables are not part of the
      // payload), so a same-instance restore keeps forms working.
      tx.delete(blocks).where(inArray(blocks.type, [...BACKUP_BLOCK_TYPES])).run();
      tx.delete(linkSections).run();
      tx.delete(settings).run();
      tx.delete(themes).run();
      tx.delete(customFonts).run();
      if (parsed.profile.length) tx.insert(profile).values(parsed.profile).run();
      if (sections.length) tx.insert(linkSections).values(sections).run();
      // Cross-instance restores: surviving form blocks hold autoincrement ids
      // from the 0061 synthetic range, which can collide with the payload's
      // preserved block ids and abort the whole restore on a duplicate PK.
      // Form blocks are referenced by content_json.formId, NEVER by id, so
      // shifting them above every restored id is safe. No collision = no-op,
      // which keeps same-instance restores byte-stable.
      const restoredIds = [...linkBlocks, ...headerBlocks]
        .map((b) => b.id)
        .filter((n): n is number => n != null);
      if (restoredIds.length > 0) {
        const survivors = tx
          .select({ id: blocks.id })
          .from(blocks)
          .where(inArray(blocks.type, ["intake_form", "subscribe_form"]))
          .all();
        const collides = survivors.some((s) => restoredIds.includes(s.id));
        if (collides) {
          const maxRestored = Math.max(...restoredIds);
          const maxSurvivor = Math.max(0, ...survivors.map((s) => s.id));
          const delta = maxRestored - maxSurvivor + 1;
          tx.run(
            sql`UPDATE blocks SET id = id + ${delta} WHERE type IN ('intake_form', 'subscribe_form')`,
          );
        }
      }
      // LinkRows go back in as link-family blocks (same ids — /go/<id>,
      // analytics and the CTA slug map keep resolving). Headers follow
      // their (already inserted) sections.
      if (linkBlocks.length) tx.insert(blocks).values(linkBlocks).run();
      if (headerBlocks.length) tx.insert(blocks).values(headerBlocks).run();
      if (parsed.settings.length) tx.insert(settings).values(parsed.settings).run();
      if (parsed.themes.length) tx.insert(themes).values(parsed.themes).run();
      if (fonts.length) tx.insert(customFonts).values(fonts).run();
      // Surviving form blocks: the link_sections delete fired the FK's
      // ON DELETE SET NULL, wiping their section placement while the forms
      // table (untouched by restore) still holds it. Re-derive placement
      // from the canonical forms rows so block views and forms agree.
      tx.run(
        sql`UPDATE blocks SET section_id = (SELECT f.section_id FROM forms f WHERE json_extract(blocks.content_json, '$.formId') = f.id) WHERE type IN ('intake_form', 'subscribe_form') AND EXISTS (SELECT 1 FROM forms f WHERE json_extract(blocks.content_json, '$.formId') = f.id)`,
      );
    });
    // Restore arrives in bulk — rebuild the /go slug map from the restored
    // rows (migration 0049), outside the payload transaction.
    await rebuildCtaSlugMap();
  } catch (err) {
    console.error("[applyBackupPayload]", err);
    return { success: false, error: "Restore failed — backup may be incompatible", errorCode: ErrorCode.INTERNAL };
  }

  // Everything changed; revalidate the whole tree.
  revalidatePath("/", "layout");
  return { success: true };
}
