import "server-only";
import type { blocks } from "@/db/schema";

/**
 * Block <-> LinkRow projection (block system foundation, v2 arc).
 *
 * `blocks` is the canonical page-content store; every consumer keeps speaking
 * LinkRow. The split (locked owner decision, 2026-12 blocks session):
 *
 * - REAL block columns: everything a query searches or transactionally
 *   writes — page, position (sectionId/orderIndex/zone), active, schedule,
 *   the click counter, guardian health facts, redirect_slug (the /go
 *   namespace, DB-unique).
 * - content_json: the per-type payload under the EXACT links column names
 *   it replaces (camelCase), so the projection below is a pure merge and
 *   the REST v1 wire shape (LINK_ROW_KEYS contract snapshot) stays
 *   byte-identical.
 *
 * Link-family blocks keep their legacy links.id (migration 0061), which is
 * why analytics, link tags, the CTA slug map and printed /go/<id> URLs keep
 * resolving untouched. `type` on a LinkRow is the LinkKind (url, email,
 * embed, ...): for plain link blocks it lives in content_json.type; the
 * lifted kinds (embed/divider/calendar) ARE the block type.
 */

export type BlockRow = typeof blocks.$inferSelect;

/** Link-family block types carry link semantics (resolvable via /go,
 *  clickable). Typed as readonly string[] so membership checks against
 *  arbitrary block.type strings typecheck at every call site. */
export const LINK_FAMILY_BLOCK_TYPES: readonly string[] = [
  "link",
  "embed",
  "divider",
  "calendar",
  "product",
];

/** Link `type` (LinkKind) values that lift into their own block type. */
const LIFTED_KINDS = new Set(["embed", "divider", "calendar", "product"]);

/** Element contract block type for a LinkKind. */
export function blockTypeForLinkKind(kind: string): string {
  return LIFTED_KINDS.has(kind) ? kind : "link";
}

/** The content_json key set (mirrors the links columns 1:1, camelCase). */
export const LINK_CONTENT_KEYS = [
  "type",
  "title",
  "description",
  "url",
  "icon",
  "iconUrl",
  "customIconUrl",
  "iconMode",
  "autoIcon",
  "imageUrl",
  "isHighlighted",
  "cardStyle",
  "popupText",
  "ctaLabel",
  "popupFooterSource",
  "popupFooterText",
  "ctaScheduleStart",
  "ctaScheduleEnd",
  "ctaConfig",
  "abConfig",
  "vcardConfig",
  "calendarConfig",
  "productConfig",
] as const;

export type LinkContentFields = {
  [K in (typeof LINK_CONTENT_KEYS)[number]]: unknown;
};

/** LinkRow fields stored as REAL block columns (writable through updateLink). */
const LINK_COLUMN_KEYS = [
  "sectionId",
  "isActive",
  "scheduleStart",
  "scheduleEnd",
  "redirectSlug",
  "guardianFallback",
] as const;

/**
 * Split a create/update payload into block columns + content patch.
 * `undefined` = unchanged/absent (the tri-state upstream contract);
 * explicit `null` is a real write. `type` goes to BOTH destinations: the
 * content kind AND (via blockTypeForLinkKind) the block discriminator.
 */
export function splitLinkPayload(data: Record<string, unknown>): {
  columns: Record<string, unknown>;
  content: Record<string, unknown>;
  kind: string | null;
} {
  const columns: Record<string, unknown> = {};
  const content: Record<string, unknown> = {};
  for (const key of LINK_COLUMN_KEYS) {
    if (data[key] !== undefined) columns[key] = data[key];
  }
  for (const key of LINK_CONTENT_KEYS) {
    if (data[key] !== undefined) content[key] = data[key];
  }
  const kind = data.type !== undefined ? String(data.type) : null;
  return { columns, content, kind };
}

/** Full content_json for a NEW link-family block (createLink shape). */
export function linkInsertToContent(data: Record<string, unknown>): string {
  const content: Record<string, unknown> = {};
  for (const key of LINK_CONTENT_KEYS) {
    content[key] = data[key] !== undefined ? data[key] : CONTENT_DEFAULTS[key] ?? null;
  }
  return JSON.stringify(content);
}

/** Write-time defaults (mirror the legacy links DDL defaults). */
const CONTENT_DEFAULTS: Record<string, unknown> = {
  type: "url",
  title: "",
  description: null,
  url: "",
  icon: null,
  iconUrl: null,
  customIconUrl: null,
  iconMode: "auto",
  autoIcon: true,
  imageUrl: null,
  isHighlighted: false,
  cardStyle: "compact",
  popupText: null,
  ctaLabel: null,
  popupFooterSource: null,
  popupFooterText: null,
  ctaScheduleStart: null,
  ctaScheduleEnd: null,
  ctaConfig: null,
  abConfig: null,
  vcardConfig: null,
  calendarConfig: null,
  productConfig: null,
};

/** Merge a content patch into the stored JSON (undefined keys untouched). */
export function mergeContentJson(existingJson: string | null, patch: Record<string, unknown>): string {
  let existing: Record<string, unknown> = {};
  if (existingJson) {
    try {
      const parsed: unknown = JSON.parse(existingJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch {
      // Corrupt payload: rebuild from defaults rather than losing the row.
    }
  }
  const merged: Record<string, unknown> = { ...CONTENT_DEFAULTS, ...existing, ...patch };
  return JSON.stringify(merged);
}

/**
 * The one merge point: block row + content_json -> legacy LinkRow.
 * Every link-family consumer speaks this shape (queries layer, REST v1,
 * admin UI, public renderers) — byte-identical to the pre-blocks rows.
 */
export function projectBlockToLinkRow(block: BlockRow): LinkRowShape {
  let content: Record<string, unknown> = {};
  if (block.contentJson) {
    try {
      const parsed: unknown = JSON.parse(block.contentJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        content = parsed as Record<string, unknown>;
      }
    } catch {
      // Degrade like every defensive config read: defaults, never throw.
    }
  }
  const blockType = block.type;
  return {
    id: block.id,
    pageId: block.pageId,
    sectionId: block.sectionId ?? null,
    orderIndex: block.orderIndex,
    type: blockType === "link" ? String(content.type ?? "url") : blockType,
    title: String(content.title ?? ""),
    description: (content.description as string | null) ?? null,
    url: String(content.url ?? ""),
    icon: (content.icon as string | null) ?? null,
    iconUrl: (content.iconUrl as string | null) ?? null,
    customIconUrl: (content.customIconUrl as string | null) ?? null,
    iconMode: String(content.iconMode ?? "auto"),
    autoIcon: content.autoIcon === undefined ? true : Boolean(content.autoIcon),
    imageUrl: (content.imageUrl as string | null) ?? null,
    isHighlighted: content.isHighlighted === undefined ? false : Boolean(content.isHighlighted),
    isActive: Boolean(block.isActive),
    scheduleStart: block.scheduleStart ?? null,
    scheduleEnd: block.scheduleEnd ?? null,
    clicksCount: block.clicksCount,
    cardStyle: String(content.cardStyle ?? "compact"),
    popupText: (content.popupText as string | null) ?? null,
    ctaLabel: (content.ctaLabel as string | null) ?? null,
    popupFooterSource: (content.popupFooterSource as string | null) ?? null,
    popupFooterText: (content.popupFooterText as string | null) ?? null,
    ctaScheduleStart: (content.ctaScheduleStart as string | null) ?? null,
    ctaScheduleEnd: (content.ctaScheduleEnd as string | null) ?? null,
    ctaConfig: (content.ctaConfig as string | null) ?? null,
    redirectSlug: block.redirectSlug ?? null,
    abConfig: (content.abConfig as string | null) ?? null,
    vcardConfig: (content.vcardConfig as string | null) ?? null,
    calendarConfig: (content.calendarConfig as string | null) ?? null,
    productConfig: (content.productConfig as string | null) ?? null,
    healthStatus: block.healthStatus ?? null,
    healthCheckedAt: block.healthCheckedAt ?? null,
    healthChanged: Boolean(block.healthChanged),
    guardianFallback: Boolean(block.guardianFallback),
    guardianSnapshot: block.guardianSnapshot ?? null,
    guardianPrevSnapshot: block.guardianPrevSnapshot ?? null,
    certExpiresAt: block.certExpiresAt ?? null,
    createdAt: block.createdAt,
  };
}

/**
 * The reverse merge: legacy LinkRow -> link-family block insert values
 * (restore path). Display/config columns ride content_json under their
 * exact names; the searched/scheduled/health columns land as real block
 * columns, the kind maps to the element contract type. zone is 'flow' —
 * pre-blocks links had no page-frame placement.
 */
export function linkRowToBlockValues(
  link: Omit<LinkRowShape, "productConfig"> & { productConfig?: string | null },
): typeof blocks.$inferInsert {
  const source = link as unknown as Record<string, unknown>;
  const content: Record<string, unknown> = {};
  for (const key of LINK_CONTENT_KEYS) {
    content[key] = source[key] !== undefined ? source[key] : CONTENT_DEFAULTS[key] ?? null;
  }
  return {
    id: link.id,
    pageId: link.pageId,
    type: blockTypeForLinkKind(link.type),
    contentJson: JSON.stringify(content),
    sectionId: link.sectionId,
    orderIndex: link.orderIndex,
    zone: "flow",
    isActive: link.isActive,
    scheduleStart: link.scheduleStart,
    scheduleEnd: link.scheduleEnd,
    clicksCount: link.clicksCount,
    redirectSlug: link.redirectSlug,
    healthStatus: link.healthStatus,
    healthCheckedAt: link.healthCheckedAt,
    healthChanged: link.healthChanged,
    guardianFallback: link.guardianFallback,
    guardianSnapshot: link.guardianSnapshot,
    guardianPrevSnapshot: link.guardianPrevSnapshot,
    certExpiresAt: link.certExpiresAt,
    createdAt: link.createdAt,
  };
}

/**
 * Structural mirror of `typeof links.$inferSelect` (declared here instead of
 * imported from the queries hub to keep this module free of a circular
 * server-only import; the queries hub re-exports its identical LinkRow).
 */
export interface LinkRowShape {
  id: number;
  pageId: number;
  sectionId: number | null;
  orderIndex: number;
  type: string;
  title: string;
  description: string | null;
  url: string;
  icon: string | null;
  iconUrl: string | null;
  customIconUrl: string | null;
  iconMode: string;
  autoIcon: boolean;
  imageUrl: string | null;
  isHighlighted: boolean;
  isActive: boolean;
  scheduleStart: string | null;
  scheduleEnd: string | null;
  clicksCount: number;
  cardStyle: string;
  popupText: string | null;
  ctaLabel: string | null;
  popupFooterSource: string | null;
  popupFooterText: string | null;
  ctaScheduleStart: string | null;
  ctaScheduleEnd: string | null;
  ctaConfig: string | null;
  redirectSlug: string | null;
  abConfig: string | null;
  vcardConfig: string | null;
  calendarConfig: string | null;
  /** Product block (#17) — canonical JSON {price} (display-only string). */
  productConfig: string | null;
  healthStatus: string | null;
  healthCheckedAt: string | null;
  healthChanged: boolean;
  guardianFallback: boolean;
  guardianSnapshot: string | null;
  guardianPrevSnapshot: string | null;
  certExpiresAt: string | null;
  createdAt: string;
}
