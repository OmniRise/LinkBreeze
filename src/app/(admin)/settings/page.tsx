import { parseVCardExtra } from "@/lib/vcard-extra";
import { QrCode } from "lucide-react";
import { createHash } from "node:crypto";
import { AB_AUTO_PROMOTE_SETTING } from "@/lib/ab-test";
import {
  getAllPages,
  getDefaultPage,
  getAllThemes,
  getActiveTheme,
  getAnalyticsRetentionDays,
  getSetting,
  getAllSubscribers,
  getActiveLinks,
  getOidcSettingsRaw,
  getCapabilitiesForUser,
  listRoles,
} from "@/server/queries";
import { isUpdateCheckEnabled, getUpdateStatus } from "@/lib/update-check";
import { maybeRunScheduledBackup, getBackupOverview } from "@/server/backup-scheduler";
import { maybeRunScheduledGuardian, getGuardianStatus } from "@/server/guardian-scheduler";
import { formatTimeOfDay } from "@/lib/backup-schedule";
import { parseQrStyle } from "@/lib/qr-style";
import { getSession } from "@/lib/auth";
import { getUserById } from "@/server/queries";
import { getFormsForPageWithFields } from "@/server/queries/forms";
import { getApiKeyRecord } from "@/server/api-keys";
import { getApiUsage } from "@/lib/api-usage";
import { QrCard } from "./qr-card";
import { AnalyticsCard } from "./analytics-card";
import { ApiKeyCard } from "./api-key-card";
import { GeneralTab, IntegrationTab, AppearanceTab, CustomCssCard } from "./settings-tab-forms";
import { OgImageCard } from "./og-image-card";
import { ChangePasswordForm } from "./change-password-form";
import { TwoFactorCard } from "./two-factor-card";
import { OidcCard } from "./oidc-card";
import { SessionLimitsCard } from "./session-limits-card";
import { DataManager } from "./data-manager";
import { UpdateStatusCard } from "./update-status-card";
import { BackupsCard } from "./backups-card";
import { GuardianCard } from "./guardian-card";
import { SubscribersCard } from "./subscribers-card";
import { CaptureForwardCard } from "./capture-forward-card";
import {
  parseCaptureForwardKv,
  type ListmonkForwardConfig,
} from "@/lib/capture-forward";
import { MigrationWizard } from "@/components/admin/MigrationWizard";
import { SettingsTabs } from "./settings-tabs";
import { AboutCard } from "./about-card";
import { WalletStatusCard } from "./wallet-status-card";
import { getTranslations } from "next-intl/server";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const dynamic = "force-dynamic";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: pageParam } = await searchParams;
  const session = await getSession();
  const currentUser = session ? await getUserById(session.userId) : null;
  async function getTotpEnabled(): Promise<boolean> {
    return Boolean(currentUser?.totpEnabled);
  }

  const [allPages, defaultPage] = await Promise.all([
    getAllPages(),
    getDefaultPage(),
  ]);
  let activePage;
  if (pageParam) {
    activePage = allPages.find((p) => p.id === Number(pageParam));
  }
  if (!activePage) {
    activePage = defaultPage ?? allPages[0];
  }

  const [themes, active, updateCheckEnabled, retentionDays, subscribeFormId, subscribers, searchEngineHidden, abAutoPromote, analyticsDefaultProvider, analyticsDefaultConfig, captureForwardProviderRaw, captureForwardConfigRaw] = await Promise.all([
    getAllThemes(),
    getActiveTheme(),
    isUpdateCheckEnabled(),
    getAnalyticsRetentionDays(),
    // Email capture V2: the active page's subscribe-kind form id for the
    // "Manage subscribe form" link (consentText setting no longer surfaced
    // here — the form description is its editor).
    activePage
      ? getFormsForPageWithFields(activePage.id).then((forms) =>
          forms.find((f) => f.form.kind === "subscribe")?.form.id ?? null,
        )
      : Promise.resolve(null),
    getAllSubscribers(),
    getSetting("searchEngineHidden"),
    // #81 E.1: auto-promotion toggle (settings KV, default off).
    getSetting(AB_AUTO_PROMOTE_SETTING),
    // Structured analytics (v1.7): instance-wide default provider.
    getSetting("analyticsDefaultProvider"),
    getSetting("analyticsDefaultConfig"),
    // Capture forwarding (#12): external provider + normalized JSON config.
    getSetting("captureForwardProvider"),
    getSetting("captureForwardConfig"),
  ]);

  const slug = activePage?.slug || "u";
  const t = await getTranslations("settings");

  // Update status card (Data tab): installed vs latest on GitHub + website.
  const updateStatus = await getUpdateStatus();
  const oidcRaw = await getOidcSettingsRaw();
  const [sessionIdleRaw, sessionMaxRaw] = await Promise.all([
    getSetting("sessionIdleMinutes"),
    getSetting("sessionMaxHours"),
  ]);
  const roleRows = await listRoles();
  const canManageInstance = session
    ? (await getCapabilitiesForUser(session.userId)).caps.manageInstance
    : false;

  // Capture forwarding (#12): pre-parse the stored KV pair into the card's
  // form fields (null config = unconfigured; invalid KV fails closed and
  // the card just shows empty fields).
  const captureForwardKv = parseCaptureForwardKv(
    captureForwardProviderRaw,
    captureForwardConfigRaw,
  );
  const captureForwardListmonk =
    captureForwardKv?.provider === "listmonk"
      ? (captureForwardKv.config as ListmonkForwardConfig)
      : null;
  const captureForwardInitial = {
    provider: captureForwardKv?.provider ?? "",
    url:
      captureForwardKv?.config && "url" in captureForwardKv.config
        ? captureForwardKv.config.url
        : "",
    username: captureForwardListmonk?.username ?? "",
    apiKey: captureForwardListmonk?.apiKey ?? "",
    listIds: captureForwardListmonk ? captureForwardListmonk.listIds.join(",") : "",
  };

  // API key card (Security tab): NEVER ship the hash to the client — only
  // display metadata (prefix, timestamps, rotation-grace window). Grace
  // liveness is computed in getApiKeyRecord (server), NOT here, so render
  // stays pure (react-hooks/purity) and hydration is stable.
  const keyRecord = await getApiKeyRecord();
  const apiKeyRecord = keyRecord
    ? {
        prefix: keyRecord.prefix,
        createdAt: keyRecord.createdAt,
        lastUsedAt: keyRecord.lastUsedAt,
        graceActive: keyRecord.graceActive,
        graceUntil: keyRecord.graceActive ? keyRecord.prevExpiresAt : null,
      }
    : null;

  // #83: opportunistic scheduled-backup trigger on admin loads (quiet
  // instances whose owners log in but get no public traffic still back up).
  maybeRunScheduledBackup();
  // Link guardian (v1.7): same opportunistic contract, own throttle.
  maybeRunScheduledGuardian();
  const backupOverview = await getBackupOverview();
  const guardianStatus = await getGuardianStatus();

  // Cache-buster for the OG preview: a hash of every page input the rendered
  // card consumes (theme, display name/title, bio, avatar). ANY change to any
  // of them — theme pick, profile edits, avatar upload — yields a new version,
  // so the preview in the Appearance tab re-fetches without a manual reload.
  // Poster Hero (#83 follow-up): the auto card now renders the page's top
  // link titles, so link edits must bust the preview cache too.
  const ogLinkTitles = activePage
    ? (await getActiveLinks(activePage.id)).map((l) => l.title)
    : [];
  const ogPreviewVersion = createHash("sha1")
    .update(
      [
        activePage?.id ?? 0,
        activePage?.themeId ?? 0,
        activePage?.title ?? "",
        activePage?.bio ?? "",
        activePage?.avatarUrl ?? "",
        activePage?.ogImageUrl ?? "",
        activePage?.ogImagePosX ?? 0,
        ogLinkTitles.join("\u0001"),
      ].join("|"),
    )
    .digest("hex")
    .slice(0, 12);

  // Theme accent swatches offered as one-click QR colors (valid hex only).
  const qrThemePresets = Array.from(
    new Set(
      [active?.primaryColor, active?.secondaryColor]
        .filter((c): c is string => !!c && /^#[0-9a-fA-F]{6}$/.test(c))
        .map((c) => c.toLowerCase()),
    ),
  );

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t("title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t("subtitle", { slug })}
        </p>
      </div>

      <SettingsTabs
        allowed={canManageInstance ? undefined : ["security", "about"]}
        tabs={{
          general: (
            <GeneralTab
              pageId={activePage?.id}
              slug={slug}
              title={activePage?.seoTitle || ""}
              description={activePage?.seoDescription || ""}
              footerText={activePage?.footerText || ""}
              privacyPolicy={activePage?.privacyPolicy || ""}
              searchEngineHidden={searchEngineHidden === "true"}
              socialProofMode={activePage?.socialProofMode || "off"}
              socialProofPlacement={activePage?.socialProofPlacement || "header"}
              socialProofMin={activePage?.socialProofMin ?? 100}
              vcard={{
                organization: activePage?.vcardOrganization || "",
                jobTitle: activePage?.vcardJobTitle || "",
                email: activePage?.vcardEmail || "",
                phone: activePage?.vcardPhone || "",
                address: activePage?.vcardAddress || "",
              }}
              vcardExtra={parseVCardExtra(activePage?.vcardExtra ?? null)}
            />
          ),
          integration: (
            <div className="flex flex-col gap-4">
              <WalletStatusCard />
              <IntegrationTab
                pageId={activePage?.id}
                slug={slug}
                subscribeFormId={subscribeFormId}
                emailCapture={activePage?.emailCapture ?? false}
                shareEnabled={activePage?.shareEnabled ?? false}
              />
              {/* Structured analytics (v1.7, wave 2): ONE analytics card per
                  page — per-page provider + config, with the instance-wide
                  default folded inside as a collapsed section. Instance-admin
                  gated — provider scripts are page-injected. The legacy
                  analytics_script textarea is gone; its values migrated to
                  the 'custom' provider by migration 0051 and the field stays
                  writable server-side only. */}
              {canManageInstance && activePage ? (
                <AnalyticsCard
                  pageId={activePage.id}
                  slug={activePage.slug}
                  provider={activePage.analyticsProvider || ""}
                  configRaw={activePage.analyticsProviderConfig ?? null}
                  defaultProvider={analyticsDefaultProvider || ""}
                  defaultConfigRaw={analyticsDefaultConfig || null}
                />
              ) : null}
            </div>
          ),
          appearance: (
            <div className="flex flex-col gap-4">
              <AppearanceTab
                pageId={activePage?.id}
                slug={slug}
                customCss={activePage?.customCss || ""}
                faviconUrl={activePage?.faviconUrl || ""}
                themes={themes}
                activeThemeId={activePage?.themeId ?? active?.id ?? null}
              />
              {/* Social preview (OG) image — lives in the appearance tab */}
              {activePage ? (
                <OgImageCard
                  pageId={activePage.id}
                  slug={slug}
                  initialMode={activePage.ogImageMode ?? null}
                  initialUrl={activePage.ogImageUrl ?? null}
                  initialFit={activePage.ogImageFit ?? null}
                  initialPosX={activePage.ogImagePosX ?? null}
                  initialPosY={activePage.ogImagePosY ?? null}
                  initialZoom={activePage.ogImageZoom ?? null}
                  previewVersion={ogPreviewVersion}
                />
              ) : null}
              {/* QR Code customizer in appearance tab */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <QrCode className="size-5" />{t("qrTitle")}</CardTitle>
                  <CardDescription>
                    {t("qrCardDesc", { slug })}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <QrCard
                    pageId={activePage?.id}
                    slug={slug}
                    initialStyle={parseQrStyle(activePage?.qrSettings)}
                    avatarAvailable={Boolean(activePage?.avatarUrl)}
                    faviconAvailable={Boolean(activePage?.faviconUrl)}
                    themePresets={qrThemePresets}
                  />
                </CardContent>
              </Card>
              {/* Custom CSS — own container, bottom of the tab */}
              <CustomCssCard
                pageId={activePage?.id}
                slug={slug}
                customCss={activePage?.customCss || ""}
              />
            </div>
          ),
          security: (
            <div className="flex flex-col gap-4">
              <ChangePasswordForm />
              <TwoFactorCard enabled={await getTotpEnabled()} />
              {canManageInstance && (
                <ApiKeyCard record={apiKeyRecord} usage={getApiUsage()} />
              )}
              {canManageInstance && (
                <SessionLimitsCard
                  globalIdleMinutes={sessionIdleRaw ?? ""}
                  globalMaxHours={sessionMaxRaw ?? ""}
                />
              )}
              {canManageInstance && (
                <OidcCard
                  issuer={oidcRaw.issuer ?? ""}
                  clientId={oidcRaw.clientId ?? ""}
                  jit={oidcRaw.jit !== "off"}
                  mode={oidcRaw.mode === "replaces_local" ? "replaces_local" : "optional"}
                  secretSet={Boolean(process.env.OIDC_CLIENT_SECRET)}
                  groupClaim={oidcRaw.groupClaim ?? "groups"}
                  noGroupMatch={oidcRaw.noGroupMatch === "refuse" ? "refuse" : "default_role"}
                  groupRoleMap={oidcRaw.groupRoleMap ?? "[]"}
                  claimUsername={oidcRaw.claimUsername ?? ""}
                  claimEmail={oidcRaw.claimEmail ?? ""}
                  claimName={oidcRaw.claimName ?? ""}
                  claimFallback={oidcRaw.claimFallback === "1"}
                  roles={roleRows.map((r) => ({ id: r.id, name: r.name }))}
                />
              )}
            </div>
          ),
          data: (
            <div className="flex flex-col gap-4">
              <MigrationWizard pageId={activePage?.id ?? 0} />
              <SubscribersCard
                subscribers={subscribers}
                emailCaptureEnabled={activePage?.emailCapture ?? false}
              />
              {/* #12 capture forwarding — instance-level external-provider config */}
              {canManageInstance && (
                <CaptureForwardCard initial={captureForwardInitial} />
              )}
              <DataManager
                retentionDays={String(retentionDays)}
                updateCheckEnabled={updateCheckEnabled}
                abAutoPromoteEnabled={abAutoPromote === "on"}
              />
              {/* Scheduled backups (#83) — config + stored-backup list */}
              <BackupsCard
                enabled={backupOverview.config.enabled}
                frequency={backupOverview.config.frequency}
                timeOfDay={formatTimeOfDay(backupOverview.config.timeOfDayMinutes)}
                retention={backupOverview.config.retention}
                backups={backupOverview.backups}
                lastRunAt={backupOverview.lastRunAt}
                lastResult={backupOverview.lastResult}
                backupDir={backupOverview.backupDir}
                freeMb={backupOverview.freeMb}
                minFreeMb={backupOverview.minFreeMb}
              />
              {/* Link guardian (v1.7) — schedule + check-all-now */}
              <GuardianCard
                schedule={guardianStatus.schedule}
                lastRunAt={guardianStatus.lastRunAt}
              />
            </div>
          ),
          about: (
            <div className="flex flex-col gap-4">
              <AboutCard latestVersion={updateStatus.latestVersion} />
              <UpdateStatusCard
                initial={updateStatus}
                checksEnabled={updateCheckEnabled}
              />
            </div>
          ),
        }}
      />
    </div>
  );
}
