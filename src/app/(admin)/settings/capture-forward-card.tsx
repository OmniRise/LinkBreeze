"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { localizeActionError } from "@/lib/action-error-i18n";
import { useAutosavedForm, useSavedAction } from "@/hooks/use-saved-action";
import {
  saveCaptureForwardAction,
  testCaptureForwardAction,
} from "@/server/actions/settings";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";

const inputClasses =
  "h-9 rounded-lg border border-input bg-transparent px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export interface CaptureForwardCardProps {
  /** Current settings-KV config, pre-parsed for the form fields. */
  initial: {
    /** "" | "webhook" | "listmonk". */
    provider: string;
    url: string;
    username: string;
    apiKey: string;
    listIds: string;
  };
}

/**
 * Subscriber forwarding card (#12, Settings → Data — instance-admin only).
 * Forwards new email-capture subscriptions to an external provider: a
 * generic webhook or the Listmonk API. Double opt-in is respected by
 * construction (payloads never mark the subscription confirmed; Listmonk
 * requests never set preconfirm_subscriptions). Autosaved like the SMTP
 * card; Send test flushes the save and then pushes a synthetic subscriber
 * through the real config, reporting the outcome inline.
 */
export function CaptureForwardCard({ initial }: CaptureForwardCardProps) {
  const t = useTranslations("settings.captureForward");
  const tErr = useTranslations("errors");
  const savedAction = useSavedAction();
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [provider, setProvider] = React.useState(initial.provider);
  const [testState, setTestState] = React.useState<
    { phase: "idle" } | { phase: "running" } | { phase: "done"; ok: boolean; detail: string | null }
  >({ phase: "idle" });

  const submit = React.useCallback(
    (fd: FormData) => {
      setSaveError(null);
      return savedAction.run(saveCaptureForwardAction, fd).then((res) => {
        if (!res.success) {
          setSaveError(localizeActionError(tErr, res.error));
          return false;
        }
        return true;
      });
    },
    [savedAction, tErr],
  );

  const { formRef, schedule, status } = useAutosavedForm(submit);

  const runTest = async () => {
    const form = formRef.current;
    if (!form) return;
    setTestState({ phase: "running" });
    const saved = await submit(new FormData(form));
    if (!saved) {
      setTestState({ phase: "done", ok: false, detail: null });
      return;
    }
    const res = await savedAction.run(testCaptureForwardAction);
    if (res.success) {
      setTestState({
        phase: "done",
        ok: !res.detail,
        detail: res.detail ?? null,
      });
    } else {
      setTestState({
        phase: "done",
        ok: false,
        detail: localizeActionError(tErr, res.error),
      });
    }
  };

  const isListmonk = provider === "listmonk";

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
          <input type="hidden" name="captureForwardProvider" value={provider} />

          <div className="flex flex-col gap-1.5">
            <label htmlFor="lb-forward-provider" className="text-sm font-medium">
              {t("provider")}
            </label>
            <select
              id="lb-forward-provider"
              value={provider}
              onChange={(e) => {
                setProvider(e.target.value);
                schedule();
              }}
              className={inputClasses}
            >
              <option value="">{t("providerOff")}</option>
              <option value="webhook">{t("providerWebhook")}</option>
              <option value="listmonk">{t("providerListmonk")}</option>
            </select>
          </div>

          {provider !== "" && (
            <>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="lb-forward-url" className="text-sm font-medium">
                  {isListmonk ? t("listmonkUrl") : t("url")}
                </label>
                <input
                  id="lb-forward-url"
                  name="forwardUrl"
                  type="url"
                  defaultValue={initial.url}
                  placeholder={
                    isListmonk ? t("listmonkUrlPlaceholder") : t("urlPlaceholder")
                  }
                  autoComplete="off"
                  className={inputClasses}
                  onChange={() => schedule()}
                />
              </div>

              {isListmonk && (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="lb-forward-username" className="text-sm font-medium">
                        {t("username")}
                      </label>
                      <input
                        id="lb-forward-username"
                        name="forwardUsername"
                        type="text"
                        defaultValue={initial.username}
                        autoComplete="off"
                        className={inputClasses}
                        onChange={() => schedule()}
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="lb-forward-api-key" className="text-sm font-medium">
                        {t("apiKey")}
                      </label>
                      <input
                        id="lb-forward-api-key"
                        name="forwardApiKey"
                        type="password"
                        defaultValue={initial.apiKey}
                        autoComplete="new-password"
                        className={inputClasses}
                        onChange={() => schedule()}
                      />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="lb-forward-list-ids" className="text-sm font-medium">
                      {t("listIds")}
                    </label>
                    <input
                      id="lb-forward-list-ids"
                      name="forwardListIds"
                      type="text"
                      defaultValue={initial.listIds}
                      placeholder="2,7"
                      autoComplete="off"
                      className={inputClasses}
                      onChange={() => schedule()}
                    />
                    <p className="text-xs text-muted-foreground">{t("listIdsHint")}</p>
                  </div>
                  <p className="text-xs text-muted-foreground">{t("listmonkHint")}</p>
                </>
              )}

              {!isListmonk && (
                <p className="text-xs text-muted-foreground">{t("webhookHint")}</p>
              )}
            </>
          )}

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

        {provider !== "" && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void runTest()}
              disabled={testState.phase === "running"}
            >
              {testState.phase === "running" ? t("testing") : t("test")}
            </Button>
            {testState.phase === "done" ? (
              testState.ok ? (
                <span className="text-xs text-success" role="status">
                  {t("testOk")}
                </span>
              ) : (
                <span className="text-xs text-destructive" role="alert">
                  {t("testFailed")}
                  {testState.detail ? `: ${testState.detail}` : ""}
                </span>
              )
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
