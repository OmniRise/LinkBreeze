import "server-only";
import { db } from "@/db";
import {
  users,
  settings,
  profile,
  pages,
  links,
  blocks,
  linkSections,
  linkTags,
  themes,
  customFonts,
  analyticsPageviews,
  analyticsClicks,
  ctaSlugMap,
  subscribers,
  roles,
  oidcIdentities,
  oidcStates,
  invites,
} from "@/db/schema";
import {
  blockTypeForLinkKind,
  linkInsertToContent,
  mergeContentJson,
  projectBlockToLinkRow,
  splitLinkPayload,
  LINK_FAMILY_BLOCK_TYPES,
} from "@/server/blocks";
import { resolveCapabilities, type RoleCapabilities } from "@/lib/ownership";
import { aggregateTrafficSources, type TrafficSourceRow } from "@/lib/traffic-sources";
import { parseCtaConfig } from "@/lib/cta-config";
import { normalizeSlug } from "@/lib/link-slug";
import { PRESETS } from "@/lib/theme-presets";
import { emitPageMilestones } from "@/server/notifications/emit";
import {
  emitSubscriberPing,
  maybeEmitWeeklyDigest,
} from "@/server/notifications/instance-events";
import { syncCtaSlugMap, syncCtaSlugMapTx } from "@/server/cta-slug-map";
import {
  eq,
  and,
  or,
  lt,
  gt,
  asc,
  desc,
  isNull,
  isNotNull,
  inArray,
  ne,
  not,
  sql,
} from "drizzle-orm";

// ─── Types ────────────────────────────────────────────────────────────────────

export type ProfileRow = typeof profile.$inferSelect;
export type LinkRow = typeof links.$inferSelect;
export type ThemeRow = typeof themes.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type PageRow = typeof pages.$inferSelect;

export interface SocialLink {
  platform: string;
  url: string;
}

export interface DashboardStats {
  totalViews: number;
  uniqueVisitors: number;
  totalClicks: number;
  ctr: number;
  topLinks: Array<{ id: number; title: string; clicks: number }>;
  viewsPerDay: Array<{ date: string; views: number; clicks: number }>;
}

// ─── Profile ──────────────────────────────────────────────────────────────────

export async function getProfile(): Promise<ProfileRow | null> {
  const rows = await db.select().from(profile).limit(1);
  return rows[0] ?? null;
}

/**
 * Profile for public display. Currently identical to getProfile(), but kept
 * as a separate entry point so future filtering (e.g. per-user profiles,
 * published/unpublished flag) can go here without touching every caller.
 */
export async function getActiveProfile(): Promise<ProfileRow | null> {
  return getProfile();
}

export async function updateProfile(
  data: Partial<Pick<ProfileRow, "avatarUrl" | "displayName" | "bio" | "badgeText" | "socialLinks">>,
): Promise<void> {
  const existing = await getProfile();
  if (existing) {
    await db.update(profile).set(data).where(eq(profile.id, existing.id));
  } else {
    await db.insert(profile).values({
      avatarUrl: data.avatarUrl ?? null,
      displayName: data.displayName ?? "",
      bio: data.bio ?? "",
      badgeText: data.badgeText ?? null,
      socialLinks: data.socialLinks ?? "[]",
    });
  }
}

// ─── Pages (multi-page support) ──────────────────────────────────────────────

/**
 * Ensure the pages table has at least one row. On first migration the SQL
 * seeds a default page from legacy profile data, but if the table is empty
 * (edge case: fresh install with no profile row), this creates one.
 */
export async function ensureDefaultPage(): Promise<PageRow> {
  const existing = await db.select().from(pages).limit(1);
  if (existing[0]) return existing[0];

  const slug = (await getSetting("slug")) || "u";
  const [profileRow, activeTheme] = await Promise.all([
    getProfile(),
    getActiveTheme(),
  ]);

  const inserted = await db
    .insert(pages)
    .values({
      slug,
      title: profileRow?.displayName ?? "",
      bio: profileRow?.bio ?? "",
      avatarUrl: profileRow?.avatarUrl ?? null,
      badgeText: profileRow?.badgeText ?? null,
      socialLinks: profileRow?.socialLinks ?? "[]",
      themeId: activeTheme?.id ?? null,
      footerText: DEFAULT_FOOTER_TEXT,
      orderIndex: 0,
      isDefault: true,
      isPublished: true,
    })
    .returning();
  return inserted[0];
}

export async function getAllPages(): Promise<PageRow[]> {
  await ensureDefaultPage();
  // Default page pinned first; the rest keep their manual order.
  return db
    .select()
    .from(pages)
    .orderBy(desc(pages.isDefault), asc(pages.orderIndex), asc(pages.id));
}

export async function getDefaultPage(): Promise<PageRow> {
  await ensureDefaultPage();
  const rows = await db.select().from(pages).where(eq(pages.isDefault, true)).limit(1);
  if (rows[0]) return rows[0];
  // No default flag — fall back to first by order.
  const fallback = await db.select().from(pages).orderBy(asc(pages.orderIndex)).limit(1);
  if (fallback[0]) {
    await db.update(pages).set({ isDefault: true }).where(eq(pages.id, fallback[0].id));
    return { ...fallback[0], isDefault: true };
  }
  return ensureDefaultPage();
}

export async function getPageById(id: number): Promise<PageRow | null> {
  const rows = await db.select().from(pages).where(eq(pages.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function getPageBySlug(slug: string): Promise<PageRow | null> {
  const rows = await db.select().from(pages).where(eq(pages.slug, slug)).limit(1);
  return rows[0] ?? null;
}

/**
 * Structured analytics (v1.7): the per-page provider columns only — the
 * proxy reads these on every public pageview to build the CSP allowlist,
 * so the query stays two-column thin.
 */
export async function getPageAnalyticsBySlug(
  slug: string,
): Promise<{ analyticsProvider: string; analyticsProviderConfig: string | null } | null> {
  const rows = await db
    .select({
      analyticsProvider: pages.analyticsProvider,
      analyticsProviderConfig: pages.analyticsProviderConfig,
    })
    .from(pages)
    .where(eq(pages.slug, slug))
    .limit(1);
  return rows[0] ?? null;
}

export interface CreatePageInput {
  slug: string;
  title?: string;
  bio?: string;
  /** Footer attribution line. Absent = the default attribution applies. */
  footerText?: string;
  /** #124: owning account. Absent/null = legacy unowned page (admin-managed). */
  userId?: number | null;
}

/**
 * Attribution default for NEW pages. The schema-level default never reached
 * the real table DDL (`footer_text DEFAULT ''`), so every created page used
 * to ship with an empty footer — set it explicitly at creation time.
 * Existing pages with an empty footer are left alone (may be deliberate).
 */
export const DEFAULT_FOOTER_TEXT = "Powered by LinkBreeze";

export async function createPage(data: CreatePageInput): Promise<PageRow> {
  await ensureDefaultPage();
  const maxOrder = await db.select({ m: sql<number>`max(${pages.orderIndex})` }).from(pages);
  const nextOrder = (maxOrder[0]?.m ?? -1) + 1;

  const inserted = await db
    .insert(pages)
    .values({
      slug: data.slug,
      title: data.title ?? "",
      bio: data.bio ?? "",
      footerText: data.footerText ?? DEFAULT_FOOTER_TEXT,
      orderIndex: nextOrder,
      isDefault: false,
      isPublished: true,
      userId: data.userId ?? null,
    })
    .returning();
  return inserted[0];
}

export interface UpdatePageInput {
  slug?: string;
  title?: string;
  bio?: string;
  avatarUrl?: string | null;
  badgeText?: string | null;
  socialLinks?: string;
  themeId?: number | null;
  isPublished?: boolean;
  isDefault?: boolean;
  seoTitle?: string;
  seoDescription?: string;
  footerText?: string;
  analyticsScript?: string;
  // Structured analytics (v1.7): provider selection ('' = inherit global
  // default, 'off' = explicit off, else registry id) + validated JSON config.
  // NULL config clears it; absent = unchanged.
  analyticsProvider?: string;
  analyticsProviderConfig?: string | null;
  customCss?: string;
  emailCapture?: boolean;
  faviconUrl?: string | null;
  privacyPolicy?: string;
  qrSettings?: string | null;
  // Per-upload image adjustments (Spec: Image-Positioning) — NULL resets.
  avatarFit?: string | null;
  avatarPosX?: number | null;
  avatarPosY?: number | null;
  avatarZoom?: number | null;
  bannerFit?: string | null;
  bannerPosX?: number | null;
  bannerPosY?: number | null;
  bannerZoom?: number | null;
  backgroundFitOverride?: string | null;
  backgroundPosX?: number | null;
  backgroundPosY?: number | null;
  backgroundZoom?: number | null;
  // OG image (per page) — NULL mode = auto; ogImageUrl NULL = none.
  ogImageMode?: string | null;
  ogImageUrl?: string | null;
  ogImageFit?: string | null;
  ogImagePosX?: number | null;
  ogImagePosY?: number | null;
  ogImageZoom?: number | null;
}

export async function updatePage(id: number, data: UpdatePageInput): Promise<void> {
  // If marking as default, un-default all others in the same transaction.
  if (data.isDefault) {
    db.transaction((tx) => {
      tx.update(pages).set({ isDefault: false }).run();
      tx.update(pages).set(data).where(eq(pages.id, id)).run();
    });
  } else {
    await db.update(pages).set(data).where(eq(pages.id, id));
  }
}

export async function deletePage(id: number, wipe = false): Promise<void> {
  const target = await getPageById(id);
  if (!target) return;
  if (target.isDefault) throw new Error("Cannot delete the default page");

  db.transaction((tx) => {
    if (wipe) {
      // Hard delete: blocks (with their dependents — the explicit clicks/
      // tags/slug-map deletes double as cleanup for orphan rows on pre-FK
      // databases; on rebuilt schemas the blocks FK cascades cover them),
      // sections, then the page.
      tx.delete(analyticsClicks).where(sql`${analyticsClicks.linkId} IN (SELECT id FROM blocks WHERE page_id = ${id})`).run();
      tx.delete(linkTags).where(sql`${linkTags.linkId} IN (SELECT id FROM blocks WHERE page_id = ${id})`).run();
      tx.delete(ctaSlugMap).where(sql`${ctaSlugMap.linkId} IN (SELECT id FROM blocks WHERE page_id = ${id})`).run();
      tx.delete(blocks).where(eq(blocks.pageId, id)).run();
    } else {
      // Keep mode: link-family blocks move to the default page (sections
      // don't transfer). Form and section-header blocks die here, matching
      // the forms/sections rows that cascade away with the page — a moved
      // form block would point at a deleted forms row.
      // The default page always exists (schema invariant), so assert it.
      const def = tx.select({ id: pages.id }).from(pages).where(eq(pages.isDefault, true)).limit(1).get();
      if (!def) throw new Error("No default page found to move links to");
      tx.update(blocks)
        .set({ pageId: def.id, sectionId: null })
        .where(and(eq(blocks.pageId, id), inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES])))
        .run();
      tx.delete(blocks)
        .where(and(eq(blocks.pageId, id), not(inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]))))
        .run();
    }
    // Clear pageId on analytics rows (keep historical data, disassociate page).
    tx.update(analyticsPageviews).set({ pageId: null }).where(eq(analyticsPageviews.pageId, id)).run();
    tx.delete(linkSections).where(eq(linkSections.pageId, id)).run();
    tx.delete(pages).where(eq(pages.id, id)).run();
  });
}

export async function reorderPages(orderedIds: number[]): Promise<void> {
  if (orderedIds.length === 0) return;
  db.transaction((tx) => {
    for (let i = 0; i < orderedIds.length; i++) {
      tx.update(pages).set({ orderIndex: i }).where(eq(pages.id, orderedIds[i])).run();
    }
  });
}

// ─── Links ────────────────────────────────────────────────────────────────────
// Since the block system foundation (0061) these read link-family BLOCKS
// (link | embed | divider | calendar) and project them back to the legacy
// LinkRow shape via src/server/blocks.ts. Every caller — admin UI, REST v1,
// public render — keeps the exact pre-blocks shape.

const nowExpr = sql`datetime('now')`;

export async function getActiveLinks(pageId?: number): Promise<LinkRow[]> {
  const conditions = [
    eq(blocks.isActive, true),
    or(isNull(blocks.scheduleStart), lt(blocks.scheduleStart, nowExpr)),
    or(isNull(blocks.scheduleEnd), gt(blocks.scheduleEnd, nowExpr)),
    inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
  ];
  if (pageId !== undefined) {
    conditions.push(eq(blocks.pageId, pageId));
  }
  const rows = await db
    .select()
    .from(blocks)
    .where(and(...conditions))
    .orderBy(asc(blocks.orderIndex), asc(blocks.id));
  return rows.map(projectBlockToLinkRow);
}

export async function getAllLinks(pageId?: number): Promise<LinkRow[]> {
  const familyFilter = inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]);
  if (pageId !== undefined) {
    const rows = await db
      .select()
      .from(blocks)
      .where(and(eq(blocks.pageId, pageId), familyFilter))
      .orderBy(asc(blocks.orderIndex), asc(blocks.id));
    return rows.map(projectBlockToLinkRow);
  }
  const rows = await db
    .select()
    .from(blocks)
    .where(familyFilter)
    .orderBy(asc(blocks.orderIndex), asc(blocks.id));
  return rows.map(projectBlockToLinkRow);
}

/**
 * E.3 keyset pagination for GET /api/v1/links — walks the SAME total order
 * as getAllLinks ((orderIndex, id)) with a portable keyset predicate (no
 * row-value syntax, works on sql.js + better-sqlite3 alike). Fetches
 * `limit` rows strictly AFTER the cursor tuple.
 */
export async function listLinksKeyset(opts: {
  limit: number;
  after?: { orderIndex: number; id: number };
}): Promise<LinkRow[]> {
  const { limit, after } = opts;
  const familyFilter = inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]);
  if (after) {
    const rows = await db
      .select()
      .from(blocks)
      .where(
        and(
          familyFilter,
          or(
            gt(blocks.orderIndex, after.orderIndex),
            and(eq(blocks.orderIndex, after.orderIndex), gt(blocks.id, after.id)),
          ),
        ),
      )
      .orderBy(asc(blocks.orderIndex), asc(blocks.id))
      .limit(limit);
    return rows.map(projectBlockToLinkRow);
  }
  const rows = await db
    .select()
    .from(blocks)
    .where(familyFilter)
    .orderBy(asc(blocks.orderIndex), asc(blocks.id))
    .limit(limit);
  return rows.map(projectBlockToLinkRow);
}

export async function createLink(
  data: Pick<LinkRow, "title" | "url"> &
    Partial<
      Pick<
        LinkRow,
        | "pageId"
        | "type"
        | "description"
        | "icon"
        | "iconUrl"
        | "customIconUrl"
        | "iconMode"
        | "autoIcon"
        | "imageUrl"
        | "isHighlighted"
        | "isActive"
        | "scheduleStart"
        | "scheduleEnd"
        | "ctaScheduleStart"
        | "ctaScheduleEnd"
        | "ctaConfig"
        | "cardStyle"
        | "sectionId"
        | "popupText"
        | "ctaLabel"
        | "popupFooterSource"
        | "popupFooterText"
        | "redirectSlug"
        | "vcardConfig"
        | "calendarConfig"
        | "guardianFallback"
      >
    >,
): Promise<LinkRow> {
  const targetPageId = data.pageId ?? (await getDefaultPage()).id;
  const maxOrder = await db
    .select({ m: sql<number>`max(${blocks.orderIndex})` })
    .from(blocks)
    .where(and(eq(blocks.pageId, targetPageId), inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES])));
  const nextOrder = (maxOrder[0]?.m ?? -1) + 1;

  const kind = data.type ?? "url";
  const created = await db
    .insert(blocks)
    .values({
      pageId: targetPageId,
      type: blockTypeForLinkKind(kind),
      contentJson: linkInsertToContent(data as unknown as Record<string, unknown>),
      sectionId: data.sectionId ?? null,
      orderIndex: nextOrder,
      zone: "flow",
      isActive: data.isActive ?? true,
      scheduleStart: data.scheduleStart ?? null,
      scheduleEnd: data.scheduleEnd ?? null,
      redirectSlug: data.redirectSlug ?? null,
      guardianFallback: data.guardianFallback ?? false,
    })
    .returning();
  // Register the new link's button slugs in the /go map (migration 0049).
  await syncCtaSlugMap(created[0].id, data.ctaConfig ?? null);
  return projectBlockToLinkRow(created[0]);
}

export async function updateLink(
  id: number,
  data: Partial<
    Pick<
      LinkRow,
      | "title"
      | "url"
      | "type"
      | "description"
      | "icon"
      | "iconUrl"
      | "customIconUrl"
      | "iconMode"
      | "autoIcon"
      | "imageUrl"
      | "isHighlighted"
      | "isActive"
      | "scheduleStart"
      | "scheduleEnd"
      | "ctaScheduleStart"
      | "ctaScheduleEnd"
      | "ctaConfig"
      | "cardStyle"
      | "sectionId"
      | "popupText"
      | "ctaLabel"
      | "popupFooterSource"
      | "popupFooterText"
      | "redirectSlug"
      | "abConfig"
      | "vcardConfig"
      | "guardianFallback"
    >
  >,
): Promise<void> {
  // Single transaction: the block update and the /go slug-map sync commit or
  // roll back together (migration 0049). If the UNIQUE backstop on
  // cta_slug_map.slug fires (a concurrent save claimed the same slug between
  // the caller's pre-check and this write), the update rolls back too
  // and the error surfaces to the caller like any other failure.
  await db.transaction(async (tx) => {
    // Family guard: since 0061 non-link blocks (forms, section headers) share
    // the id space — an id that is not a link-family block must stay a silent
    // no-op, exactly like a missing links row was pre-blocks.
    const existing = await tx
      .select({ contentJson: blocks.contentJson })
      .from(blocks)
      .where(
        and(
          eq(blocks.id, id),
          inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
        ),
      )
      .limit(1);
    if (!existing[0]) return;
    const { columns, content, kind } = splitLinkPayload(data as unknown as Record<string, unknown>);
    await tx
      .update(blocks)
      .set({
        ...columns,
        contentJson: mergeContentJson(existing[0].contentJson, content),
        ...(kind !== null ? { type: blockTypeForLinkKind(kind) } : {}),
      })
      .where(
        and(
          eq(blocks.id, id),
          inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
        ),
      );
    // /go slug-map sync, atomic with the update (migration 0049). Only
    // ctaConfig write paths carry the key; A/B and activation toggles skip.
    if (data.ctaConfig !== undefined) {
      await syncCtaSlugMapTx(tx, id, data.ctaConfig ?? null);
    }
  });
}

/**
 * Guardian state write (v1.7) — used ONLY by the guardian engine, never the
 * user-facing updateLink action, so a link edit can never clobber health
 * facts (or vice versa). Omitted keys stay untouched.
 */
export async function updateLinkGuardianState(
  id: number,
  data: {
    healthStatus?: LinkRow["healthStatus"];
    healthCheckedAt?: LinkRow["healthCheckedAt"];
    healthChanged?: LinkRow["healthChanged"];
    guardianSnapshot?: LinkRow["guardianSnapshot"];
    guardianPrevSnapshot?: LinkRow["guardianPrevSnapshot"];
    certExpiresAt?: LinkRow["certExpiresAt"];
  },
): Promise<void> {
  await db
    .update(blocks)
    .set({
      ...(data.healthStatus !== undefined ? { healthStatus: data.healthStatus } : {}),
      ...(data.healthCheckedAt !== undefined
        ? { healthCheckedAt: data.healthCheckedAt }
        : {}),
      ...(data.healthChanged !== undefined ? { healthChanged: data.healthChanged } : {}),
      ...(data.guardianSnapshot !== undefined
        ? { guardianSnapshot: data.guardianSnapshot }
        : {}),
      ...(data.guardianPrevSnapshot !== undefined
        ? { guardianPrevSnapshot: data.guardianPrevSnapshot }
        : {}),
      ...(data.certExpiresAt !== undefined ? { certExpiresAt: data.certExpiresAt } : {}),
    })
    .where(
      and(eq(blocks.id, id), inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES])),
    );
}

export async function deleteLink(id: number): Promise<void> {
  // Family guard: non-link blocks (forms, section headers) share the id
  // space since 0061 — deleting a link may never strip a form's placement
  // block or a section's header. Unknown/linkless ids are a silent no-op,
  // same as pre-blocks. Dependents are removed explicitly (the clicks/
  // tags/slug-map deletes double as cleanup for orphan rows on pre-FK
  // databases; on rebuilt schemas the blocks FK cascade would cover them).
  const target = await db
    .select({ id: blocks.id })
    .from(blocks)
    .where(
      and(eq(blocks.id, id), inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES])),
    )
    .limit(1);
  if (!target[0]) return;
  db.transaction((tx) => {
    tx.delete(analyticsClicks).where(eq(analyticsClicks.linkId, id)).run();
    tx.delete(linkTags).where(eq(linkTags.linkId, id)).run();
    tx.delete(ctaSlugMap).where(eq(ctaSlugMap.linkId, id)).run();
    tx.delete(blocks).where(eq(blocks.id, id)).run();
  });
}

export async function reorderLinks(orderedIds: number[]): Promise<void> {
  if (orderedIds.length === 0) return;
  // Batch all updates in a single transaction so reorder is atomic and fast.
  // Family guard keeps stray non-link ids from being repositioned.
  db.transaction((tx) => {
    for (let i = 0; i < orderedIds.length; i++) {
      tx.update(blocks)
        .set({ orderIndex: i })
        .where(
          and(
            eq(blocks.id, orderedIds[i]),
            inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
          ),
        )
        .run();
    }
  });
}

// ─── Link sections ────────────────────────────────────────────────────────────

export type LinkSectionRow = typeof linkSections.$inferSelect;

/** The page a section belongs to (null when the section doesn't exist). */
export async function getSectionPageId(sectionId: number): Promise<number | null> {
  const rows = await db
    .select({ pageId: linkSections.pageId })
    .from(linkSections)
    .where(eq(linkSections.id, sectionId))
    .limit(1);
  return rows[0]?.pageId ?? null;
}

export async function getSectionsByPage(pageId: number): Promise<LinkSectionRow[]> {
  return db
    .select()
    .from(linkSections)
    .where(eq(linkSections.pageId, pageId))
    .orderBy(asc(linkSections.orderIndex), asc(linkSections.id));
}

/**
 * #4 E.7 — every section across pages, in stable display order
 * (pageId, orderIndex, id) so the API list and admin view agree.
 */
export async function getAllSections(): Promise<LinkSectionRow[]> {
  return db
    .select()
    .from(linkSections)
    .orderBy(
      asc(linkSections.pageId),
      asc(linkSections.orderIndex),
      asc(linkSections.id),
    );
}

/** #4 E.7 — single-section lookup for API 404s. */
export async function getSectionById(id: number): Promise<LinkSectionRow | null> {
  const rows = await db
    .select()
    .from(linkSections)
    .where(eq(linkSections.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function createSection(
  data: Pick<typeof linkSections.$inferInsert, "pageId" | "title"> &
    Partial<Pick<typeof linkSections.$inferInsert, "icon">>,
): Promise<LinkSectionRow> {
  const maxOrder = await db
    .select({ m: sql<number>`max(${linkSections.orderIndex})` })
    .from(linkSections)
    .where(eq(linkSections.pageId, data.pageId));
  const nextOrder = (maxOrder[0]?.m ?? -1) + 1;

  const created = await db
    .insert(linkSections)
    .values({
      pageId: data.pageId,
      title: data.title,
      icon: data.icon ?? null,
      orderIndex: nextOrder,
    })
    .returning();
  // The section's header block (block system foundation): order_index -1
  // inside its own section, exactly what the public adapter synthesizes
  // today. The link_sections row stays canonical for title/icon/order.
  // One transaction: a section can never exist without its header block.
  db.transaction((tx) => {
    tx.insert(blocks)
      .values({
        pageId: created[0].pageId,
        type: "section_header",
        contentJson: null,
        sectionId: created[0].id,
        orderIndex: -1,
        zone: "flow",
        isActive: true,
      })
      .run();
  });
  return created[0];
}

export async function updateSection(
  id: number,
  data: Partial<Pick<LinkSectionRow, "title" | "icon" | "orderIndex">>,
): Promise<void> {
  await db.update(linkSections).set(data).where(eq(linkSections.id, id));
}

/**
 * Delete a section. Its links fall back to uncategorized (sectionId → NULL)
 * — they are never lost. Links are nulled explicitly because SQLite does not
 * enforce foreign keys unless PRAGMA foreign_keys=ON.
 */
export async function deleteSection(id: number): Promise<void> {
  db.transaction((tx) => {
    // Link-family blocks fall back to uncategorized (sectionId -> NULL) —
    // they are never lost. The section's HEADER block is removed with the
    // section (the header IS the section's block row). Both explicit:
    // SQLite does not enforce FKs unless PRAGMA foreign_keys=ON.
    tx.update(blocks)
      .set({ sectionId: null })
      .where(and(eq(blocks.sectionId, id), not(eq(blocks.type, "section_header"))))
      .run();
    tx.delete(blocks)
      .where(and(eq(blocks.sectionId, id), eq(blocks.type, "section_header")))
      .run();
    tx.delete(linkSections).where(eq(linkSections.id, id)).run();
  });
}

export async function reorderSections(orderedIds: number[]): Promise<void> {
  if (orderedIds.length === 0) return;
  db.transaction((tx) => {
    for (let i = 0; i < orderedIds.length; i++) {
      tx.update(linkSections)
        .set({ orderIndex: i })
        .where(eq(linkSections.id, orderedIds[i]))
        .run();
    }
  });
}

/**
 * Full content reorder for the links manager: persists link order within
 * every group and section order, in one transaction.
 *
 * @param linkOrder  Flat array of {id, sectionId} in visual order — the
 *                   orderIndex is derived from position, sectionId from the
 *                   group the link was dropped into.
 * @param sectionOrder Section ids in visual order.
 */
export async function reorderPageContent(
  linkOrder: Array<{ id: number; sectionId: number | null }>,
  sectionOrder: number[],
): Promise<void> {
  if (linkOrder.length === 0 && sectionOrder.length === 0) return;
  db.transaction((tx) => {
    for (let i = 0; i < sectionOrder.length; i++) {
      tx.update(linkSections)
        .set({ orderIndex: i })
        .where(eq(linkSections.id, sectionOrder[i]))
        .run();
    }
    for (let i = 0; i < linkOrder.length; i++) {
      tx.update(blocks)
        .set({ orderIndex: i, sectionId: linkOrder[i].sectionId })
        .where(
          and(
            eq(blocks.id, linkOrder[i].id),
            inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]),
          ),
        )
        .run();
    }
  });
}

// ─── Themes ───────────────────────────────────────────────────────────────────

export async function getActiveTheme(): Promise<ThemeRow | null> {
  // Ensure presets exist before querying. This was previously an inline
  // fallback that seeded a SINGLE Aurora theme, which prevented
  // seedThemesIfEmpty() from ever running (it saw count > 0 and bailed).
  // The public page calls getActiveTheme() before the admin theme page is
  // visited, so this must be the single source of truth for seeding.
  await seedThemesIfEmpty();
  // Newer presets also reach installs seeded by older versions.
  await backfillPresets();

  const rows = await db.select().from(themes).where(eq(themes.isActive, true)).limit(1);
  if (rows[0]) return rows[0];

  // No active theme — activate the first preset.
  const any = await db.select().from(themes).orderBy(asc(themes.id)).limit(1);
  if (any[0]) {
    await db.update(themes).set({ isActive: true }).where(eq(themes.id, any[0].id));
    return { ...any[0], isActive: true };
  }

  return null;
}

export async function getActiveThemeData(): Promise<ThemeRow | null> {
  return getActiveTheme();
}

export async function getAllThemes(): Promise<ThemeRow[]> {
  return db.select().from(themes).orderBy(asc(themes.id));
}

export async function getThemeById(id: number): Promise<ThemeRow | null> {
  const rows = await db.select().from(themes).where(eq(themes.id, id)).limit(1);
  return rows[0] ?? null;
}

/** Pages rendering the given theme: pages with themeId set, plus every page when the theme is globally active. */
export async function getPagesUsingTheme(themeId: number): Promise<{ id: number; slug: string }[]> {
  const [active] = await db
    .select({ id: themes.id })
    .from(themes)
    .where(eq(themes.isActive, true))
    .limit(1);
  // Globally active theme renders on every page without its own themeId.
  if (active?.id === themeId) {
    return db.select({ id: pages.id, slug: pages.slug }).from(pages);
  }
  return db
    .select({ id: pages.id, slug: pages.slug })
    .from(pages)
    .where(eq(pages.themeId, themeId));
}

export async function setActiveTheme(id: number): Promise<void> {
  // Single transaction: deactivate all, then activate the target. If the
  // process crashes between them, the whole operation rolls back.
  db.transaction((tx) => {
    tx.update(themes).set({ isActive: false }).run();
    tx.update(themes).set({ isActive: true }).where(eq(themes.id, id)).run();
  });
}

export async function updateTheme(
  id: number,
  data: Partial<Omit<ThemeRow, "id" | "isActive" | "isPreset">>,
): Promise<void> {
  await db.update(themes).set(data).where(eq(themes.id, id));
}

/**
 * Duplicate a theme (preset or custom) as a new inactive custom theme.
 * Used by "Save as new" / "Duplicate" in the customizer so users can
 * clone a preset and modify the copy without touching the original.
 */
export async function duplicateTheme(id: number, newName: string): Promise<ThemeRow> {
  const rows = await db.select().from(themes).where(eq(themes.id, id)).limit(1);
  const source = rows[0];
  if (!source) throw new Error("Theme not found");

  const { id: _id, isActive: _isActive, ...rest } = source;
  void _id;
  void _isActive;

  const inserted = await db
    .insert(themes)
    .values({
      ...rest,
      name: newName,
      isActive: false,
      isPreset: false,
    })
    .returning();

  return inserted[0];
}

/** Check whether a theme with the given name already exists (exact match, case-sensitive). */
export async function themeNameExists(name: string): Promise<boolean> {
  const rows = await db
    .select({ id: themes.id })
    .from(themes)
    .where(eq(themes.name, name.trim()))
    .limit(1);
  return rows.length > 0;
}

/** Delete a theme by id. Presets cannot be deleted. */
export async function deleteTheme(id: number): Promise<void> {
  const row = await getThemeById(id);
  if (row?.isPreset) throw new Error("Built-in preset themes cannot be deleted");
  await db.transaction((tx) => {
    // Release any pages still pinned to this theme so no dangling themeId
    // survives; those pages fall back to the globally active theme.
    tx.update(pages).set({ themeId: null }).where(eq(pages.themeId, id)).run();
    tx.delete(themes).where(eq(themes.id, id)).run();
  });
}

/** Seed a set of attractive preset themes if the table is empty. */
export async function seedThemesIfEmpty(): Promise<void> {
  const count = await db.select({ c: sql<number>`count(*)` }).from(themes);
  if ((count[0]?.c ?? 0) > 0) return;

  await db.insert(themes).values(PRESETS);
}

/**
 * Insert built-in presets that are missing from an existing install (matched
 * by name, isPreset rows only). Runs alongside seedThemesIfEmpty so a new
 * release's presets reach databases seeded by older versions without a SQL
 * migration. Never touches existing rows — user edits are safe.
 */
export async function backfillPresets(): Promise<void> {
  const rows = await db
    .select({ name: themes.name })
    .from(themes)
    .where(eq(themes.isPreset, true));
  const existing = new Set(rows.map((r) => r.name));
  const missing = PRESETS.filter((p) => !existing.has(p.name));
  if (missing.length === 0) return;

  await db.insert(themes).values(missing);
}

// ─── Custom fonts (#82) ───────────────────────────────────────────────────────

export type CustomFontRow = typeof customFonts.$inferSelect;

export async function getAllCustomFonts(): Promise<CustomFontRow[]> {
  return db.select().from(customFonts).orderBy(asc(customFonts.id));
}

export async function getCustomFontById(id: number): Promise<CustomFontRow | null> {
  const rows = await db.select().from(customFonts).where(eq(customFonts.id, id)).limit(1);
  return rows[0] ?? null;
}

/** Font lookup map for the theme resolver ("custom:<id>" → family). */
export async function getCustomFontLookup(): Promise<Map<number, { family: string }>> {
  const rows = await db
    .select({ id: customFonts.id, family: customFonts.family })
    .from(customFonts);
  return new Map(rows.map((r) => [r.id, { family: r.family }]));
}

/**
 * Themes currently referencing a custom font via fontFamily or
 * cardFontFamily = "custom:<id>" (site font refs, card font refs, or both).
 */
export async function getThemesUsingCustomFont(
  fontId: number,
): Promise<Array<{ id: number; name: string }>> {
  const ref = `custom:${fontId}`;
  return db
    .select({ id: themes.id, name: themes.name })
    .from(themes)
    .where(or(eq(themes.fontFamily, ref), eq(themes.cardFontFamily, ref)));
}

export async function insertCustomFont(
  data: typeof customFonts.$inferInsert,
): Promise<CustomFontRow> {
  const inserted = await db.insert(customFonts).values(data).returning();
  return inserted[0];
}

/** Fill in the family name once the row id is known ("LB Custom 12"). */
export async function updateCustomFontFamily(id: number, family: string): Promise<void> {
  await db.update(customFonts).set({ family }).where(eq(customFonts.id, id));
}

/**
 * Delete a custom font row and reset every theme that referenced it back to
 * the default bundled font (inter). One transaction: no theme can keep a
 * dangling "custom:<id>" reference. Returns the affected theme names.
 */
export async function deleteCustomFont(
  fontId: number,
): Promise<{ affectedThemes: string[] }> {
  const affected = await getThemesUsingCustomFont(fontId);
  const ref = `custom:${fontId}`;
  db.transaction((tx) => {
    // Site font refs reset to Inter (the default); card font refs reset
    // to "" (cards inherit the site font again). A theme with the deleted
    // font in both columns gets each reset independently.
    tx.update(themes)
      .set({ fontFamily: "inter" })
      .where(eq(themes.fontFamily, ref))
      .run();
    tx.update(themes)
      .set({ cardFontFamily: "" })
      .where(eq(themes.cardFontFamily, ref))
      .run();
    tx.delete(customFonts).where(eq(customFonts.id, fontId)).run();
  });
  return { affectedThemes: affected.map((t) => t.name) };
}

// ─── Settings ─────────────────────────────────────────────────────────────────

export async function getSettings(): Promise<Record<string, string>> {
  const rows = await db.select().from(settings);
  const out: Record<string, string> = {};
  for (const row of rows) out[row.key] = row.value;
  return out;
}

export async function getSetting(key: string): Promise<string | null> {
  const rows = await db.select().from(settings).where(eq(settings.key, key)).limit(1);
  return rows[0]?.value ?? null;
}

export async function updateSetting(key: string, value: string): Promise<void> {
  const existing = await db.select().from(settings).where(eq(settings.key, key)).limit(1);
  if (existing[0]) {
    await db.update(settings).set({ value }).where(eq(settings.key, key));
  } else {
    await db.insert(settings).values({ key, value });
  }
}

/** Remove a settings KV row entirely (e.g. revoking an API key — a stale
 *  empty-string row would keep dead keys visible to getSettings dumps). */
export async function deleteSetting(key: string): Promise<void> {
  await db.delete(settings).where(eq(settings.key, key));
}

// ─── Users ────────────────────────────────────────────────────────────────────

export async function getUserCount(): Promise<number> {
  const rows = await db.select({ c: sql<number>`count(*)` }).from(users);
  return rows[0]?.c ?? 0;
}

export async function getUserByUsername(username: string): Promise<UserRow | null> {
  const rows = await db.select().from(users).where(eq(users.username, username)).limit(1);
  return rows[0] ?? null;
}

export async function createUser(
  username: string,
  passwordHash: string,
  opts: { role?: "admin" | "owner"; roleId?: number } = {},
): Promise<UserRow> {
  const created = await db
    .insert(users)
    .values({
      username,
      passwordHash,
      role: opts.role ?? "owner",
      // Role ROW reference (#124 2B); NULL maps through the legacy text role.
      roleId: opts.roleId ?? null,
    })
    .returning();
  return created[0];
}

/**
 * Create the first user atomically. The getUserCount() pre-check in the
 * setup routes is TOCTOU — two concurrent POSTs on a fresh instance could
 * both pass it and mint two admin rows. The count re-check lives inside
 * the same transaction as the insert, so exactly one caller wins. Returns
 * null when a user already exists.
 */
export function createFirstUser(
  username: string,
  passwordHash: string,
): UserRow | null {
  return db.transaction((tx) => {
    const rows = tx.select({ c: sql<number>`count(*)` }).from(users).all();
    if ((rows[0]?.c ?? 0) > 0) return null;
    // #124: the bootstrap user is the instance's first ADMIN. The wizard's
    // register action passes role:'admin' explicitly; this API-setup path
    // must agree, or API-installed instances boot an 'owner' that cannot
    // administer anything (caught by live E2E).
    return tx.insert(users).values({ username, passwordHash, role: "admin" }).returning().all()[0];
  });
}

export async function updateUserPassword(
  userId: number,
  passwordHash: string,
): Promise<void> {
  await db.update(users).set({ passwordHash }).where(eq(users.id, userId));
}

// #5 TOTP 2FA — user-scoped accessors. The secret is stored ENCRYPTED; these
// functions are transport only — encrypt/decrypt happens in two-factor actions.

export async function getUserById(userId: number): Promise<UserRow | null> {
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return rows[0] ?? null;
}

export async function setUserTotp(
  userId: number,
  fields: { totpSecret: string | null; totpEnabled: boolean; recoveryCodes: string | null },
): Promise<void> {
  await db.update(users).set(fields).where(eq(users.id, userId));
}

// ─── Accounts (#124 multi-user) ──────────────────────────────────────────────
/** All accounts, oldest first (bootstrap admin is id 1 and stays first). */
export async function listUsers(): Promise<UserRow[]> {
  return db.select().from(users).orderBy(asc(users.id));
}

/**
 * Accounts joined with the page each one owns, for the /accounts admin list.
 * One LEFT JOIN, so it stays a single query regardless of account count (no
 * N+1). `pageSlug` is null when the account owns no page yet.
 *
 * Deliberately narrow: this row type never carries `passwordHash`,
 * `totpSecret` or `recoveryCodes`, so those can't leak to the client by
 * accident (defense in depth on top of `publicAccount`).
 */
export type AccountSummaryRow = Pick<
  UserRow,
  "id" | "username" | "role" | "status" | "createdAt" | "lastLoginAt"
> & { roleId: number | null; roleName: string | null; pageSlug: string | null };

export async function listAccountSummaries(): Promise<AccountSummaryRow[]> {
  // One row per ACCOUNT. The pages join used to be a plain LEFT JOIN, which
  // multiplied a user across every page they own (admin owning 3 pages came
  // out as 3 rows with the same user id — duplicate React keys "1" and the
  // account listed three times). The page slug now comes from a correlated
  // subquery pinned to the account's primary page (default first, then
  // alphabetical), so the row count is exactly the account count.
  return db
    .select({
      id: users.id,
      username: users.username,
      role: users.role,
      roleId: users.roleId,
      roleName: roles.name,
      status: users.status,
      createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt,
      pageSlug: sql<
        string | null
      >`(select p.slug from pages p where p.user_id = ${users.id} order by p.is_default desc, p.slug asc limit 1)`,
    })
    .from(users)
    .leftJoin(roles, eq(users.roleId, roles.id))
    .orderBy(asc(users.id));
}

export async function updateUserStatus(userId: number, status: "active" | "disabled"): Promise<void> {
  await db.update(users).set({ status }).where(eq(users.id, userId));
}

// ─── Customizable roles (#124 2B) ─────────────────────────────────────────────

export type RoleRow = typeof roles.$inferSelect;

export async function listRoles(): Promise<RoleRow[]> {
  return db.select().from(roles).orderBy(desc(roles.isBuiltin), asc(roles.id));
}

export async function getRoleById(roleId: number): Promise<RoleRow | null> {
  const rows = await db.select().from(roles).where(eq(roles.id, roleId)).limit(1);
  return rows[0] ?? null;
}

export async function getRoleByName(name: string): Promise<RoleRow | null> {
  const rows = await db.select().from(roles).where(eq(roles.name, name)).limit(1);
  return rows[0] ?? null;
}

export async function createRole(input: {
  name: string;
  pagesLimit: number | null;
  pagesVisibility: string;
  canManageAccounts: boolean;
  canManageInstance: boolean;
  idleMinutes?: number | null;
  maxHours?: number | null;
}): Promise<RoleRow> {
  const created = await db.insert(roles).values(input).returning();
  return created[0];
}

export async function updateRole(
  roleId: number,
  patch: Partial<{ name: string; pagesLimit: number | null; pagesVisibility: string; canManageAccounts: boolean; canManageInstance: boolean; idleMinutes: number | null; maxHours: number | null }>,
): Promise<void> {
  await db.update(roles).set(patch).where(eq(roles.id, roleId));
}

export async function deleteRole(roleId: number): Promise<void> {
  await db.delete(roles).where(eq(roles.id, roleId));
}

export async function countUsersWithRole(roleId: number): Promise<number> {
  const rows = await db.select({ c: sql<number>`count(*)` }).from(users).where(eq(users.roleId, roleId));
  return rows[0]?.c ?? 0;
}

/** Move every user of one role to another (role-delete reassignment). */
export async function moveUsersToRole(fromRoleId: number, toRoleId: number): Promise<void> {
  await db.update(users).set({ roleId: toRoleId }).where(eq(users.roleId, fromRoleId));
}

/**
 * Resolve a user's capabilities from the role ROW (source of truth), mapping
 * a NULL/missing row through the legacy text role. One query; the collapse
 * rules live in the pure resolver (ownership.ts).
 */
export async function getCapabilitiesForUser(
  userId: number,
): Promise<{ roleText: string | null; caps: RoleCapabilities }> {
  const rows = await db
    .select({ roleText: users.role, roleRow: roles })
    .from(users)
    .leftJoin(roles, eq(users.roleId, roles.id))
    .where(eq(users.id, userId))
    .limit(1);
  const row = rows[0];
  return {
    roleText: row?.roleText ?? null,
    caps: resolveCapabilities(row?.roleText ?? null, row?.roleRow ?? null),
  };
}

/**
 * Every account that holds BOTH manageAccounts AND manageInstance — the
 * instance-admin set the last-admin invariant counts. Legacy text admins
 * (role_id NULL) count too, so pre-2B bootstrapped admins are never lost.
 */
export async function listInstanceAdminIds(): Promise<number[]> {
  const rows = await db
    .select({ id: users.id, roleText: users.role, roleRow: roles })
    .from(users)
    .leftJoin(roles, eq(users.roleId, roles.id));
  return rows
    .filter((r) => {
      const caps = resolveCapabilities(r.roleText, r.roleRow);
      return caps.manageAccounts && caps.manageInstance;
    })
    .map((r) => r.id);
}

/** How many pages a user currently owns (pagesLimit enforcement). */
export async function countPagesByOwner(userId: number): Promise<number> {
  const rows = await db.select({ c: sql<number>`count(*)` }).from(pages).where(eq(pages.userId, userId));
  return rows[0]?.c ?? 0;
}

// ─── OIDC SSO (#124 Phase 3) ──────────────────────────────────────────────────

export type OidcStateRow = typeof oidcStates.$inferSelect;
export type OidcIdentityRow = typeof oidcIdentities.$inferSelect;

/** Persist one in-flight login attempt. Consumed exactly once, or expires.
 *  Lazily clears expired rows so the table cannot grow unbounded.
 *  flowNonce (GHSA-5gx8-3hch-6m2f fix): must match the httpOnly flow cookie
 *  presented by the same browser that started the flow. */
export async function createOidcState(input: {
  state: string;
  codeVerifier: string;
  redirectTo: string;
  flowNonce: string;
  expiresAt: string;
}): Promise<void> {
  await db.delete(oidcStates).where(lt(oidcStates.expiresAt, new Date().toISOString()));
  await db.insert(oidcStates).values(input);
}

/**
 * Single-use consume: the row is deleted in the same statement that returns
 * it, so a replayed state finds nothing. Returns null when the state is
 * unknown. Expiry is checked by the caller against expires_at.
 */
export async function consumeOidcState(state: string): Promise<OidcStateRow | null> {
  const rows = await db.delete(oidcStates).where(eq(oidcStates.state, state)).returning();
  return rows[0] ?? null;
}

/** The local user an (issuer, subject) identity maps to, or null. */
export async function findUserIdByOidcIdentity(
  issuer: string,
  subject: string,
): Promise<OidcIdentityRow | null> {
  const rows = await db
    .select()
    .from(oidcIdentities)
    .where(and(eq(oidcIdentities.issuer, issuer), eq(oidcIdentities.subject, subject)))
    .limit(1);
  return rows[0] ?? null;
}

/** Link an OIDC identity to a local account (login binding or account linking). */
export async function linkOidcIdentity(input: {
  userId: number;
  issuer: string;
  subject: string;
  preferredUsername: string | null;
}): Promise<void> {
  await db.insert(oidcIdentities).values({
    userId: input.userId,
    issuer: input.issuer,
    subject: input.subject,
    preferredUsername: input.preferredUsername,
  });
}

/** Drop an identity link (profile surface → "Single sign-on" card). */
export async function unlinkOidcIdentity(issuer: string, subject: string): Promise<void> {
  await db
    .delete(oidcIdentities)
    .where(and(eq(oidcIdentities.issuer, issuer), eq(oidcIdentities.subject, subject)));
}

/** Linked OIDC identities for a user (profile surface → "Single sign-on" card). */
export async function getOidcIdentitiesForUser(userId: number): Promise<OidcIdentityRow[]> {
  return db
    .select()
    .from(oidcIdentities)
    .where(eq(oidcIdentities.userId, userId))
    .orderBy(oidcIdentities.createdAt);
}

// ─── OIDC instance configuration (settings KV; secret stays env-only) ─────────

export interface OidcInstanceConfig {
  /** Configured AND structurally valid → SSO button renders. */
  issuer: string;
  clientId: string;
  jit: boolean;
  /** 'optional' (default) keeps the password form; 'replaces_local' hides it. */
  mode: "optional" | "replaces_local";
}

export async function getOidcConfig(): Promise<OidcInstanceConfig | null> {
  const [issuer, clientId, jit, mode] = await Promise.all([
    getSetting("oidcIssuer"),
    getSetting("oidcClientId"),
    getSetting("oidcJit"),
    getSetting("oidcMode"),
  ]);
  if (!issuer || !clientId) return null;
  return {
    issuer,
    clientId,
    jit: jit !== "off", // default on per the issue
    mode: mode === "replaces_local" ? "replaces_local" : "optional",
  };
}

export async function getOidcSettingsRaw(): Promise<{
  issuer: string | null;
  clientId: string | null;
  jit: string | null;
  mode: string | null;
  defaultRoleId: string | null;
  groupClaim: string | null;
  noGroupMatch: string | null;
  groupRoleMap: string | null;
  claimUsername: string | null;
  claimEmail: string | null;
  claimName: string | null;
  claimFallback: string | null;
}> {
  const [issuer, clientId, jit, mode, defaultRoleId, groupClaim, noGroupMatch, groupRoleMap, claimUsername, claimEmail, claimName, claimFallback] =
    await Promise.all([
      getSetting("oidcIssuer"),
      getSetting("oidcClientId"),
      getSetting("oidcJit"),
      getSetting("oidcMode"),
      getSetting("oidcDefaultRoleId"),
      getSetting("oidcGroupClaim"),
      getSetting("oidcNoGroupMatch"),
      getSetting("oidcGroupRoleMap"),
      getSetting("oidcClaimUsername"),
      getSetting("oidcClaimEmail"),
      getSetting("oidcClaimName"),
      getSetting("oidcClaimFallback"),
    ]);
  return { issuer, clientId, jit, mode, defaultRoleId, groupClaim, noGroupMatch, groupRoleMap, claimUsername, claimEmail, claimName, claimFallback };
}

/** Parse the stored group→role rules JSON; garbage returns [] (mapping off). */
export function parseGroupRoleMap(raw: string | null): { group: string; roleId: number }[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: { group: string; roleId: number }[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const group = (entry as Record<string, unknown>).group;
      const roleId = (entry as Record<string, unknown>).roleId;
      if (typeof group !== "string" || group.trim() === "") continue;
      if (typeof roleId !== "number" || !Number.isInteger(roleId) || roleId <= 0) continue;
      out.push({ group: group.trim(), roleId });
    }
    return out;
  } catch {
    return [];
  }
}

export async function updateUserRole(userId: number, role: "admin" | "owner"): Promise<void> {
  await db.update(users).set({ role }).where(eq(users.id, userId));
}

/** #124 2B: assign a role ROW to a user (the capability source of truth). */
export async function updateUserRoleById(userId: number, roleId: number | null): Promise<void> {
  await db.update(users).set({ roleId }).where(eq(users.id, userId));
}

/** Stamp last_login_at on a successful sign-in (local or OIDC). */
export async function touchLastLogin(userId: number): Promise<void> {
  await db.update(users).set({ lastLoginAt: sql`(datetime('now'))` }).where(eq(users.id, userId));
}

/**
 * Session lifetime sources for one user (#124 follow-up): the raw three
 * layers (user override → role → global KV) for resolveSessionLimits().
 * One query for the user+role, two for the KV pair.
 */
export async function getSessionLimitSources(userId: number): Promise<{
  userIdleMinutes: number | null;
  userMaxHours: number | null;
  roleIdleMinutes: number | null;
  roleMaxHours: number | null;
  globalIdleMinutes: number | null;
  globalMaxHours: number | null;
}> {
  const [user] = await db
    .select({
      idleMinutes: users.idleMinutes,
      maxHours: users.maxHours,
      roleIdle: roles.idleMinutes,
      roleMax: roles.maxHours,
    })
    .from(users)
    .leftJoin(roles, eq(users.roleId, roles.id))
    .where(eq(users.id, userId))
    .limit(1);
  const [globalIdle, globalMax] = await Promise.all([
    getSetting("sessionIdleMinutes"),
    getSetting("sessionMaxHours"),
  ]);
  return {
    userIdleMinutes: user?.idleMinutes ?? null,
    userMaxHours: user?.maxHours ?? null,
    roleIdleMinutes: user?.roleIdle ?? null,
    roleMaxHours: user?.roleMax ?? null,
    globalIdleMinutes: globalIdle != null ? Number(globalIdle) : null,
    globalMaxHours: globalMax != null ? Number(globalMax) : null,
  };
}

/** Action-based idle clock: refreshed (throttled by the caller) on admin ACTIONS. */
export async function touchUserLastSeen(userId: number): Promise<void> {
  await db.update(users).set({ lastSeenAt: sql`(datetime('now'))` }).where(eq(users.id, userId));
}

/** Per-user session override (null = inherit role/global). */
export async function setUserSessionOverride(
  userId: number,
  idleMinutes: number | null,
  maxHours: number | null,
): Promise<void> {
  await db.update(users).set({ idleMinutes, maxHours }).where(eq(users.id, userId));
}

/**
 * Delete an account. The account's page is NOT deleted (content is preserved);
 * the caller decides whether to release the slug (set to a tombstone) or leave
 * it owned by nobody (userId NULL). Returns the number of rows deleted.
 */
export async function deleteUser(userId: number): Promise<number> {
  const res = await db.delete(users).where(eq(users.id, userId)).returning({ id: users.id });
  return res.length;
}

/** Reassign a page's owner (used when creating an account's page / relinking). */
export async function setPageOwner(pageId: number, userId: number | null): Promise<void> {
  await db.update(pages).set({ userId }).where(eq(pages.id, pageId));
}

/** The page owned by a given user, if any. */
export async function getPageByOwner(userId: number): Promise<PageRow | null> {
  const rows = await db.select().from(pages).where(eq(pages.userId, userId)).limit(1);
  return rows[0] ?? null;
}

// ─── Analytics ────────────────────────────────────────────────────────────────

/** Default analytics retention window in days, used when no setting is stored
 *  (#77). An explicit `0` from the operator means keep forever and IS
 *  respected — only a missing (or non-numeric) setting falls back to this. */
export const DEFAULT_ANALYTICS_RETENTION_DAYS = 90;

/** Resolve the effective analytics retention in days: the stored setting when
 *  it's a valid non-negative integer, otherwise the default. Every reader
 *  (pruner, settings UI, privacy policy) goes through this so they can never
 *  disagree about what "unlimited" means. */
export async function getAnalyticsRetentionDays(): Promise<number> {
  const raw = await getSetting("analyticsRetentionDays");
  if (raw === null) return DEFAULT_ANALYTICS_RETENTION_DAYS;
  return /^\d+$/.test(raw) ? Number(raw) : DEFAULT_ANALYTICS_RETENTION_DAYS;
}

// Cached retention window so we don't read settings on every pageview.
let retentionCache: { days: number; at: number } = { days: -1, at: 0 };

/** Opportunistically prune analytics older than the configured retention
 *  window (settings key `analyticsRetentionDays`). Reads the setting at most
 *  once per minute; a no-op when retention is set to 0 (keep forever). */
async function pruneAnalyticsIfDue(): Promise<void> {
  const now = Date.now();
  if (now - retentionCache.at > 60_000) {
    retentionCache = { days: await getAnalyticsRetentionDays(), at: now };
  }
  const { days } = retentionCache;
  if (days <= 0) return;
  const cutoff = sql`datetime('now', ${`-${days} days`})`;
  db.delete(analyticsPageviews).where(lt(analyticsPageviews.createdAt, cutoff)).run();
  db.delete(analyticsClicks).where(lt(analyticsClicks.createdAt, cutoff)).run();
}

export async function recordPageview(
  visitorHash: string,
  referrer: string | null,
  deviceType: string | null,
  country: string | null,
  pageId?: number,
): Promise<void> {
  // Transaction so the analytics insert and the retention-proof views
  // counter can't drift apart if one fails (mirrors recordClick).
  db.transaction((tx) => {
    tx.insert(analyticsPageviews).values({
      visitorHash,
      referrer: referrer ?? null,
      deviceType: deviceType ?? null,
      country: country ?? null,
      pageId: pageId ?? null,
    }).run();
    // Social proof: pages.views_count is the retention-proof all-time
    // counter (the raw rows above are pruned after the retention window).
    if (pageId !== undefined) {
      tx.update(pages)
        .set({ viewsCount: sql`${pages.viewsCount} + 1` })
        .where(eq(pages.id, pageId))
        .run();
    }
  });
  await pruneAnalyticsIfDue();
  // #13: milestone webhooks — emit is throw-safe and delivery is
  // fire-and-forget, so the page render never waits on the network.
  if (pageId !== undefined) await emitPageMilestones(pageId);
  // #13: weekly digest gate — throttled, opt-in, no-op without subscribers.
  void maybeEmitWeeklyDigest();
}

export async function recordClick(
  linkId: number,
  visitorHash: string,
  referrer: string | null,
  eventType: "click" | "open" = "click",
  variant: "A" | "B" | null = null,
  ctaId: number | null = null,
): Promise<void> {
  // Wrap in a transaction so the analytics insert and the denormalized
  // clicksCount increment can't drift apart if one fails.
  db.transaction((tx) => {
    tx.insert(analyticsClicks).values({
      linkId,
      visitorHash,
      referrer: referrer ?? null,
      eventType,
      variant,
      ctaId,
    }).run();
    // Popup opens are analytics-only: the denormalized counter stays a pure
    // outbound-click count (#93) so the block row never inflates CTR.
    if (eventType === "click") {
      tx.update(blocks)
        .set({ clicksCount: sql`${blocks.clicksCount} + 1` })
        .where(eq(blocks.id, linkId))
        .run();
    }
  });
  // Same opportunistic prune as pageviews, so click-heavy pages (e.g. a page
  // embedded somewhere that skips the pageview beacon) don't retain forever.
  await pruneAnalyticsIfDue();
  // #13: milestone webhooks — emit is throw-safe, delivery fire-and-forget.
  const linkRows = await db
    .select({ pageId: blocks.pageId })
    .from(blocks)
    .where(eq(blocks.id, linkId))
    .limit(1);
  if (linkRows[0]) await emitPageMilestones(linkRows[0].pageId);
  // #13: weekly digest gate — throttled, opt-in, no-op without subscribers.
  void maybeEmitWeeklyDigest();
}

// AnalyticsRange is re-exported from the shared analytics-range module so there
// is a single source of truth for the type + sinceExpr logic.
export type { AnalyticsRange } from "@/lib/analytics-range";
import { sinceExpr, type AnalyticsRange } from "@/lib/analytics-range";

export interface BreakdownEntry {
  label: string;
  count: number;
}

export interface AnalyticsBreakdown {
  referrers: BreakdownEntry[];
  devices: BreakdownEntry[];
  countries: BreakdownEntry[];
}

export interface LinkStats {
  link: LinkRow;
  totalClicks: number;
  clicksPerDay: Array<{ date: string; clicks: number }>;
  topReferrers: BreakdownEntry[];
  /** #81: range-scoped per-variant click counts. NULL variant rows (links
   *  without a test, popup opens, pre-#81 history) are not represented. */
  variants: { a: number; b: number };
  /** Multi-CTA: range-scoped clicks per button id (label resolved from the
   *  current config), plus clicks that carry no button id. */
  ctaClicks: { id: number; label: string; slug: string | null; count: number }[];
  directClicks: number;
}

/** Number of day-buckets to render for a range. */
async function rangeDayCount(range: AnalyticsRange): Promise<number> {
  return range === "7d" ? 7 : range === "30d" ? 30 : 90;
}

/** `days` UTC date keys ending today, for zero-filling a chart series. */
function buildDaySeries(days: number): string[] {
  const out: string[] = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

export async function getDashboardStats(
  range: AnalyticsRange = "7d",
  pageId?: number,
): Promise<DashboardStats> {
  const since = sinceExpr(range);
  const seriesDates = buildDaySeries(await rangeDayCount(range));

  const pageFilter = pageId !== undefined ? eq(analyticsPageviews.pageId, pageId) : undefined;
  const clickPageFilter = pageId !== undefined
    ? sql`${analyticsClicks.linkId} IN (SELECT ${blocks.id} FROM ${blocks} WHERE ${blocks.pageId} = ${pageId} AND ${blocks.type} IN ('link', 'embed', 'divider', 'calendar'))`
    : undefined;
  // #93: dashboard click metrics count real outbound clicks only — popup
  // opens (event_type='open') must never inflate CTR or top-links.
  const clickOnly = eq(analyticsClicks.eventType, "click");

  const viewsQuery = pageFilter
    ? db.select({ c: sql<number>`count(*)` }).from(analyticsPageviews).where(and(gt(analyticsPageviews.createdAt, since), pageFilter))
    : db.select({ c: sql<number>`count(*)` }).from(analyticsPageviews).where(gt(analyticsPageviews.createdAt, since));
  const viewRows = await viewsQuery;
  const totalViews = viewRows[0]?.c ?? 0;

  const uniqueQuery = pageFilter
    ? db.select({ c: sql<number>`count(distinct ${analyticsPageviews.visitorHash})` }).from(analyticsPageviews).where(and(gt(analyticsPageviews.createdAt, since), pageFilter))
    : db.select({ c: sql<number>`count(distinct ${analyticsPageviews.visitorHash})` }).from(analyticsPageviews).where(gt(analyticsPageviews.createdAt, since));
  const uniqueRows = await uniqueQuery;
  const uniqueVisitors = uniqueRows[0]?.c ?? 0;

  const clickQuery = clickPageFilter
    ? db.select({ c: sql<number>`count(*)` }).from(analyticsClicks).where(and(gt(analyticsClicks.createdAt, since), clickOnly, clickPageFilter))
    : db.select({ c: sql<number>`count(*)` }).from(analyticsClicks).where(and(gt(analyticsClicks.createdAt, since), clickOnly));
  const clickRows = await clickQuery;
  const totalClicks = clickRows[0]?.c ?? 0;

  const topLinkQuery = pageId !== undefined
    ? db.select({
        id: analyticsClicks.linkId,
        title: sql<string>`coalesce(json_extract(${blocks.contentJson}, '$.title'), '')`,
        clicks: sql<number>`count(*)`,
      })
      .from(analyticsClicks)
      .innerJoin(blocks, eq(blocks.id, analyticsClicks.linkId))
      .where(and(gt(analyticsClicks.createdAt, since), clickOnly, eq(blocks.pageId, pageId)))
      .groupBy(analyticsClicks.linkId)
      .orderBy(desc(sql`count(*)`))
      .limit(5)
    : db.select({
        id: analyticsClicks.linkId,
        title: sql<string>`coalesce(json_extract(${blocks.contentJson}, '$.title'), '')`,
        clicks: sql<number>`count(*)`,
      })
      .from(analyticsClicks)
      .innerJoin(blocks, eq(blocks.id, analyticsClicks.linkId))
      .where(and(gt(analyticsClicks.createdAt, since), clickOnly))
      .groupBy(analyticsClicks.linkId)
      .orderBy(desc(sql`count(*)`))
      .limit(5);
  const topLinkRows = await topLinkQuery;
  const topLinks = topLinkRows.map((r) => ({
    id: r.id,
    title: r.title,
    clicks: Number(r.clicks),
  }));

  const viewsPerDayRows = pageFilter
    ? await db.select({
        date: sql<string>`date(${analyticsPageviews.createdAt})`,
        views: sql<number>`count(*)`,
      })
      .from(analyticsPageviews)
      .where(and(gt(analyticsPageviews.createdAt, since), pageFilter))
      .groupBy(sql`date(${analyticsPageviews.createdAt})`)
      .orderBy(asc(sql`date(${analyticsPageviews.createdAt})`))
    : await db.select({
        date: sql<string>`date(${analyticsPageviews.createdAt})`,
        views: sql<number>`count(*)`,
      })
      .from(analyticsPageviews)
      .where(gt(analyticsPageviews.createdAt, since))
      .groupBy(sql`date(${analyticsPageviews.createdAt})`)
      .orderBy(asc(sql`date(${analyticsPageviews.createdAt})`));

  const clicksPerDayRows = clickPageFilter
    ? await db.select({
        date: sql<string>`date(${analyticsClicks.createdAt})`,
        clicks: sql<number>`count(*)`,
      })
      .from(analyticsClicks)
      .where(and(gt(analyticsClicks.createdAt, since), clickOnly, clickPageFilter))
      .groupBy(sql`date(${analyticsClicks.createdAt})`)
      .orderBy(asc(sql`date(${analyticsClicks.createdAt})`))
    : await db.select({
        date: sql<string>`date(${analyticsClicks.createdAt})`,
        clicks: sql<number>`count(*)`,
      })
      .from(analyticsClicks)
      .where(and(gt(analyticsClicks.createdAt, since), clickOnly))
      .groupBy(sql`date(${analyticsClicks.createdAt})`)
      .orderBy(asc(sql`date(${analyticsClicks.createdAt})`));

  const viewsMap = new Map<string, number>();
  for (const r of viewsPerDayRows) viewsMap.set(r.date, Number(r.views));
  const clicksMap = new Map<string, number>();
  for (const r of clicksPerDayRows) clicksMap.set(r.date, Number(r.clicks));

  const viewsPerDay = seriesDates.map((date) => ({
    date,
    views: viewsMap.get(date) ?? 0,
    clicks: clicksMap.get(date) ?? 0,
  }));

  const ctr = totalViews > 0 ? Math.round((totalClicks / totalViews) * 100) : 0;

  return { totalViews, uniqueVisitors, totalClicks, ctr, topLinks, viewsPerDay };
}

/**
 * Previous-period stats for computing deltas on the dashboard.
 * Uses the same range but shifted back one window (e.g. 7d ago → 14d ago).
 */
export async function getPreviousStats(
  range: AnalyticsRange = "7d",
  pageId?: number,
): Promise<{ totalViews: number; totalClicks: number }> {
  const days = range === "7d" ? 7 : range === "30d" ? 30 : 90;
  const startShift = sql`datetime('now', ${`-${days * 2} days`})`;
  const endShift = sql`datetime('now', ${`-${days} days`})`;

  const pageFilter = pageId !== undefined ? eq(analyticsPageviews.pageId, pageId) : undefined;
  const clickPageFilter = pageId !== undefined
    ? sql`${analyticsClicks.linkId} IN (SELECT ${blocks.id} FROM ${blocks} WHERE ${blocks.pageId} = ${pageId} AND ${blocks.type} IN ('link', 'embed', 'divider', 'calendar'))`
    : undefined;

  const viewRows = pageFilter
    ? await db.select({ c: sql<number>`count(*)` }).from(analyticsPageviews).where(and(gt(analyticsPageviews.createdAt, startShift), lt(analyticsPageviews.createdAt, endShift), pageFilter))
    : await db.select({ c: sql<number>`count(*)` }).from(analyticsPageviews).where(and(gt(analyticsPageviews.createdAt, startShift), lt(analyticsPageviews.createdAt, endShift)));

  const clickRows = clickPageFilter
    ? await db.select({ c: sql<number>`count(*)` }).from(analyticsClicks).where(and(gt(analyticsClicks.createdAt, startShift), lt(analyticsClicks.createdAt, endShift), eq(analyticsClicks.eventType, "click"), clickPageFilter))
    : await db.select({ c: sql<number>`count(*)` }).from(analyticsClicks).where(and(gt(analyticsClicks.createdAt, startShift), lt(analyticsClicks.createdAt, endShift), eq(analyticsClicks.eventType, "click")));

  return {
    totalViews: viewRows[0]?.c ?? 0,
    totalClicks: clickRows[0]?.c ?? 0,
  };
}

/** Normalize a referrer string to just its hostname for grouping. */
function normalizeReferrer(raw: string): string {
  try {
    const url = new URL(raw);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return raw.trim();
  }
}

/** Group referrer rows by normalized hostname, summing counts. */
function cleanReferrers(rows: Array<{ label: string | null; count: number }>) {
  const merged = new Map<string, number>();
  for (const r of rows) {
    if (!r.label || r.label.trim() === "") continue;
    const key = normalizeReferrer(r.label);
    merged.set(key, (merged.get(key) ?? 0) + Number(r.count));
  }
  return [...merged.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
}

/** Top referrers / devices / countries among views in the window. */
export async function getAnalyticsBreakdown(
  range: AnalyticsRange = "7d",
  pageId?: number,
): Promise<AnalyticsBreakdown> {
  const clean = (rows: Array<{ label: string | null; count: number }>) =>
    rows.flatMap((r) =>
      r.label && r.label.trim() !== ""
        ? [{ label: r.label as string, count: Number(r.count) }]
        : [],
    );

  const since = sinceExpr(range);
  const pageCondition = pageId !== undefined ? eq(analyticsPageviews.pageId, pageId) : undefined;
  const baseWhere = pageCondition
    ? and(gt(analyticsPageviews.createdAt, since), pageCondition)
    : gt(analyticsPageviews.createdAt, since);

  const [referrerRows, deviceRows, countryRows] = await Promise.all([
    db.select({ label: analyticsPageviews.referrer, count: sql<number>`count(*)` })
      .from(analyticsPageviews).where(baseWhere)
      .groupBy(analyticsPageviews.referrer).orderBy(desc(sql`count(*)`)).limit(8),
    db.select({ label: analyticsPageviews.deviceType, count: sql<number>`count(*)` })
      .from(analyticsPageviews).where(baseWhere)
      .groupBy(analyticsPageviews.deviceType).orderBy(desc(sql`count(*)`)).limit(8),
    db.select({ label: analyticsPageviews.country, count: sql<number>`count(*)` })
      .from(analyticsPageviews).where(baseWhere)
      .groupBy(analyticsPageviews.country).orderBy(desc(sql`count(*)`)).limit(8),
  ]);

  return {
    referrers: cleanReferrers(referrerRows),
    devices: clean(deviceRows),
    countries: clean(countryRows),
  };
}

/** Traffic-source buckets (roadmap): views + clicks classified by referrer. */
export async function getTrafficSources(
  range: AnalyticsRange = "7d",
  pageId?: number,
  selfOrigin?: string | null,
): Promise<TrafficSourceRow[]> {
  const since = sinceExpr(range);

  const viewRows = await db
    .select({ referrer: analyticsPageviews.referrer, count: sql<number>`count(*)` })
    .from(analyticsPageviews)
    .where(
      pageId !== undefined
        ? and(gt(analyticsPageviews.createdAt, since), eq(analyticsPageviews.pageId, pageId))
        : gt(analyticsPageviews.createdAt, since),
    )
    .groupBy(analyticsPageviews.referrer)
    .orderBy(desc(sql`count(*)`))
    .limit(200);

  // Clicks carry no pageId — resolve the page through the link block.
  const clickRows = await db
    .select({ referrer: analyticsClicks.referrer, count: sql<number>`count(*)` })
    .from(analyticsClicks)
    .innerJoin(blocks, eq(analyticsClicks.linkId, blocks.id))
    .where(
      pageId !== undefined
        ? and(gt(analyticsClicks.createdAt, since), eq(blocks.pageId, pageId))
        : gt(analyticsClicks.createdAt, since),
    )
    .groupBy(analyticsClicks.referrer)
    .orderBy(desc(sql`count(*)`))
    .limit(200);

  return aggregateTrafficSources(
    viewRows.map((r) => ({ referrer: r.referrer, count: Number(r.count) })),
    clickRows.map((r) => ({ referrer: r.referrer, count: Number(r.count) })),
    selfOrigin,
  );
}

/** Per-link drill-down: clicks over time + total + top referrers. */
export async function getLinkStats(linkId: number, range: AnalyticsRange = "30d"): Promise<LinkStats | null> {
  const link = await getLink(linkId);
  if (!link) return null;

  const since = sinceExpr(range);
  const seriesDates = buildDaySeries(await rangeDayCount(range));

  const totalRows = await db
    .select({ c: sql<number>`count(*)` })
    .from(analyticsClicks)
    .where(and(eq(analyticsClicks.linkId, linkId), gt(analyticsClicks.createdAt, since), eq(analyticsClicks.eventType, "click")));
  const totalClicks = totalRows[0]?.c ?? 0;

  const perDayRows = await db
    .select({
      date: sql<string>`date(${analyticsClicks.createdAt})`,
      clicks: sql<number>`count(*)`,
    })
    .from(analyticsClicks)
    .where(and(eq(analyticsClicks.linkId, linkId), gt(analyticsClicks.createdAt, since), eq(analyticsClicks.eventType, "click")))
    .groupBy(sql`date(${analyticsClicks.createdAt})`)
    .orderBy(asc(sql`date(${analyticsClicks.createdAt})`));
  const clicksMap = new Map<string, number>();
  for (const r of perDayRows) clicksMap.set(r.date, Number(r.clicks));
  const clicksPerDay = seriesDates.map((date) => ({ date, clicks: clicksMap.get(date) ?? 0 }));

  const refRows = await db
    .select({ label: analyticsClicks.referrer, count: sql<number>`count(*)` })
    .from(analyticsClicks)
    .where(and(eq(analyticsClicks.linkId, linkId), gt(analyticsClicks.createdAt, since), eq(analyticsClicks.eventType, "click")))
    .groupBy(analyticsClicks.referrer)
    .orderBy(desc(sql`count(*)`))
    .limit(8);
  const topReferrers = cleanReferrers(refRows);

  // #81: per-variant counts for the A/B breakdown (detail page only, not the
  // hot redirect path). Only rows with a variant label are counted, so links
  // without a test pay nothing extra in the UI beyond an empty breakdown.
  const variantRows = await db
    .select({ variant: analyticsClicks.variant, count: sql<number>`count(*)` })
    .from(analyticsClicks)
    .where(and(eq(analyticsClicks.linkId, linkId), gt(analyticsClicks.createdAt, since), eq(analyticsClicks.eventType, "click"), isNotNull(analyticsClicks.variant)))
    .groupBy(analyticsClicks.variant);
  const variants = { a: 0, b: 0 };
  for (const r of variantRows) {
    if (r.variant === "A") variants.a = Number(r.count);
    else if (r.variant === "B") variants.b = Number(r.count);
  }

  // Multi-CTA: clicks per button id. The label comes from the CURRENT config
  // (ids are stable across reorders); a deleted button shows as removed.
  // Only paid when the link actually carries buttons - plain links keep their
  // exact query count (pinned by the E.14 query-count test).
  const hasButtons = !!link.ctaConfig || !!link.ctaLabel;
  const ctaRows = hasButtons
    ? await db
        .select({ ctaId: analyticsClicks.ctaId, count: sql<number>`count(*)` })
        .from(analyticsClicks)
        .where(and(eq(analyticsClicks.linkId, linkId), gt(analyticsClicks.createdAt, since), eq(analyticsClicks.eventType, "click"), isNotNull(analyticsClicks.ctaId)))
        .groupBy(analyticsClicks.ctaId)
    : [];
  const buttonLabels = new Map(parseCtaConfig(link.ctaConfig).map((b) => [b.id, b.label]));
  const buttonSlugs = new Map(parseCtaConfig(link.ctaConfig).map((b) => [b.id, b.slug]));
  const ctaClicks = ctaRows
    .map((r) => ({
      id: Number(r.ctaId),
      label: buttonLabels.get(Number(r.ctaId)) ?? `#${r.ctaId}`,
      slug: buttonSlugs.get(Number(r.ctaId)) ?? null,
      count: Number(r.count),
    }))
    .sort((x, y) => y.count - x.count);
  const directClicks = totalClicks - ctaClicks.reduce((sum, r) => sum + r.count, 0);

  return { link, totalClicks, clicksPerDay, topReferrers, variants, ctaClicks, directClicks };
}

export async function getLink(id: number): Promise<LinkRow | null> {
  const rows = await db.select().from(blocks).where(eq(blocks.id, id)).limit(1);
  // A numeric /go/<id> ref can technically hit a non-link block (forms and
  // section headers share the id space since 0061); those never resolve as
  // links — same 404 semantics the missing-links row had.
  if (!rows[0] || !(LINK_FAMILY_BLOCK_TYPES as readonly string[]).includes(rows[0].type)) {
    return null;
  }
  return projectBlockToLinkRow(rows[0]);
}

/**
 * Batch id → pageId resolution for bulk actions (reorder gates). One query
 * instead of N point selects. Rows for unknown ids are simply absent.
 */
export async function getLinksByIds(
  ids: number[],
): Promise<{ id: number; pageId: number | null }[]> {
  if (ids.length === 0) return [];
  return db
    .select({ id: blocks.id, pageId: blocks.pageId })
    .from(blocks)
    .where(and(inArray(blocks.id, ids), inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES])));
}

// #96 custom /go/ redirect slugs. A ref is numeric (id form — behavior
// unchanged) or a slug (case-insensitive; stored lowercase). Pure-number
// refs NEVER match the slug column, so /go/<ref> has exactly one meaning.
export async function getLinkByRef(ref: string): Promise<LinkRow | null> {
  if (/^\d+$/.test(ref)) {
    return getLink(Number(ref));
  }
  const rows = await db
    .select()
    .from(blocks)
    .where(and(eq(blocks.redirectSlug, ref.toLowerCase()), inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES])))
    .limit(1);
  return rows[0] ? projectBlockToLinkRow(rows[0]) : null;
}

/** True when `slug` is already used (optionally excluding the link being edited). */
export async function isSlugTaken(
  slug: string,
  excludeLinkId?: number,
): Promise<boolean> {
  // ONE /go namespace: link slugs AND button slugs must not collide. Only
  // the edited link's OWN redirect slug is excluded - its button slugs still
  // conflict (a button can never shadow the ref it lives under).
  const rows = await db
    .select({ id: blocks.id, redirectSlug: blocks.redirectSlug, contentJson: blocks.contentJson })
    .from(blocks)
    .where(inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES]));
  for (const row of rows) {
    if (row.id !== excludeLinkId && row.redirectSlug === slug) return true;
    let ctaConfig: string | null = null;
    if (row.contentJson) {
      try {
        const parsed: unknown = JSON.parse(row.contentJson);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          ctaConfig = ((parsed as Record<string, unknown>).ctaConfig as string | null) ?? null;
        }
      } catch {
        ctaConfig = null;
      }
    }
    if (ctaConfig && parseCtaConfig(ctaConfig).some((b) => b.slug === slug)) return true;
  }
  return false;
}

/**
 * Button-slug namespace check. Excludes one (link, button index) pair when
 * re-saving a config, and the link's OWN slug (a button can never shadow the
 * link ref it lives under).
 */
export async function isCtaSlugTaken(
  slug: string,
  own?: { linkId: number; index: number },
): Promise<boolean> {
  const wanted = normalizeSlug(slug);
  if (!wanted) return false;
  // Link slugs: indexed single-row check on blocks.redirect_slug. Not excluded
  // for the own link — a button slug must not equal its own link's
  // redirect_slug either (unchanged behavior).
  const linkHit = await db
    .select({ id: blocks.id })
    .from(blocks)
    .where(and(eq(blocks.redirectSlug, wanted), inArray(blocks.type, [...LINK_FAMILY_BLOCK_TYPES])))
    .limit(1);
  if (linkHit.length) return true;
  // Button slugs: indexed map lookup, excluding the caller's own rows — a
  // button re-keeping its existing slug must stay allowed. Duplicate slugs
  // WITHIN one button list are already rejected by validateCtaButtons.
  const ownCond =
    own?.linkId !== undefined ? ne(ctaSlugMap.linkId, own.linkId) : undefined;
  const mapHit = await db
    .select({ linkId: ctaSlugMap.linkId })
    .from(ctaSlugMap)
    .where(ownCond ? and(eq(ctaSlugMap.slug, wanted), ownCond) : eq(ctaSlugMap.slug, wanted))
    .limit(1);
  return mapHit.length > 0;
}

/**
 * Resolve a button vanity slug to its link + position. Indexed lookup on
 * cta_slug_map (migration 0049), then the owning link's config is parsed to
 * locate the button's current index.
 */
export async function findCtaButtonBySlug(
  slug: string,
): Promise<{ link: LinkRow; index: number } | null> {
  const wanted = normalizeSlug(slug);
  if (!wanted) return null;
  const hit = await db
    .select({ linkId: ctaSlugMap.linkId, buttonId: ctaSlugMap.buttonId })
    .from(ctaSlugMap)
    .where(eq(ctaSlugMap.slug, wanted))
    .limit(1);
  if (!hit.length) return null;
  const { linkId, buttonId } = hit[0];
  const link = await getLink(linkId);
  if (!link) return null;
  const buttons = parseCtaConfig(link.ctaConfig!);
  const index = buttons.findIndex((b) => b.id === buttonId);
  if (index === -1) {
    // Map row points at a button id that no longer exists in the config
    // (hand-edited blob). Fail closed like any other unknown slug.
    return null;
  }
  return { link, index };
}

// ─── Subscribers (email capture) ──────────────────────────────────────────────

export type SubscriberRow = typeof subscribers.$inferSelect;

export async function addSubscriber(
  email: string,
  consentText?: string,
  /** Email capture V2: form provenance tag ("Title (#id)"); NULL elsewhere. */
  source?: string,
): Promise<void> {
  const consentAt = new Date().toISOString();
  const rows = await db
    .insert(subscribers)
    .values({
      email,
      consentAt: consentText ? consentAt : null,
      consentText: consentText ?? null,
      source: source ?? null,
    })
    .returning({ id: subscribers.id });
  // #13: opt-in subscriber ping — no-op unless an instance-wide webhook
  // config subscribes to it. Throw-safe and fire-and-forget by design.
  const inserted = rows[0];
  if (inserted) void emitSubscriberPing(inserted.id, email);
}

export async function getSubscriberCount(): Promise<number> {
  const rows = await db.select({ c: sql<number>`count(*)` }).from(subscribers);
  return rows[0]?.c ?? 0;
}

/** Most recent signups first (dashboard inline preview). */
export async function getRecentSubscribers(limit: number): Promise<SubscriberRow[]> {
  return db
    .select()
    .from(subscribers)
    .orderBy(sql`${subscribers.createdAt} DESC`, sql`${subscribers.id} DESC`)
    .limit(limit);
}

export async function getAllSubscribers(): Promise<SubscriberRow[]> {
  return db.select().from(subscribers).orderBy(desc(subscribers.createdAt));
}

export async function clearSubscribers(): Promise<void> {
  db.delete(subscribers).run();
}

// ─── Invitations, stage 1 (#124 follow-up) ──────────────────────────────────
// Single-use links; only the SHA-256 hash of the token is stored, so a leaked
// DB cannot mint invitations. SMTP delivery is stage 2.

export type InviteRow = typeof invites.$inferSelect;

export async function createInvite(input: {
  tokenHash: string;
  roleId: number | null;
  createdBy: number | null;
  expiresAt: string;
}): Promise<InviteRow> {
  const created = await db.insert(invites).values(input).returning();
  return created[0];
}

/** Valid = exists, unused, unexpired. Expired rows are swept lazily. */
export async function getValidInvite(tokenHash: string): Promise<InviteRow | null> {
  const rows = await db.select().from(invites).where(eq(invites.tokenHash, tokenHash)).limit(1);
  const invite = rows[0];
  if (!invite) return null;
  if (invite.usedAt) return null;
  if (new Date(invite.expiresAt + "Z").getTime() < Date.now()) return null;
  return invite;
}

export async function markInviteUsed(inviteId: number, userId: number): Promise<void> {
  await db
    .update(invites)
    .set({ usedAt: sql`(datetime('now'))`, usedBy: userId })
    .where(eq(invites.id, inviteId));
}

/**
 * Atomically claim a pending, unexpired invite (security audit AB-3): a
 * single conditional UPDATE — SQLite serializes writes, so of N concurrent
 * acceptances exactly one row update wins and everyone else gets null.
 * usedBy is stamped afterwards by markInviteUsed once the account exists.
 */
export async function claimInvite(tokenHash: string): Promise<InviteRow | null> {
  const rows = await db
    .update(invites)
    .set({ usedAt: sql`(datetime('now'))` })
    .where(
      and(
        eq(invites.tokenHash, tokenHash),
        isNull(invites.usedAt),
        sql`datetime(${invites.expiresAt}) > datetime('now')`,
      ),
    )
    .returning();
  return rows[0] ?? null;
}

export async function listInvites(): Promise<InviteRow[]> {
  return db.select().from(invites).orderBy(desc(invites.id)).limit(200);
}

export async function revokeInvite(inviteId: number): Promise<void> {
  await db.delete(invites).where(and(eq(invites.id, inviteId), sql`${invites.usedAt} IS NULL`));
}

export async function purgeExpiredInvites(): Promise<void> {
  await db.delete(invites).where(lt(invites.expiresAt, sql`datetime('now')`));
}
