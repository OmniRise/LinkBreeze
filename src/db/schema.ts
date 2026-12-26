import { sqliteTable, text, integer, real, unique, index, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

// ─── Users ─────────────────────────────────────────────
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  // #124 multi-user: role/capability + lifecycle status. NULL role (pre-124 row)
  // is treated as 'admin' in code so the bootstrapped admin is never demoted.
  role: text("role").notNull().default("owner"), // admin | owner
  status: text("status").notNull().default("active"), // active | disabled
  lastLoginAt: text("last_login_at"), // NULL until first login
  // #5 TOTP 2FA — all nullable/opt-in so existing users are untouched.
  // totp_secret stores the AES-256-GCM ciphertext (see src/lib/two-factor.ts);
  // recovery_codes is a JSON array of bcrypt hashes of used/unused codes.
  totpSecret: text("totp_secret"),
  totpEnabled: integer("totp_enabled", { mode: "boolean" }).notNull().default(false),
  recoveryCodes: text("recovery_codes"),
  // #124 2B customizable roles: the role ROW is the source of truth; the text
  // role above stays as a legacy fast-path hint. NULL maps through the text.
  roleId: integer("role_id").references((): AnySQLiteColumn => roles.id, { onDelete: "set null" }),
  // #124 follow-up session lifetime: idle = minutes of inactivity before the
  // session dies; max = absolute hours since mint. NULL = inherit role, then
  // the global KV defaults.
  lastSeenAt: text("last_seen_at"), // action-based idle clock (throttled 1/min)
  idleMinutes: integer("idle_minutes"),
  maxHours: integer("max_hours"),
});

// ─── Customizable roles (#124 2B) ──────────────────────
// A role sets what its members may do instance-wide. pagesLimit NULL =
// unlimited. pagesVisibility: 'own' (only their pages), 'view_all' (read any
// page), 'manage_all' (edit any page). canManageAccounts/canManageInstance
// gate the /accounts + settings surfaces. Admin/Member ship as builtins
// (is_builtin) — the actions refuse to delete or strip them.
export const roles = sqliteTable("roles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  isBuiltin: integer("is_builtin", { mode: "boolean" }).notNull().default(false),
  pagesLimit: integer("pages_limit"), // NULL = unlimited
  pagesVisibility: text("pages_visibility").notNull().default("own"), // own | view_all | manage_all
  canManageAccounts: integer("can_manage_accounts", { mode: "boolean" }).notNull().default(false),
  canManageInstance: integer("can_manage_instance", { mode: "boolean" }).notNull().default(false),
  // Per-role session overrides (NULL = use global KV defaults).
  idleMinutes: integer("idle_minutes"),
  maxHours: integer("max_hours"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── Admin audit log (#124 follow-up) ──────────────────
// Append-only. actor_user_id survives as NULL when the user is deleted;
// actor_username is snapshotted so entries stay readable.
export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actorUserId: integer("actor_user_id").references((): AnySQLiteColumn => users.id, { onDelete: "set null" }),
  actorUsername: text("actor_username"),
  action: text("action").notNull(),
  target: text("target"),
  detail: text("detail"), // JSON
  ip: text("ip"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── Member invitations, stage 1 (#124 follow-up) ──────
// Single-use links; only the SHA-256 hash of the token is stored. SMTP
// delivery is stage 2 (outbound email layer issue).
export const invites = sqliteTable("invites", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tokenHash: text("token_hash").notNull().unique(),
  roleId: integer("role_id").references((): AnySQLiteColumn => roles.id, { onDelete: "set null" }),
  createdBy: integer("created_by").references((): AnySQLiteColumn => users.id, { onDelete: "set null" }),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  usedBy: integer("used_by").references((): AnySQLiteColumn => users.id, { onDelete: "set null" }),
});

// ─── Settings (key-value, runtime config) ─────────────
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// ─── Profile (legacy singleton — kept for migration compat) ──
export const profile = sqliteTable("profile", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  avatarUrl: text("avatar_url"),
  displayName: text("display_name").notNull().default(""),
  bio: text("bio").notNull().default(""),
  badgeText: text("badge_text"),
  socialLinks: text("social_links").notNull().default("[]"), // JSON array
});

// ─── Pages (multi-page support) ───────────────────────
// Each page is a full mini-profile: own avatar, name, bio, social links,
// theme, slug, SEO, favicon, analytics script, etc.
// Replaces the singleton `profile` table for v1.2.0+.
export const pages = sqliteTable("pages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull().default(""),        // display name
  bio: text("bio").notNull().default(""),
  avatarUrl: text("avatar_url"),
  bannerUrl: text("banner_url"), // hero/banner profile layouts (1.3)
  badgeText: text("badge_text"),
  socialLinks: text("social_links").notNull().default("[]"), // JSON array
  themeId: integer("theme_id"),
  orderIndex: integer("order_index").notNull().default(0),
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  isPublished: integer("is_published", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  // #124 multi-user: which account owns this page. NULL = legacy page (created
  // before multi-user) — treated as owned by the sole admin. A user owns AT MOST
  // one page in v1 (no unique constraint yet, keeps the door open for more).
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),

  // Page-specific settings (moved from global settings table in 0008)
  seoTitle: text("seo_title").notNull().default(""),
  seoDescription: text("seo_description").notNull().default(""),
  footerText: text("footer_text").notNull().default("Powered by LinkBreeze"),
  analyticsScript: text("analytics_script").notNull().default(""),
  // ─── Structured analytics injection (v1.7) ───
  // Provider dropdown companion to the legacy analyticsScript free-text field:
  // a vetted provider script injected server-side with its host auto-added to
  // the CSP allowlist for this page (see src/lib/analytics-providers.ts).
  // analyticsProvider: '' = inherit the instance-wide default (settings KV),
  // 'off' = explicitly disabled here, else a provider id from the registry.
  analyticsProvider: text("analytics_provider").notNull().default(""),
  // JSON payload with the provider's required ids (measurement ID, site ID,
  // base URL, custom script URL). NULL = none. Validated/normalized by the
  // registry before anything is written or injected.
  analyticsProviderConfig: text("analytics_provider_config"),
  customCss: text("custom_css").notNull().default(""),
  emailCapture: integer("email_capture", { mode: "boolean" }).notNull().default(false),
  faviconUrl: text("favicon_url"),
  privacyPolicy: text("privacy_policy").notNull().default(""),
  // Per-page QR style (colors, center logo choice, size) as JSON.
  // NULL = defaults; see src/lib/qr.ts for the shape + resolver.
  qrSettings: text("qr_settings"),
  // Share & wallet exports block on the public page. NULL = off (opt-in).
  shareEnabled: integer("share_enabled", { mode: "boolean" }),
  // ─── Social proof counters (roadmap: opt-in public badges) ───
  // What the public page shows: 'off' | 'links' | 'page' | 'both'. Counts
  // are real only (links.clicks_count / views_count) — no manual overrides.
  socialProofMode: text("social_proof_mode").notNull().default("off"),
  /** 'header' (stats row under the bio) | 'footer' (above footer text). */
  socialProofPlacement: text("social_proof_placement").notNull().default("header"),
  /** Badges whose count is below this stay hidden (0 = always show). */
  socialProofMin: integer("social_proof_min").notNull().default(100),
  /** Retention-proof all-time pageviews (raw analytics rows are pruned). */
  viewsCount: integer("views_count").notNull().default(0),
  // ─── Image adjustments (per-upload metadata, Spec: Image-Positioning) ───
  // All nullable; NULL = current rendering (object-fit cover, centered, no
  // zoom). Belongs to the UPLOAD, not theme knobs. avatar/banner: focus
  // point for the cover crop + zoom multiplier (1–3). background_*:
  // per-upload override of the theme's background fit/position; zoom for
  // image backgrounds only (video: fit + position only).
  avatarFit: text("avatar_fit"), // 'cover' | 'contain'
  avatarPosX: real("avatar_pos_x"), // 0–1 focus point
  avatarPosY: real("avatar_pos_y"),
  avatarZoom: real("avatar_zoom"), // 1–3
  bannerFit: text("banner_fit"),
  bannerPosX: real("banner_pos_x"),
  bannerPosY: real("banner_pos_y"),
  bannerZoom: real("banner_zoom"),
  backgroundFitOverride: text("background_fit_override"), // 'cover' | 'contain' | NULL (= theme)
  backgroundPosX: real("background_pos_x"),
  backgroundPosY: real("background_pos_y"),
  backgroundZoom: real("background_zoom"),
  // ─── OG image (per page) ───
  // 'auto' (NULL) = the dynamic opengraph-image route renders a card that
  // follows the page's theme (background/colors/avatar). 'custom' = serve
  // the uploaded og_image_url directly; the fit/pos/zoom columns are the
  // shared Image-Positioning adjustment shape (NULL = cover/center/no zoom).
  ogImageMode: text("og_image_mode"), // 'auto' | 'custom' | NULL (= auto)
  ogImageUrl: text("og_image_url"),
  ogImageFit: text("og_image_fit"),
  ogImagePosX: real("og_image_pos_x"),
  ogImagePosY: real("og_image_pos_y"),
  ogImageZoom: real("og_image_zoom"),

  // ─── Custom domains (#85) ───
  // What a host bound to this page exposes: 'exclusive' (NULL = default) →
  // the domain IS the page (foreign slugs 404); 'hub' → the page renders at
  // root and every slug keeps resolving under the domain (path routing).
  domainScope: text("domain_scope"), // 'exclusive' | 'hub' | NULL (= exclusive)

  // ─── vCard contact overrides (native Save Contact) ───
  // NULL = the /api/vcard builder auto-fills from existing page data
  // (title, bio, avatar, social links). Set = override the auto value.
  vcardOrganization: text("vcard_organization"),
  vcardJobTitle: text("vcard_job_title"),
  vcardEmail: text("vcard_email"),
  vcardPhone: text("vcard_phone"),
  vcardAddress: text("vcard_address"),
  // "+ add field" rows (vCard 2.0): JSON array extras merged AFTER the
  // scalar overrides above. NULL = scalar-only card. Shape + limits in
  // lib/vcard-extra.ts; malformed JSON degrades to no extras.
  vcardExtra: text("vcard_extra"),
});

// ─── OIDC identities (#124) ──────────────────────────
// Links a local user to an external OIDC identity. Separate table (never columns
// on users) so one user may link MULTIPLE identities later (e.g. work + personal
// IdP). UNIQUE(issuer, subject) = one identity maps to exactly one user.
export const oidcIdentities = sqliteTable(
  "oidc_identities",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    // Snapshot of the IdP's preferred_username at link time (JIT slug source +
    // admin display). Not authoritative — the IdP can change it.
    preferredUsername: text("preferred_username"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => [unique("oidc_identities_issuer_subject").on(t.issuer, t.subject)],
);

// ─── OIDC auth states (#124) ─────────────────────────
// Server-side PKCE/state store for the OIDC login flow. Single-use (deleted on
// consume), expiring. Holds the code_verifier for the token exchange and the
// site-relative redirect target after a successful login.
export const oidcStates = sqliteTable("oidc_states", {
  state: text("state").primaryKey(),
  codeVerifier: text("code_verifier").notNull(),
  redirectTo: text("redirect_to").notNull().default("/"),
  // GHSA-5gx8-3hch-6m2f fix: random nonce generated at flow start, mirrored in
  // an httpOnly cookie on the SAME browser that started the flow. The callback
  // requires cookie === row before linking/logging in, so a state row created
  // by ANOTHER browser (attacker-initiated CSRF callback) never binds.
  flowNonce: text("flow_nonce").notNull().default(""),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  expiresAt: text("expires_at").notNull(),
});

// ─── Domains (custom domains, #85) ────────────────────
// Host→page bindings read by src/proxy.ts on every request (Node runtime).
// `host` is stored normalized: lowercase punycode, no port, no trailing dot
// (see normalizeHost in src/lib/host-routing.ts).
export const domains = sqliteTable("domains", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  pageId: integer("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
  host: text("host").notNull().unique(),
  // 'primary' = the page's canonical identity; 'alias' = secondary host.
  kind: text("kind").notNull().default("primary"), // primary | alias
  // serve = render the page; redirect_canonical = 301 same path to the
  // page's primary domain; redirect_slug = 301 to the slug on the primary
  // domain. Aliases may redirect; a primary with a redirect behavior acts
  // as a pure forwarder (useful while migrating).
  behavior: text("behavior").notNull().default("serve"), // serve | redirect_canonical | redirect_slug
  // 'pending' until the first real request arrives with this Host header
  // (self-verifying — no fake "verified" state), or the operator activates
  // it manually for /etc/hosts-style testing.
  status: text("status").notNull().default("pending"), // pending | active
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── Link sections (1.3) ──────────────────────────────
// Groups links under headers on the public page. Links with a null
// section_id render in the uncategorized group at the top.
export const linkSections = sqliteTable("link_sections", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  pageId: integer("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  icon: text("icon"), // optional emoji shown before the title
  orderIndex: integer("order_index").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── Links ────────────────────────────────────────────
export const links = sqliteTable("links", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  pageId: integer("page_id").notNull().default(1),
  sectionId: integer("section_id"), // FK to link_sections.id (enforced in 0013 migration SQL)
  orderIndex: integer("order_index").notNull().default(0),
  type: text("type").notNull().default("url"), // url, email, phone, whatsapp, sms, vcard, file, embed, text, location, custom, divider
  title: text("title").notNull(),
  description: text("description"),
  url: text("url").notNull(),
  icon: text("icon"), // dashed lucide name when icon_mode='lucide' (#91)
  iconUrl: text("icon_url"), // cached favicon (auto mode)
  customIconUrl: text("custom_icon_url"), // uploaded icon (custom mode)
  iconMode: text("icon_mode").notNull().default("auto"), // auto | lucide | custom
  autoIcon: integer("auto_icon", { mode: "boolean" }).notNull().default(true),
  imageUrl: text("image_url"),
  isHighlighted: integer("is_highlighted", { mode: "boolean" }).notNull().default(false),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  scheduleStart: text("schedule_start"),
  scheduleEnd: text("schedule_end"),
  clicksCount: integer("clicks_count").notNull().default(0),
  cardStyle: text("card_style").notNull().default("compact"), // compact | rich
  // #93 popup cards (text | location types): long body rendered inside the
  // dialog (markdown subset) and the optional CTA button label. The CTA
  // target lives in url (text: arbitrary http(s); location: resolved
  // Google Maps directions URL), so it rides /go/:id untouched.
  popupText: text("popup_text"),
  ctaLabel: text("cta_label"),
  // Protected popup footer: optional muted line at the bottom of the popup
  // dialog, stored SEPARATELY from the editable popupText body so it can't
  // be deleted by editing the text (consent notices, small print).
  // source NULL = off; 'page' = reuse the page's footerText; 'custom' =
  // popupFooterText below. See src/lib/popup-footer.ts.
  popupFooterSource: text("popup_footer_source"),
  popupFooterText: text("popup_footer_text"),
  // CTA time window: optional, separate from the link's own schedule
  // (schedule_start/end gate the whole card). The card and the popup text
  // stay visible outside it; only the CTA button hides.
  ctaScheduleStart: text("cta_schedule_start"),
  ctaScheduleEnd: text("cta_schedule_end"),
  // Multi-CTA popup buttons: JSON list [{ id, label, url, row, scheduleStart,
  // scheduleEnd, slug }] (see src/lib/cta-config.ts). NULL = legacy single CTA
  // (cta_label + the url column + cta_schedule_*), so old rows and old
  // clients keep working; index 0's target is still the url column.
  ctaConfig: text("cta_config"),
  // #96 custom /go/ redirect slug: optional, unique, [a-z0-9-], max 64
  // (validation in src/lib/link-slug.ts). NULL = numeric-id form only.
  // Pure numbers are rejected so /go/<ref> never has two meanings.
  redirectSlug: text("redirect_slug").unique(),
  // #81 A/B testing: JSON config (see src/lib/ab-test.ts for the shape +
  // zod schema). NULL = no test. Variant A is this row's `url`; the config
  // carries variant B's destination, labels, integer weights (sum 100),
  // lifecycle status (running | paused | archived) and the promoted winner.
  abConfig: text("ab_config"),
  // Custom vCard: JSON config (see src/lib/vcard-link.ts for the shape +
  // zod schema). NULL = the page's default contact card (Settings → Contact
  // card); set = a full-replace custom card served by /api/vcard/<slug>?link=<id>.
  vcardConfig: text("vcard_config"),
  // Calendar link (v1.7): JSON config (see src/lib/calendar-ics.ts for the
  // shape + zod schema). NULL = no event data (defensive fallbacks at
  // render/serve). Carries start/end wall times, the FIXED timezone,
  // location, and the owner's display + click-behavior toggles.
  calendarConfig: text("calendar_config"),
  // ─── Link guardian (v1.7): scheduled health checks ───
  // 'ok' | 'broken' | 'unknown' | 'cert_expired'; NULL = never checked.
  // Bot-wall responses (403/429/captcha) classify as 'unknown', NEVER
  // 'broken'. An expired TLS certificate is its own state.
  healthStatus: text("health_status"),
  // Last completed check (ISO). NULL = never checked.
  healthCheckedAt: text("health_checked_at"),
  // Destination change detection: the last snapshot differed from the one
  // before it (final URL, title, or og:image). old-vs-new lives in
  // guardian_prev_snapshot vs guardian_snapshot.
  healthChanged: integer("health_changed", { mode: "boolean" }).notNull().default(false),
  // Per-link opt-in SAFE FALLBACK: when true AND health_status is
  // 'broken' (confirmed dead), /go and the public card serve a themed
  // "temporarily unavailable" state instead of the redirect.
  guardianFallback: integer("guardian_fallback", { mode: "boolean" }).notNull().default(false),
  // Latest destination snapshot JSON (see lib/guardian-schedule.ts).
  guardianSnapshot: text("guardian_snapshot"),
  // Previous snapshot JSON — kept for the old-vs-new display in the dialog.
  guardianPrevSnapshot: text("guardian_prev_snapshot"),
  // HTTPS check fact: peer certificate notAfter (ISO). NULL = unknown/not https.
  certExpiresAt: text("cert_expires_at"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── Blocks (block system foundation, v2 arc) ─────────
// The polymorphic page-content store: ONE row per public page element
// (element contract in src/components/public/elements/contract.ts —
// `type` holds the exact ElementTypeId). Migration 0061 backfills every
// existing element (links, forms placements, section headers) into blocks;
// link-family rows KEEP their links.id, so analytics, link tags, the CTA
// slug map and every printed /go/<id> URL keep resolving untouched.
//
// Column split (owner decision, 2026-12 blocks session):
// - REAL columns: everything a query searches or transactionally writes
//   (page, position, zone, active, schedule, click counter, guardian
//   health, redirect_slug UNIQUE — the /go namespace).
// - content_json: the per-type payload under the link column names it
//   replaces (title/url/icon*/popup/cta/ab/vcard/calendar). The LinkRow
//   projection (src/server/blocks.ts) is a pure merge of the two.
// `forms`/`form_fields`/`form_submissions` and `link_sections` stay
// canonical for their engines; a form/section block owns only the flow
// position and points at the engine row via content_json.formId /
// section_id. Email capture stays settings-derived at render time (no
// block row). The legacy `links` table is NOT dropped here — retirement
// is a later migration after a soak period; until then nothing reads it.
export const blocks = sqliteTable(
  "blocks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pageId: integer("page_id").notNull().default(1),
    // ElementTypeId: link | section_header | divider | embed | calendar |
    // intake_form | subscribe_form (email_capture is settings-derived).
    type: text("type").notNull(),
    // Per-type payload JSON. NULL for section_header (title/icon live on
    // link_sections). Link-family key set mirrors the links columns 1:1
    // (camelCase) plus `type` (the LinkKind: url, email, embed, ...).
    contentJson: text("content_json"),
    // Flow position — same (section, order) scheme as links; zone adds the
    // page-frame placement ('flow' between cards | 'footer' zone; forms'
    // placement='footer' maps here). Header blocks sit at order_index -1
    // inside their own section, exactly what the public adapter does today.
    sectionId: integer("section_id"), // FK to link_sections.id (enforced in 0061 SQL, like 0013)
    orderIndex: integer("order_index").notNull().default(0),
    zone: text("zone").notNull().default("flow"), // flow | footer
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    scheduleStart: text("schedule_start"),
    scheduleEnd: text("schedule_end"),
    // Denormalized click counter, incremented transactionally by
    // recordClick next to the analytics_clicks insert (same pattern as
    // links.clicks_count). Social proof counters read it.
    clicksCount: integer("clicks_count").notNull().default(0),
    // #96 custom /go/ redirect slug (link blocks only): optional, unique,
    // [a-z0-9-], max 64 (validation in src/lib/link-slug.ts). A REAL
    // UNIQUE column — /go resolution and backup-restore slug dedupe rely
    // on the DB-level rule, so it must not live inside content_json.
    redirectSlug: text("redirect_slug").unique(),
    // ─── Link guardian (v1.7): scheduled health checks ───
    // Same columns and semantics as the links table had; the guardian
    // scheduler writes these back via updateLinkGuardianState.
    healthStatus: text("health_status"),
    healthCheckedAt: text("health_checked_at"),
    healthChanged: integer("health_changed", { mode: "boolean" }).notNull().default(false),
    guardianFallback: integer("guardian_fallback", { mode: "boolean" }).notNull().default(false),
    guardianSnapshot: text("guardian_snapshot"),
    guardianPrevSnapshot: text("guardian_prev_snapshot"),
    certExpiresAt: text("cert_expires_at"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => [
    index("blocks_page_active_order_idx").on(t.pageId, t.isActive, t.orderIndex),
    index("blocks_page_section_idx").on(t.pageId, t.sectionId),
  ],
);

// ─── Themes ───────────────────────────────────────────
export const themes = sqliteTable("themes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),

  // Background
  backgroundType: text("background_type").notNull().default("gradient"), // solid, gradient, radial, mesh, image, pattern, aurora, animatedGradient
  backgroundValue: text("background_value").notNull().default("#1a1a2e,#16213e"),
  backgroundAngle: text("background_angle").notNull().default("160deg"),
  backgroundImageUrl: text("background_image_url").notNull().default(""),
  backgroundFit: text("background_fit").notNull().default("cover"), // cover, contain, tile
  backgroundPosition: text("background_position").notNull().default("50% 50%"),
  overlayColor: text("overlay_color").notNull().default("#000000"),
  overlayOpacity: text("overlay_opacity").notNull().default("0"),

  // Colors
  primaryColor: text("primary_color").notNull().default("#0f3460"),
  secondaryColor: text("secondary_color").notNull().default("#a78bfa"),
  cardBackground: text("card_background").notNull().default("rgba(255,255,255,0.06)"),
  cardBorderColor: text("card_border_color").notNull().default("rgba(167,139,250,0.16)"),
  textColor: text("text_color").notNull().default("#eaeaea"),
  mutedTextColor: text("muted_text_color").notNull().default("rgba(234,234,234,0.7)"),
  mode: text("mode").notNull().default("dark"), // dark, light (UI + Zod only accept these two)

  // Typography
  fontFamily: text("font_family").notNull().default("inter"),
  fontScale: text("font_scale").notNull().default("md"), // sm, md, lg
  fontWeight: text("font_weight").notNull().default("600"),
  letterSpacing: text("letter_spacing").notNull().default("0"),
  /**
   * Optional second font for link cards only ("", or a bundled id like
   * "playfair" / an uploaded ref "custom:<id>"). Empty = cards inherit
   * the site font (--lb-font), the behavior before this column existed.
   */
  cardFontFamily: text("card_font_family").notNull().default(""),

  // Card
  linkStyle: text("link_style").notNull().default("glass"), // rounded, sharp, glass, pill, outline, neon
  animationType: text("animation_type").notNull().default("lift"), // lift, scale, none
  radius: text("radius").notNull().default("auto"),
  buttonSize: text("button_size").notNull().default("md"), // sm, md, lg
  borderWidth: text("border_width").notNull().default("1px"),
  shadowStrength: text("shadow_strength").notNull().default("medium"), // none, subtle, medium, strong
  hoverEffect: text("hover_effect").notNull().default("lift"), // lift, scale, glow, none

  // Layout
  containerWidth: text("container_width").notNull().default("standard"), // narrow, standard, wide
  alignment: text("alignment").notNull().default("center"), // left, center, right
  density: text("density").notNull().default("normal"), // compact, normal, relaxed

  // Effects
  glow: text("glow").notNull().default("false"),
  glowColor: text("glow_color").notNull().default("#a78bfa"),
  blur: text("blur").notNull().default("8px"),
  noise: text("noise").notNull().default("false"),

  // Profile styling (1.3)
  avatarShape: text("avatar_shape").notNull().default("circle"), // circle, squircle, rounded, square
  avatarBorder: text("avatar_border").notNull().default("solid"), // solid, gradient, glow, ring, none
  avatarFloat: text("avatar_float").notNull().default("false"),
  // Avatar diameter in px as a string ("96"). "auto" = the pre-slider
  // behavior (a shape-aware default the resolver computes).
  avatarSize: text("avatar_size").notNull().default("auto"),
  // Divider element (#87) — per-theme divider styling. divider_color is a
  // raw CSS color or "" (= inherit --lb-card-border, the pre-column look).
  dividerStyle: text("divider_style").notNull().default("solid"), // solid, dashed, dotted, gradient
  dividerColor: text("divider_color").notNull().default(""),
  dividerThickness: text("divider_thickness").notNull().default("1"), // 1–8 (px)
  dividerWidth: text("divider_width").notNull().default("100"), // 20–100 (%)
  profileLayout: text("profile_layout").notNull().default("classic"), // classic, hero, banner
  textAnimation: text("text_animation").notNull().default("none"), // none, typewriter, gradient-flow

  // Meta
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(false),
  isPreset: integer("is_preset", { mode: "boolean" }).notNull().default(false),
});

// ─── Custom fonts (uploaded woff2/woff, #82) ──────────
export const customFonts = sqliteTable("custom_fonts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** User-supplied display name ("Brand Sans"). */
  name: text("name").notNull(),
  /** CSS font-family name: "LB Custom <id>". Numeric, never user-typed. */
  family: text("family").notNull(),
  /** Original filename for the UI ("acme-corp.woff2"). */
  filename: text("filename").notNull(),
  /** Public URL of the stored file: /api/uploads/<hex>.woff2 */
  url: text("url").notNull(),
  /** File size in bytes (for the "heavy font" hint in the UI). */
  sizeBytes: integer("size_bytes").notNull().default(0),
  /** woff2 or woff — controls the @font-face format() hint. */
  format: text("format").notNull().default("woff2"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── Analytics ────────────────────────────────────────
export const analyticsPageviews = sqliteTable("analytics_pageviews", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  pageId: integer("page_id"),
  date: text("date").notNull().default(sql`(date('now'))`),
  visitorHash: text("visitor_hash").notNull(),
  referrer: text("referrer"),
  country: text("country"),
  deviceType: text("device_type"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const analyticsClicks = sqliteTable("analytics_clicks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  linkId: integer("link_id").notNull().references(() => blocks.id, { onDelete: "cascade" }),
  visitorHash: text("visitor_hash").notNull(),
  referrer: text("referrer"),
  // #93: distinguish popup opens from real outbound clicks. Existing rows
  // and all classic navigation clicks stay 'click' (the default).
  eventType: text("event_type").notNull().default("click"), // click | open
  // #81: which A/B variant a click landed on ('A' | 'B'). NULL = the link
  // had no test active for this click (or predates the column). Permanent
  // history: promote-to-winner archives the test but never rewrites rows.
  variant: text("variant"),
  // Multi-CTA: which popup button (/go?b=<id>) the click came from. NULL =
  // classic link click, popup open, or a legacy single CTA without ?b.
  ctaId: integer("cta_id"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── CTA vanity-slug map (migration 0049) ────────────────────────────────────
// Indexed /go/<slug> resolution + the UNIQUE race backstop for the shared
// /go namespace. slug is the PRIMARY KEY, so two concurrent saves claiming
// the same slug collide at the DB level instead of racing past the pre-check.
// Rows are maintained by syncCtaSlugMap() on every cta_config write (admin
// action, REST v1, api-links) and rebuilt by backup restore; link deletes
// cascade. Lookups go through this table only, which is why every write
// path MUST sync (see cta-slugs.ts).
export const ctaSlugMap = sqliteTable("cta_slug_map", {
  slug: text("slug").primaryKey(),
  linkId: integer("link_id")
    .notNull()
    .references(() => blocks.id, { onDelete: "cascade" }),
  buttonId: integer("button_id").notNull(),
});

// ─── Subscribers (email capture) ──────────────────────
export const subscribers = sqliteTable("subscribers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().unique(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  consentAt: text("consent_at"),
  consentText: text("consent_text"),
  /**
   * Email capture V2: which form produced the signup ("Title (#id)").
   * NULL = legacy capture path or pre-feature rows.
   */
  source: text("source"),
});

// ─── Webhook notifications (#13) ──────────────────────
// Per-page webhook configs. A NULL threshold = that metric is off for the
// config. Delivery attempts (including failures) land in
// notification_deliveries, which also provides milestone dedupe via
// (config_id, dedupe_key).
export const notificationConfigs = sqliteTable("notification_configs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // NULL = instance-wide config (subscribers, admin feed, update ping,
  // weekly digest). Non-NULL = page milestone config.
  pageId: integer("page_id").references(() => pages.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  provider: text("provider").notNull().default("discord"), // discord | slack | telegram | ntfy | generic
  /** CSV of subscribed event types (see NOTIFICATION_EVENT_KINDS). */
  events: text("events").notNull().default("milestones"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  clicksThreshold: integer("clicks_threshold"),
  viewsThreshold: integer("views_threshold"),
  // Intake forms (#125): per-submission immediate webhook toggle and the
  // milestone threshold on the page's total submission count (NULL = never).
  formNotifyEach: integer("form_notify_each").notNull().default(0),
  formSubmissionsThreshold: integer("form_submissions_threshold"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const notificationDeliveries = sqliteTable("notification_deliveries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  configId: integer("config_id")
    .notNull()
    .references(() => notificationConfigs.id, { onDelete: "cascade" }),
  dedupeKey: text("dedupe_key").notNull(),
  provider: text("provider").notNull(),
  status: text("status").notNull().default("failed"), // pending | success | failed
  httpStatus: integer("http_status"),
  attempt: integer("attempt").notNull().default(1),
  error: text("error"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── Intake forms (#125) ─────────────────────────────────────────────────────
export const forms = sqliteTable("forms", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  pageId: integer("page_id")
    .notNull()
    .references(() => pages.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  submitLabel: text("submit_label"),
  successMessage: text("success_message"),
  // Position in the page flow: same (section, order) scheme as links.
  sectionId: integer("section_id"), // FK to link_sections.id (app-level, like links)
  orderIndex: integer("order_index").notNull().default(0),
  /**
   * #125 placement: 'flow' = between cards (bar that opens a popup),
   * 'footer' = rendered in the footer zone (inline or popup per displayMode).
   */
  placement: text("placement").notNull().default("flow"),
  /** Footer rendering choice ('popup' | 'inline'). Ignored for placement='flow'. */
  displayMode: text("display_mode").notNull().default("popup"),
  /**
   * Email capture V2: 'standard' = regular intake form; 'subscribe' = the
   * page's footer subscribe form. Renders with the legacy EmailCapture look
   * on the public page (kind-aware registry path), gated by the page's
   * emailCapture toggle; otherwise a normal builder-editable form row.
   */
  kind: text("kind").notNull().default("standard"),
  /** NULL = keep forever (default). Set = auto-delete submissions older than N days. */
  autoPruneDays: integer("auto_prune_days"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

export const formFields = sqliteTable("form_fields", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  formId: integer("form_id")
    .notNull()
    .references(() => forms.id, { onDelete: "cascade" }),
  // text | textarea | email | phone | url | number | date | dropdown | radio | checkboxes | file | consent
  type: text("type").notNull(),
  label: text("label").notNull(),
  placeholder: text("placeholder"),
  helpText: text("help_text"),
  required: integer("required", { mode: "boolean" }).notNull().default(false),
  /** JSON array of choice strings (dropdown/radio/checkboxes only). */
  options: text("options"),
  maxLength: integer("max_length"),
  /** JSON: { accept: string[], maxSizeMb: number } (file only). */
  fileConfig: text("file_config"),
  /** #125 email opt-in: submissions that fill this email field also upsert
   *  into the subscribers table. 0 = plain data collection. */
  subscribeOptin: integer("subscribe_optin", { mode: "boolean" }).notNull().default(false),
  orderIndex: integer("order_index").notNull().default(0),
});

export const formSubmissions = sqliteTable("form_submissions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  formId: integer("form_id")
    .notNull()
    .references(() => forms.id, { onDelete: "cascade" }),
  /** JSON map: field id -> answer (file answers hold their upload path). */
  data: text("data").notNull(),
  /** Reuses the analytics visitor hashing — never a raw IP. */
  visitorHash: text("visitor_hash"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── Link tags (v1.7) ─────────────────────────────────
// Free-form labels typed inline in the link dialog; a tag is created on
// first use and tags are instance-wide across all pages. One row per
// link+tag (UNIQUE pair); deleting a link cascades. Tags never render on
// the public page.
export const linkTags = sqliteTable(
  "link_tags",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    linkId: integer("link_id")
      .notNull()
      .references(() => blocks.id, { onDelete: "cascade" }),
    /** Canonical (trimmed, lowercased) tag text — see src/lib/link-tags.ts. */
    tag: text("tag").notNull(),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => [unique("link_tags_link_id_tag").on(t.linkId, t.tag)],
);

// ─── Saved link filters (v1.7) ────────────────────────
// Saved links-page filter queries, PRIVATE per admin account (user_id FK,
// cascade on account delete). `query` is JSON ({ tags: string[] } — the
// tag-chip selection; shape extends if more filters land on the page).
// Never shared between accounts.
export const savedLinkFilters = sqliteTable("saved_link_filters", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  query: text("query").notNull(), // JSON
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// ─── Page snapshots (page versioning, v2 arc) ─────────
// Point-in-time content snapshots of one page, taken manually and
// automatically before major edits (restore itself snapshots first, so
// every restore stays undoable). `payload` carries the full content
// state (page content columns, sections, blocks of every type, forms +
// form_fields) — see src/lib/page-snapshot.ts for the shape and
// src/server/queries/page-snapshots.ts for capture/restore. Retention
// is capped per page (MAX_SNAPSHOTS_PER_PAGE, pruned on create).
// Deleting a page cascades its history; deleting a user only detaches
// the attribution (actor_username-style snapshots stay out — the list
// reads attribution live, so it degrades to no name instead of drifting).
export const pageSnapshots = sqliteTable(
  "page_snapshots",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pageId: integer("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    /** manual | pre_restore | auto (future editor/bulk-op hooks). */
    reason: text("reason").notNull().default("manual"),
    /** Optional free-form name shown in the history list. */
    label: text("label"),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    /** JSON PageSnapshotPayload — the full content state. */
    payload: text("payload").notNull(),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => [index("page_snapshots_page_id_idx").on(t.pageId, t.id)],
);

// ─── Meta (internal) ──────────────────────────────────
export const meta = sqliteTable("_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
