"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { saveGuardianSettings, runGuardianNow } from "@/server/actions/guardian";
import { useSavedAction, useAutosavedForm } from "@/hooks/use-saved-action";
import { localizeActionError } from "@/lib/action-error-i18n";
import type { GuardianSchedule } from "@/lib/guardian-schedule";
import { ShieldCheck, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const SCHEDULES: readonly GuardianSchedule[] = ["off", "daily", "weekly"];

/**
 * Link guardian settings card (v1.7): request-triggered check schedule
 * (off/daily/weekly) + a manual "check all links now" button. Same shape as
 * the backups card: debounced autosave for the schedule (native select so
 * the autosaved FormData carries the value), immediate action for run-now.
 */
export function GuardianCard({
  schedule,
  lastRunAt,
}: {
  schedule: GuardianSchedule;
  lastRunAt: string | null;
}) {
  const t = useTranslations("settings.guardian");
  const tErr = useTranslations("errors");
  const router = useRouter();

  const savedAction = useSavedAction();
  const [runMsg, setRunMsg] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [running, setRunning] = React.useState(false);

  const { formRef, schedule: scheduleSave } = useAutosavedForm((formData) => {
    return savedAction.run(saveGuardianSettings, formData);
  });

  const handleRunNow = async () => {
    setRunMsg(null);
    setRunning(true);
    try {
      const res = await savedAction.run(runGuardianNow);
      setRunMsg(
        res.success
          ? { ok: true, text: t("runDone") }
          : { ok: false, text: localizeActionError(tErr, res.error) },
      );
      router.refresh();
    } finally {
      setRunning(false);
    }
  };

  const lastRunText = lastRunAt ? t("lastRun", { time: lastRunAt }) : t("never");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-5" />
          {t("title")}
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form ref={formRef}>
          <div className="flex flex-col gap-2">
            <Label htmlFor="guardian-schedule">{t("scheduleLabel")}</Label>
            {/* Native select: form-native so the autosaved FormData carries
                the value without wiring a headless component into it.
                color-scheme is scoped here (the app sets none globally) so
                the native dropdown list follows the theme — same shape as
                the backups card's frequency select. */}
            <select
              id="guardian-schedule"
              name="guardianSchedule"
              defaultValue={schedule}
              onChange={() => scheduleSave()}
              className="h-9 rounded-lg border border-input bg-transparent px-2 text-sm text-foreground outline-none transition-colors [color-scheme:light] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:[color-scheme:dark]"
            >
              {SCHEDULES.map((s) => (
                <option key={s} value={s} className="bg-background text-foreground">
                  {t(s)}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">{lastRunText}</p>
          </div>
        </form>

        <div className="flex items-center gap-3">
          <Button type="button" variant="outline" size="sm" onClick={handleRunNow} disabled={running}>
            <Play className="size-4" />
            {running ? t("running") : t("runNow")}
          </Button>
          {runMsg ? (
            <p
              role={runMsg.ok ? "status" : "alert"}
              className={
                runMsg.ok ? "text-xs text-emerald-600" : "text-xs text-destructive"
              }
            >
              {runMsg.text}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
