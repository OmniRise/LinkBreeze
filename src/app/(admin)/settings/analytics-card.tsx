"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Activity } from "lucide-react";
import { localizeActionError } from "@/lib/action-error-i18n";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { updateSettings } from "@/server/actions/settings";
import { updatePageAction } from "@/server/actions/pages";
import { useSavedAction, useAutosavedForm } from "@/hooks/use-saved-action";
import {
  ANALYTICS_PROVIDER_IDS,
  parseStoredAnalyticsConfig,
  type AnalyticsProviderConfig,
  type AnalyticsProviderId,
} from "@/lib/analytics-providers";

/**
 * Structured analytics injection (v1.7): provider dropdown + per-provider
 * id fields, the UI-configurable companion to the legacy raw-script field.
 * The instance-wide default card writes the settings KV; the per-page card
 * rides updatePageAction's tri-state analyticsProvider fields. Config is
 * composed client-side into one JSON hidden input — the action validates it
 * against the registry before anything is stored (or injected).
 */

const SELECT_CLASSES =
  "h-9 rounded-lg border border-input bg-transparent px-2 text-sm text-foreground outline-none transition-colors [color-scheme:light] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:[color-scheme:dark]";

/** Config keys the UI edits, per provider. */
const CONFIG_FIELDS: Record<AnalyticsProviderId, Array<"measurementId" | "domain" | "websiteId" | "baseUrl" | "siteId" | "scriptUrl">> = {
  ga4: ["measurementId"],
  plausible: ["domain"],
  umami: ["websiteId", "baseUrl"],
  fathom: ["siteId"],
  matomo: ["siteId", "baseUrl"],
  custom: ["scriptUrl"],
};

type ConfigFieldKey = (typeof CONFIG_FIELDS)[AnalyticsProviderId][number];

function fieldsFromConfig(
  provider: string,
  config: AnalyticsProviderConfig | null,
): Partial<Record<ConfigFieldKey, string>> {
  if (!config) return {};
  const out: Partial<Record<ConfigFieldKey, string>> = {};
  for (const key of CONFIG_FIELDS[provider as AnalyticsProviderId] ?? []) {
    const v = (config as unknown as Record<string, unknown>)[key];
    if (typeof v === "string" && v !== "") out[key] = v;
  }
  return out;
}

function buildConfigJson(provider: string, fields: Partial<Record<ConfigFieldKey, string>>): string {
  if (!(ANALYTICS_PROVIDER_IDS as readonly string[]).includes(provider)) return "";
  const payload: Record<string, string> = {};
  for (const key of CONFIG_FIELDS[provider as AnalyticsProviderId]) {
    const v = fields[key]?.trim();
    // baseUrl optional for umami only — absent means the vendor default;
    // every other field stays absent when empty (server validates required).
    if (v) payload[key] = v;
  }
  return Object.keys(payload).length > 0 ? JSON.stringify(payload) : "";
}

/** The provider's config inputs (shared by the per-page and default cards). */
function ProviderFields({
  provider,
  fields,
  onChange,
}: {
  provider: string;
  fields: Partial<Record<ConfigFieldKey, string>>;
  onChange: (key: ConfigFieldKey, value: string) => void;
}) {
  const t = useTranslations("settings.integration");
  if (!(ANALYTICS_PROVIDER_IDS as readonly string[]).includes(provider)) return null;

  const input = (key: ConfigFieldKey, label: string, hint: React.ReactNode, placeholder?: string, required = false) => (
    <FormField key={key} label={label} htmlFor={`analytics-${provider}-${key}`} hint={hint} required={required}>
      <Input
        id={`analytics-${provider}-${key}`}
        value={fields[key] ?? ""}
        placeholder={placeholder}
        onChange={(e) => onChange(key, e.target.value)}
        spellCheck={false}
        autoComplete="off"
      />
    </FormField>
  );

  switch (provider as AnalyticsProviderId) {
    case "ga4":
      return input("measurementId", t("analyticsFieldMeasurementId"), t("analyticsHintMeasurementId"), "G-XXXXXXXXXX", true);
    case "plausible":
      return input("domain", t("analyticsFieldDomain"), t("analyticsHintDomain"), "example.com", true);
    case "umami":
      return (
        <>
          {input("websiteId", t("analyticsFieldWebsiteId"), t("analyticsHintWebsiteId"), "01234567-89ab-cdef-0123-456789abcdef", true)}
          {input("baseUrl", t("analyticsFieldBaseUrl"), t("analyticsHintBaseUrl"), "https://analytics.umami.is")}
        </>
      );
    case "fathom":
      return input("siteId", t("analyticsFieldSiteId"), t("analyticsHintSiteId"), "ABCDEFGH", true);
    case "matomo":
      return (
        <>
          {input("siteId", t("analyticsFieldSiteId"), t("analyticsHintSiteId"), "1", true)}
          {input("baseUrl", t("analyticsFieldBaseUrl"), t("analyticsHintBaseUrl"), "https://analytics.example.com/matomo/", true)}
        </>
      );
    case "custom":
      return input("scriptUrl", t("analyticsFieldScriptUrl"), t("analyticsHintScriptUrl"), "https://analytics.example.com/script.js", true);
  }
}

function ProviderSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const t = useTranslations("settings.integration");
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={SELECT_CLASSES}>
      <option value="">{t("analyticsOptionInherit")}</option>
      <option value="off">{t("analyticsOptionOff")}</option>
      <option value="ga4">{t("analyticsOptionGa4")}</option>
      <option value="plausible">{t("analyticsOptionPlausible")}</option>
      <option value="umami">{t("analyticsOptionUmami")}</option>
      <option value="fathom">{t("analyticsOptionFathom")}</option>
      <option value="matomo">{t("analyticsOptionMatomo")}</option>
      <option value="custom">{t("analyticsOptionCustom")}</option>
    </select>
  );
}

// ── Per-page provider card ──────────────────────────────────────────────────

export function AnalyticsProviderCard({
  pageId,
  slug,
  provider: initialProvider,
  configRaw,
}: {
  pageId: number;
  slug: string;
  provider: string;
  configRaw: string | null;
}) {
  const t = useTranslations("settings.integration");
  const tErr = useTranslations("errors");
  const savedAction = useSavedAction();
  const [provider, setProvider] = React.useState(initialProvider);
  const [fields, setFields] = React.useState<Partial<Record<ConfigFieldKey, string>>>(() =>
    fieldsFromConfig(initialProvider, parseStoredAnalyticsConfig(
      (ANALYTICS_PROVIDER_IDS as readonly string[]).includes(initialProvider)
        ? (initialProvider as AnalyticsProviderId)
        : "ga4",
      configRaw,
    )),
  );
  const [error, setError] = React.useState<string | null>(null);

  const configJson = buildConfigJson(provider, fields);

  const { formRef, schedule, flushNow, status } = useAutosavedForm((fd: FormData) => {
    fd.set("pageId", String(pageId));
    return savedAction.run(updatePageAction, fd).then((res) => {
      if (res && res.success === false) {
        setError(localizeActionError(tErr, res.error));
      } else {
        setError(null);
      }
      return res;
    });
  });

  // Switching providers resets the fields: ids from one provider never ride
  // along under another provider's key.
  const changeProvider = (v: string) => {
    setProvider(v);
    setFields(
      fieldsFromConfig(
        v,
        v === initialProvider
          ? parseStoredAnalyticsConfig(
              (ANALYTICS_PROVIDER_IDS as readonly string[]).includes(v) ? (v as AnalyticsProviderId) : "ga4",
              configRaw,
            )
          : null,
      ),
    );
    schedule();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Activity className="size-5" />
          {t("analyticsCardTitle", { slug })}
        </CardTitle>
        <CardDescription>{t("analyticsCardDesc")}</CardDescription>
      </CardHeader>
      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault();
          flushNow();
        }}
        onBlurCapture={() => flushNow()}
      >
        <input type="hidden" name="analyticsProvider" value={provider} />
        <input type="hidden" name="analyticsProviderConfig" value={configJson} />
        <CardContent className="flex flex-col gap-4">
          <FormField label={t("analyticsProviderLabel")} htmlFor="analyticsProvider" hint={t("analyticsProviderHint")}>
            <ProviderSelect id="analyticsProvider" value={provider} onChange={changeProvider} />
          </FormField>
          <ProviderFields
            provider={provider}
            fields={fields}
            onChange={(key, value) => {
              setFields((f) => ({ ...f, [key]: value }));
              schedule();
            }}
          />
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </CardContent>
        <CardFooter>
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {status === "saving" ? t("saving") : status === "saved" ? t("analyticsSaved") : null}
          </span>
        </CardFooter>
      </form>
    </Card>
  );
}

// ── Instance-wide default card ──────────────────────────────────────────────

export function AnalyticsDefaultCard({
  slug,
  provider: initialProvider,
  configRaw,
}: {
  slug: string;
  provider: string;
  configRaw: string | null;
}) {
  const t = useTranslations("settings.integration");
  const tErr = useTranslations("errors");
  const savedAction = useSavedAction();
  const [provider, setProvider] = React.useState(initialProvider);
  const [fields, setFields] = React.useState<Partial<Record<ConfigFieldKey, string>>>(() =>
    fieldsFromConfig(initialProvider, parseStoredAnalyticsConfig(
      (ANALYTICS_PROVIDER_IDS as readonly string[]).includes(initialProvider)
        ? (initialProvider as AnalyticsProviderId)
        : "ga4",
      configRaw,
    )),
  );
  const [pending, setPending] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const configJson = buildConfigJson(provider, fields);

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setPending(true);
    void savedAction
      .run(updateSettings, fd)
      .then((res) => {
        if (res && res.success === false) {
          setError(localizeActionError(tErr, res.error));
          setSaved(false);
        } else {
          setError(null);
          setSaved(true);
          window.setTimeout(() => setSaved(false), 2000);
        }
      })
      .finally(() => setPending(false));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Activity className="size-5" />
          {t("analyticsDefaultTitle")}
        </CardTitle>
        <CardDescription>{t("analyticsDefaultDesc")}</CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit}>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="analyticsDefaultProvider" value={provider} />
        <input type="hidden" name="analyticsDefaultConfig" value={configJson} />
        <CardContent className="flex flex-col gap-4">
          <FormField label={t("analyticsProviderLabel")} htmlFor="analyticsDefaultProvider" hint={t("analyticsDefaultHint")}>
            <ProviderSelect
              id="analyticsDefaultProvider"
              value={provider}
              onChange={(v) => {
                setProvider(v);
                setFields(fieldsFromConfig(v, null));
              }}
            />
          </FormField>
          <ProviderFields
            provider={provider}
            fields={fields}
            onChange={(key, value) => setFields((f) => ({ ...f, [key]: value }))}
          />
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </CardContent>
        <CardFooter className="gap-3">
          <button
            type="submit"
            disabled={pending}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
          >
            {t("analyticsDefaultSave")}
          </button>
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {pending ? t("saving") : saved ? t("analyticsSaved") : null}
          </span>
        </CardFooter>
      </form>
    </Card>
  );
}
