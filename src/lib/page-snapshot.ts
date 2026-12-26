/**
 * Page snapshot payload contract (page versioning, v2 arc).
 *
 * PURE module — no `@/db` import — so both the server capture/restore
 * path and tests share one definition of what a snapshot carries.
 * Snapshots are engine-internal state (captured from and restored into
 * the same instance), so the payload keeps raw row shapes instead of
 * the dual-format backup wire format. The capture and restore live in
 * src/server/queries/page-snapshots.ts.
 */

export const PAGE_SNAPSHOT_VERSION = 1;

/** Why a snapshot exists: manual saves, pre-restore auto-saves, and the
 *  future editor/bulk-op hooks that call the same capture entry point. */
export type SnapshotReason = "manual" | "pre_restore" | "auto";

export const SNAPSHOT_REASONS: readonly SnapshotReason[] = ["manual", "pre_restore", "auto"];

/** Retention cap per page (pruned on create, newest kept). */
export const MAX_SNAPSHOTS_PER_PAGE = 20;

export const MAX_SNAPSHOT_LABEL_LENGTH = 120;

/**
 * The page row columns a restore writes back — the content/settings
 * surface an admin edit touches. Deliberately EXCLUDED (not content, or
 * unsafe to roll back): id, slug (public address; a collision with a
 * page created since the snapshot could not be resolved), userId
 * (ownership is permission state, never rolled back), isDefault (the
 * instance keeps exactly one), orderIndex (admin switcher order),
 * createdAt (audit fact), domainScope (custom-domain routing
 * infrastructure whose sibling `domains` rows are not snapshotted).
 */
export const PAGE_SNAPSHOT_CONTENT_COLUMNS = [
  "title",
  "bio",
  "avatarUrl",
  "bannerUrl",
  "badgeText",
  "socialLinks",
  "themeId",
  "isPublished",
  "seoTitle",
  "seoDescription",
  "footerText",
  "analyticsScript",
  "analyticsProvider",
  "analyticsProviderConfig",
  "customCss",
  "emailCapture",
  "faviconUrl",
  "privacyPolicy",
  "qrSettings",
  "shareEnabled",
  "socialProofMode",
  "socialProofPlacement",
  "socialProofMin",
  "avatarFit",
  "avatarPosX",
  "avatarPosY",
  "avatarZoom",
  "bannerFit",
  "bannerPosX",
  "bannerPosY",
  "bannerZoom",
  "backgroundFitOverride",
  "backgroundPosX",
  "backgroundPosY",
  "backgroundZoom",
  "ogImageMode",
  "ogImageUrl",
  "ogImageFit",
  "ogImagePosX",
  "ogImagePosY",
  "ogImageZoom",
  "vcardOrganization",
  "vcardJobTitle",
  "vcardEmail",
  "vcardPhone",
  "vcardAddress",
  "vcardExtra",
] as const;

export type PageSnapshotPayload = {
  version: number;
  capturedAt: string;
  /** The page row's content columns (see PAGE_SNAPSHOT_CONTENT_COLUMNS). */
  page: Record<string, unknown>;
  /** Raw link_sections rows of the page. */
  sections: Record<string, unknown>[];
  /** Raw blocks rows of the page (every type, form blocks included). */
  blocks: Record<string, unknown>[];
  /** Raw forms rows of the page. */
  forms: Record<string, unknown>[];
  /** Raw form_fields rows for the page's forms. */
  formFields: Record<string, unknown>[];
};

/** Structural guard for a payload read back from the payload column
 *  (self-produced state, so this checks shape and version, not values). */
export function parsePageSnapshotPayload(raw: string): PageSnapshotPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const p = parsed as Record<string, unknown>;
  if (p.version !== PAGE_SNAPSHOT_VERSION) return null;
  if (typeof p.capturedAt !== "string") return null;
  for (const key of ["page", "sections", "blocks", "forms", "formFields"] as const) {
    const value = p[key];
    if (value === null || typeof value !== "object" || Array.isArray(value) === (key === "page")) {
      return null;
    }
  }
  return parsed as PageSnapshotPayload;
}

/** Extract only the snapshot payload's block ids (number[]) with coarse
 *  type guards — restore scoping relies on it; corrupt entries drop out. */
export function snapshotBlockIds(payload: PageSnapshotPayload): number[] {
  return payload.blocks
    .map((b) => (b && typeof b === "object" ? (b as Record<string, unknown>).id : null))
    .filter((id): id is number => typeof id === "number" && Number.isInteger(id));
}

/** Same for the payload's section, form and form-field ids. */
export function snapshotIdsOf(payload: PageSnapshotPayload, key: "sections" | "forms" | "formFields"): number[] {
  return payload[key]
    .map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>).id : null))
    .filter((id): id is number => typeof id === "number" && Number.isInteger(id));
}
