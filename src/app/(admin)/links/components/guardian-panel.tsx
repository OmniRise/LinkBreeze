"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { checkLinkNow } from "@/server/actions/guardian";
import type { GuardianCheckInfo } from "@/server/actions/guardian";
import type { LinkRow } from "@/server/queries";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ShieldCheck, Play, TriangleAlert } from "lucide-react";
import {
  parseGuardianSnapshot,
  snapshotDiff,
  snapshotsDiffer,
  isCertExpiringSoon,
} from "@/lib/guardian-schedule";

/**
 * Link-guardian panel inside the link dialog (v1.7).
 *
 * Editing-only. Shows: health status chip + last check time, the per-link
 * fallback toggle (a plain form checkbox — rides the dialog's FormData and
 * the updateLink tri-state), SSL expiry when known, and the old-vs-new
 * destination diff when the guardian detected a change. "Check now" runs
 * the check synchronously and renders the fresh facts returned by the
 * action (the row state behind the dialog only refreshes with the router).
 */
export function GuardianPanel({ link }: { link: LinkRow }) {
  const t = useTranslations("linksPage");
  const router = useRouter();

  const [checking, setChecking] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Local mirror of the row's guardian facts — seeded from the row, replaced
  // by the action's response after a successful "check now".
  const [info, setInfo] = React.useState<GuardianCheckInfo>({
    healthStatus: link.healthStatus ?? null,
    healthCheckedAt: link.healthCheckedAt ?? null,
    healthChanged: link.healthChanged ?? false,
    certExpiresAt: link.certExpiresAt ?? null,
    guardianSnapshot: link.guardianSnapshot ?? null,
    guardianPrevSnapshot: link.guardianPrevSnapshot ?? null,
  });

  const handleCheckNow = async () => {
    setChecking(true);
    setError(null);
    try {
      const res = await checkLinkNow(link.id);
      if (!res.success) {
        setError(res.error ?? t("guardianCheckFailed"));
        return;
      }
      setInfo({
        healthStatus: res.healthStatus,
        healthCheckedAt: res.healthCheckedAt,
        healthChanged: res.healthChanged,
        certExpiresAt: res.certExpiresAt,
        guardianSnapshot: res.guardianSnapshot,
        guardianPrevSnapshot: res.guardianPrevSnapshot,
      });
      router.refresh();
    } finally {
      setChecking(false);
    }
  };

  const CHIP_KEYS = {
    ok: "guardianChipOk",
    broken: "guardianChipBroken",
    cert_expired: "guardianChipCert",
    unknown: "guardianChipUnknown",
  } as const;
  const chip = (() => {
    switch (info.healthStatus) {
      case "ok":
        return { key: "ok" as const, cls: "text-emerald-600" };
      case "broken":
        return { key: "broken" as const, cls: "text-destructive" };
      case "cert_expired":
        return { key: "cert_expired" as const, cls: "text-amber-600" };
      case "unknown":
        return { key: "unknown" as const, cls: "text-muted-foreground" };
      default:
        return null;
    }
  })();

  const snapshot = parseGuardianSnapshot(info.guardianSnapshot);
  const prevSnapshot = parseGuardianSnapshot(info.guardianPrevSnapshot);
  const showDiff = info.healthChanged && snapshotsDiffer(prevSnapshot, snapshot);
  const diff = showDiff ? snapshotDiff(prevSnapshot, snapshot) : [];

  const FIELD_KEYS = {
    finalUrl: "guardianFieldFinalUrl",
    title: "guardianFieldTitle",
    ogImage: "guardianFieldOgImage",
  } as const;

  const certDate = info.certExpiresAt ? info.certExpiresAt.slice(0, 10) : null;
  // Purity-safe: the clock read lives in the lib helper (no inline
  // Date.now() in the component).
  const certSoon = isCertExpiringSoon(info.certExpiresAt);

  return (
    <div className="rounded-xl border border-border">
      <div className="flex items-center justify-between gap-2 rounded-t-xl bg-accent/50 px-3.5 py-2.5">
        <span className="flex items-center gap-2 text-sm font-medium">
          <ShieldCheck aria-hidden className="size-4 text-muted-foreground" />
          {t("guardianTitle")}
        </span>
        {chip ? (
          <Badge variant="outline" className={`shrink-0 ${chip.cls}`}>
            {t(CHIP_KEYS[chip.key])}
          </Badge>
        ) : (
          <span className="text-xs text-muted-foreground">{t("guardianNeverChecked")}</span>
        )}
      </div>
      <div className="flex flex-col gap-3 border-t border-border px-3.5 py-3.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {info.healthCheckedAt ? (
            <span className="text-xs text-muted-foreground">
              {t("guardianCheckedAt", { time: info.healthCheckedAt })}
            </span>
          ) : null}
          {certDate ? (
            certSoon ? (
              <span className="flex items-center gap-1 text-xs text-amber-600">
                <TriangleAlert aria-hidden className="size-3" />
                {t("guardianCertExpiresSoon", { date: certDate })}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">
                {t("guardianCertExpires", { date: certDate })}
              </span>
            )
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto"
            onClick={handleCheckNow}
            disabled={checking}
            aria-label={t("guardianCheckNow")}
          >
            <Play aria-hidden className="size-3.5" />
            {checking ? t("guardianChecking") : t("guardianCheckNow")}
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}

        {showDiff ? (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-amber-600">
              <TriangleAlert aria-hidden className="size-3.5" />
              {t("guardianChangedLabel")}
            </p>
            <div className="mt-2 flex flex-col gap-1.5">
              {diff.map((d) => (
                <div key={d.field} className="text-xs">
                  <span className="font-medium">{t(FIELD_KEYS[d.field])}</span>
                  <div className="mt-0.5 text-muted-foreground">
                    <span className="mr-1 font-medium">{t("guardianOld")}:</span>
                    <span className="break-all">{d.from || "—"}</span>
                  </div>
                  <div className="text-foreground">
                    <span className="mr-1 font-medium">{t("guardianNew")}:</span>
                    <span className="break-all">{d.to || "—"}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <label className="flex items-start gap-3">
          {/* Plain checkbox: rides the dialog's FormData; the server action
              treats it as TRI-STATE (present = write, absent = unchanged). */}
          <input
            type="checkbox"
            name="guardianFallback"
            defaultChecked={link.guardianFallback ?? false}
            className="mt-0.5 size-4 accent-[var(--primary,theme(colors.violet.500))]"
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium leading-none">
              {t("guardianFallbackLabel")}
            </span>
            <span className="text-xs text-muted-foreground">
              {t("guardianFallbackHint")}
            </span>
          </span>
        </label>
      </div>
    </div>
  );
}
