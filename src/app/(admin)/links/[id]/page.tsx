import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { getLocale } from "@/i18n/server";
import { formatNumber } from "@/i18n/format";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, MousePointerClick } from "lucide-react";
import {
  getAnalyticsRetentionDays,
  getCapabilitiesForUser,
  getLinkStats,
  getPageById,
  type AnalyticsRange,
} from "@/server/queries";
import { getSession } from "@/lib/auth";
import { canEditPage } from "@/lib/ownership";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { RangePicker } from "@/app/(admin)/dashboard/range-picker";
import { ClicksChart } from "./clicks-chart";
import { AbTestCard } from "./ab-test-card";
import { parseAbConfig } from "@/lib/ab-test";

export const dynamic = "force-dynamic";

const VALID: AnalyticsRange[] = ["7d", "30d", "90d"];
function parseRange(v?: string): AnalyticsRange {
  return (VALID as string[]).includes(v || "") ? (v as AnalyticsRange) : "30d";
}

export default async function LinkDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ range?: string }>;
}) {
  const t = await getTranslations("linkDetail");
  const locale = await getLocale();
  const [{ id: idParam }, { range: rangeParam }] = await Promise.all([
    params,
    searchParams,
  ]);
  const linkId = Number(idParam);
  if (!Number.isFinite(linkId)) notFound();

  // #124: the detail view (click stats + A/B config) is page-scoped data.
  // Resolve the link's page and require the actor may EDIT it — a member
  // can only open stats for links on their own page; notFound (not a
  // redirect) so ownership is never leaked either way.
  const session = await getSession();
  if (!session) redirect("/login");
  const { caps } = await getCapabilitiesForUser(session.userId);

  const range = parseRange(rangeParam);
  const [stats, retentionDays] = await Promise.all([
    getLinkStats(linkId, range),
    getAnalyticsRetentionDays(),
  ]);
  if (!stats) notFound();
  const linkPage = await getPageById(stats.link.pageId);
  if (!canEditPage(caps, session, linkPage)) notFound();

  const { link, totalClicks, clicksPerDay, topReferrers, variants, ctaClicks, directClicks } = stats;
  // #81: per-variant breakdown card — only when the link carries a valid
  // config (URL links; malformed JSON degrades to no card).
  const abConfig = link.type === "url" ? parseAbConfig(link.abConfig ?? null) : null;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/links"
          className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="size-4" />{t("backToLinks")}</Link>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {link.title}
        </h1>
        <p className="truncate text-sm text-muted-foreground">{link.url}</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <MousePointerClick className="size-4 text-lavender" />
          <span className="font-medium text-foreground">
            {formatNumber(totalClicks, locale)}
          </span>{" "}
          {`clicks in the last ${range.replace("d", "")} days${retentionDays > 0 ? ` (data kept ${retentionDays} days)` : ""}`}
        </div>
        <RangePicker current={range} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("clicksOverTime")}</CardTitle>
          <CardDescription>{t("dailyClicks")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ClicksChart data={clicksPerDay} locale={locale} />
        </CardContent>
      </Card>

      {/* Multi-CTA: which popup button was clicked. Only rendered when at
          least one click carried a button id. */}
      {ctaClicks.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("buttonClicks")}</CardTitle>
            <CardDescription>{t("buttonClicksDesc")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-3">
              {ctaClicks.map((r) => {
                const max = ctaClicks[0].count || 1;
                const pct = Math.round((r.count / max) * 100);
                return (
                  <li key={r.id} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="truncate">
                        {r.label}
                        {/* Vanity slug entry point, when the button has one:
                            same /go namespace the visitor can type directly. */}
                        {r.slug ? (
                          <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                            /go/{r.slug}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 font-medium tabular-nums">{r.count}</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-[var(--aurora-grad)]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </li>
                );
              })}
              {directClicks > 0 ? (
                <li className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="truncate">{t("directClicks")}</span>
                  <span className="shrink-0 font-medium tabular-nums">{directClicks}</span>
                </li>
              ) : null}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {/* #81: per-variant breakdown + lifecycle controls (URL links with a
          test; archived configs render as read-only history). */}
      {abConfig ? (
        <AbTestCard
          linkId={link.id}
          config={abConfig}
          clicksA={variants.a}
          clicksB={variants.b}
        />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("topReferrers")}</CardTitle>
          <CardDescription>{t("referrersDesc")}</CardDescription>
        </CardHeader>
        <CardContent>
          {topReferrers.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noReferrerData")}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {topReferrers.map((r) => {
                const max = topReferrers[0].count || 1;
                const pct = Math.round((r.count / max) * 100);
                return (
                  <li key={r.label} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="truncate">{r.label}</span>
                      <span className="shrink-0 font-medium tabular-nums">{r.count}</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-[var(--aurora-grad)]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
