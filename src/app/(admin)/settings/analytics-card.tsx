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
 * Structured analytics injection (v1.7): ONE analytics card per page.
 * The per-page provider dropdown + config fields autosave through
 * updatePageAction's tri-state analyticsProvider fields; the instance-wide
 * default lives folded inside the same card as a collapsed "Default for new
 * pages" section (<details>) writing the settings KV via updateSettings —
 * no second standalone card. Config is composed client-side into one JSON
 * hidden input — the action validates it against the registry before
 * anything is stored (or injected).
 *
 * Custom provider (v1.7 wave 2): accepts EITHER an http(s) script URL
 * (CSP allowlist gains the host) OR a raw script snippet (injected exactly
 * like the legacy free-script field; CSP untouched). The two fields are
 * mutually exclusive in the UI — typing in one clears the other — and the
 * server rejects a payload carrying both.
 */

const SELECT_CLASSES =
  "h-9 rounded-lg border border-input bg-transparent px-2 text-sm text-foreground outline-none transition-colors [color-scheme:light] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:[color-scheme:dark]";

const TEXTAREA_CLASSES =
  "min-h-[80px] w-full rounded-lg border border-input bg-transparent px-2.5 py-2 font-mono text-sm transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30";

/** Config keys the UI edits, per provider. */
const CONFIG_FIELDS: Record<AnalyticsProviderId, Array<"measurementId" | "domain" | "websiteId" | "baseUrl" | "siteId" | "scriptUrl" | "script">> = {
  ga4: ["measurementId"],
  plausible: ["domain"],
  umami: ["websiteId", "baseUrl"],
  fathom: ["siteId"],
  matomo: ["siteId", "baseUrl"],
  custom: ["scriptUrl", "script"],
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

/** Custom provider: typing in one mode's field clears the other's value —
 * the two modes are mutually exclusive server-side, keep the form honest. */
function clearCustomSibling(
  fields: Partial<Record<ConfigFieldKey, string>>,
  key: ConfigFieldKey,
  value: string,
): Partial<Record<ConfigFieldKey, string>> {
  const next = { ...fields, [key]: value };
  if (key === "scriptUrl" && value.trim() !== "") delete next.script;
  if (key === "script" && value.trim() !== "") delete next.scriptUrl;
  return next;
}

/** The provider's config inputs (shared by the per-page and default forms). */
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
      return (
        <>
          {input("scriptUrl", t("analyticsFieldScriptUrl"), t("analyticsHintScriptUrl"), "https://analytics.example.com/script.js")}
          <FormField
            label={t("analyticsFieldScriptSnippet")}
            htmlFor="analytics-custom-script"
            hint={t("analyticsHintScriptSnippet")}
          >
            <textarea
              id="analytics-custom-script"
              value={fields.script ?? ""}
              maxLength={2000}
              placeholder='<script defer src="https://…" async></script>'
              onChange={(e) => onChange("script", e.target.value)}
              className={TEXTAREA_CLASSES}
              spellCheck={false}
            />
          </FormField>
        </>
      );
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

/** Initial per-provider fields from a stored config JSON string. */
function initialFields(provider: string, configRaw: string | null) {
  return fieldsFromConfig(
    provider,
    parseStoredAnalyticsConfig(
      (ANALYTICS_PROVIDER_IDS as readonly string[]).includes(provider)
        ? (provider as AnalyticsProviderId)
        : "ga4",
      configRaw,
    ),
  );
}

// ── One analytics card: per-page provider + folded instance default ─────────

export function AnalyticsCard({
  pageId,
  slug,
  provider: initialProvider,
  configRaw,
  defaultProvider,
  defaultConfigRaw,
}: {
  pageId: number;
  slug: string;
  provider: string;
  configRaw: string | null;
  /** Instance-wide default (settings KV) for the collapsed section. */
  defaultProvider: string;
  defaultConfigRaw: string | null;
}) {
  const t = useTranslations("settings.integration");
  const tErr = useTranslations("errors");
  const savedAction = useSavedAction();

  // ── Per-page form (autosaved) ────────────────────────────────────────────
  const [provider, setProvider] = React.useState(initialProvider);
  const [fields, setFields] = React.useState<Partial<Record<ConfigFieldKey, string>>>(() =>
    initialFields(initialProvider, configRaw),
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

  // ── Instance-default form (collapsed section, explicit save) ─────────────
  const [defaultSel, setDefaultSel] = React.useState(defaultProvider);
  const [defaultFields, setDefaultFields] = React.useState<Partial<Record<ConfigFieldKey, string>>>(() =>
    initialFields(defaultProvider, defaultConfigRaw),
  );
  const [pending, setPending] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [defaultError, setDefaultError] = React.useState<string | null>(null);

  const defaultConfigJson = buildConfigJson(defaultSel, defaultFields);

  const handleDefaultSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setPending(true);
    void savedAction
      .run(updateSettings, fd)
      .then((res) => {
        if (res && res.success === false) {
          setDefaultError(localizeActionError(tErr, res.error));
          setSaved(false);
        } else {
          setDefaultError(null);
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
          {t("analyticsCardTitle", { slug })}
        </CardTitle>
        <CardDescription>{t("analyticsCardDesc")}</CardDescription>
      </CardHeader>

      {/* Per-page selection — autosaved. */}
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
              setFields((f) => clearCustomSibling(f, key, value));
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

      {/* Instance-wide default, folded inside the same card as a collapsed
          section — pages inherit it when their own selection is empty. Its
          form is a SIBLING of the autosaved form above (no nested forms). */}
      <CardContent className="pt-0">
        <details className="rounded-lg border border-border">
          <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
            {t("analyticsDefaultSection")}
          </summary>
          <div className="flex flex-col gap-4 px-3 pb-3 pt-1">
            <p className="text-xs text-muted-foreground">{t("analyticsDefaultDesc")}</p>
            <form onSubmit={handleDefaultSubmit} className="flex flex-col gap-4">
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="analyticsDefaultProvider" value={defaultSel} />
              <input type="hidden" name="analyticsDefaultConfig" value={defaultConfigJson} />
              <FormField label={t("analyticsProviderLabel")} htmlFor="analyticsDefaultProvider" hint={t("analyticsDefaultHint")}>
                <ProviderSelect
                  id="analyticsDefaultProvider"
                  value={defaultSel}
                  onChange={(v) => {
                    setDefaultSel(v);
                    setDefaultFields(fieldsFromConfig(v, null));
                  }}
                />
              </FormField>
              <ProviderFields
                provider={defaultSel}
                fields={defaultFields}
                onChange={(key, value) => {
                  setDefaultFields((f) => clearCustomSibling(f, key, value));
                }}
              />
              {defaultError ? (
                <p role="alert" className="text-xs text-destructive">
                  {defaultError}
                </p>
              ) : null}
              <div className="flex items-center gap-3">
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
              </div>
            </form>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
