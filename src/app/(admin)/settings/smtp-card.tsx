"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { localizeActionError } from "@/lib/action-error-i18n";
import { useAutosavedForm, useSavedAction } from "@/hooks/use-saved-action";
import { saveSmtpSettingsAction } from "@/server/actions/settings";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const inputClasses =
  "h-9 rounded-lg border border-input bg-transparent px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export interface SmtpCardProps {
  /** Current settings-KV values ("" = unset). */
  initial: {
    host: string;
    port: string;
    user: string;
    pass: string;
    from: string;
  };
}

/**
 * Outbound email transport card (#130, Webhooks page - instance-admin only).
 * The SMTP server config the Email (SMTP) notification provider rides.
 * Autosaved like the webhook cards: every input schedules, the flush
 * submits the form's live DOM values. The test-send button lives on the
 * notification cards (pick the Email provider, then Send test) so there is
 * exactly ONE path through the #13 delivery pipeline.
 */
export function SmtpCard({ initial }: SmtpCardProps) {
  const t = useTranslations("settings.smtp");
  const tErr = useTranslations("errors");
  const savedAction = useSavedAction();
  const [saveError, setSaveError] = React.useState<string | null>(null);

  const submit = React.useCallback(
    (fd: FormData) => {
      setSaveError(null);
      void savedAction.run(saveSmtpSettingsAction, fd).then((res) => {
        if (!res.success) setSaveError(localizeActionError(tErr, res.error));
      });
    },
    [savedAction, tErr],
  );

  const { formRef, schedule, status } = useAutosavedForm(submit);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          ref={formRef}
          onSubmit={(e) => {
            // Opt out of React 19's post-action auto-reset: a failed save
            // must keep the typed values.
            e.preventDefault();
            submit(new FormData(e.currentTarget));
          }}
          className="flex flex-col gap-4"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="lb-smtp-host" className="text-sm font-medium">
                {t("host")}
              </label>
              <input
                id="lb-smtp-host"
                name="smtpHost"
                type="text"
                defaultValue={initial.host}
                placeholder={t("hostPlaceholder")}
                autoComplete="off"
                className={inputClasses}
                onChange={() => schedule()}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="lb-smtp-port" className="text-sm font-medium">
                {t("port")}
              </label>
              <input
                id="lb-smtp-port"
                name="smtpPort"
                type="number"
                min={1}
                max={65535}
                step={1}
                defaultValue={initial.port}
                placeholder={t("portPlaceholder")}
                className={inputClasses}
                onChange={() => schedule()}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="lb-smtp-user" className="text-sm font-medium">
                {t("user")}
              </label>
              <input
                id="lb-smtp-user"
                name="smtpUser"
                type="text"
                defaultValue={initial.user}
                placeholder={t("userPlaceholder")}
                autoComplete="off"
                className={inputClasses}
                onChange={() => schedule()}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="lb-smtp-pass" className="text-sm font-medium">
                {t("password")}
              </label>
              <input
                id="lb-smtp-pass"
                name="smtpPass"
                type="password"
                defaultValue={initial.pass}
                autoComplete="new-password"
                className={inputClasses}
                onChange={() => schedule()}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="lb-smtp-from" className="text-sm font-medium">
              {t("from")}
            </label>
            <input
              id="lb-smtp-from"
              name="smtpFrom"
              type="email"
              defaultValue={initial.from}
              placeholder={t("fromPlaceholder")}
              autoComplete="off"
              className={inputClasses}
              onChange={() => schedule()}
            />
          </div>

          <p className="text-xs text-muted-foreground">{t("hint")}</p>

          {saveError ? (
            <span className="text-xs text-destructive" role="alert">
              {saveError}
            </span>
          ) : null}

          {/* Autosave status: idle | saving | saved (~2s) */}
          <p aria-live="polite" className="h-4 text-xs text-muted-foreground">
            {status === "saving" ? t("saving") : status === "saved" ? t("saved") : ""}
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
