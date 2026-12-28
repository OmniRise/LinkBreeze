import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import {
  getAllPages,
  getDefaultPage,
  getCapabilitiesForUser,
  getSettings,
} from "@/server/queries";
import {
  getInstanceNotificationConfig,
  getNotificationConfigByPage,
  getRecentDeliveries,
} from "@/server/queries/notifications";
import { maybeEmitWeeklyDigest } from "@/server/notifications/instance-events";
import { NotificationsCard } from "../settings/notifications-card";
import { SmtpCard } from "../settings/smtp-card";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

/**
 * Webhooks admin page (v1.7 wave 2): both webhook notification surfaces
 * moved out of the settings Integration tab onto their own page in the
 * sidebar settings group. Same data loads and cards as before — per-page
 * milestone webhooks (for the ?page= selected page, same switcher contract
 * as the rest of the admin) and the instance-wide opt-in webhook — with
 * clear translated section headers. The notifications server actions and
 * queries are untouched.
 */
export default async function WebhooksPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: pageParam } = await searchParams;
  const session = await getSession();
  if (!session) redirect("/login");

  const [allPages, defaultPage] = await Promise.all([
    getAllPages(),
    getDefaultPage(),
  ]);
  let activePage = defaultPage ?? allPages[0];
  if (pageParam) {
    const found = allPages.find((p) => p.id === Number(pageParam));
    if (found) activePage = found;
  }

  const t = await getTranslations("webhooks");

  // Per-page milestone webhook config + recent deliveries for the active
  // page, plus the instance-wide config — the exact loads the settings page
  // carried when these cards lived in its Integration tab.
  const notificationConfig = activePage
    ? await getNotificationConfigByPage(activePage.id)
    : null;
  const notificationDeliveries = notificationConfig
    ? await getRecentDeliveries(notificationConfig.id, 10)
    : [];
  const instanceConfig = await getInstanceNotificationConfig();
  const instanceDeliveries = instanceConfig
    ? await getRecentDeliveries(instanceConfig.id, 10)
    : [];
  // #13: weekly digest gate — throttled, opt-in, no-op without subscribers.
  // Moved here together with the cards (settings loads no longer trigger it).
  maybeEmitWeeklyDigest();

  // #130: the SMTP transport card is instance-admin only (it holds
  // credentials; members already get rejected by the saving action).
  const [{ caps }, allSettings] = await Promise.all([
    getCapabilitiesForUser(session.userId),
    getSettings(),
  ]);
  const canManageInstance = caps.manageInstance;
  const smtpInitial = {
    host: allSettings.smtpHost ?? "",
    port: allSettings.smtpPort ?? "",
    user: allSettings.smtpUser ?? "",
    pass: allSettings.smtpPass ?? "",
    from: allSettings.smtpFrom ?? "",
  };

  const slug = activePage?.slug || "u";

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

      {/* Email (SMTP) transport — #130, instance-admin only */}
      {canManageInstance ? (
        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">
              {t("smtpSection")}
            </h2>
            <p className="text-sm text-muted-foreground">
              {t("smtpSectionDesc")}
            </p>
          </div>
          <SmtpCard initial={smtpInitial} />
        </section>
      ) : null}

      {/* Per-page milestone webhooks */}
      <section className="flex flex-col gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">
            {t("pageSection")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("pageSectionDesc", { slug })}
          </p>
        </div>
        {activePage ? (
          <NotificationsCard
            pageId={activePage.id}
            initialConfig={notificationConfig}
            initialDeliveries={notificationDeliveries}
          />
        ) : null}
      </section>

      {/* Instance-wide webhook (opt-in kinds) */}
      <section className="flex flex-col gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">
            {t("instanceSection")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("instanceSectionDesc")}
          </p>
        </div>
        <NotificationsCard
          pageId={null}
          initialConfig={instanceConfig}
          initialDeliveries={instanceDeliveries}
        />
      </section>
    </div>
  );
}
