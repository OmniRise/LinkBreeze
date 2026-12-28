"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { LanguageDropdown } from "@/components/language-dropdown";
import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  Check,
  ChevronRight,
  ChevronLeft,
  Loader2,
  DownloadCloud,
  Sparkles,
  User,
  Palette,
  Link2,
  LayoutTemplate,
  CircleSlash,
  Clapperboard,
  Briefcase,
  CalendarDays,
  Camera,
} from "lucide-react";
import {
  PAGE_TEMPLATES,
  type PageTemplateId,
} from "@/lib/page-templates";
import type { ThemeRow } from "@/server/queries";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { FormField } from "@/components/ui/form-field";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

interface SetupWizardProps {
  defaultUsername: string;
  themes: ThemeRow[];
  activeThemeId: number | null;
}

type Step = "credentials" | "profile" | "theme" | "template" | "done";

// Template card chrome per registry id: display icon + i18n keys in the
// `templates` namespace (narrow unions of that namespace's keys, so
// useTranslations stays fully type-checked). Template CONTENT lives in
// the registry — only these labels translate.
type TemplateLabelKey =
  | "templateCreator"
  | "templateBusiness"
  | "templateEvent"
  | "templatePortfolio"
  | "templateLinkHub";
type TemplateDescKey =
  | "templateCreatorDesc"
  | "templateBusinessDesc"
  | "templateEventDesc"
  | "templatePortfolioDesc"
  | "templateLinkHubDesc";

const TEMPLATE_META: Record<
  PageTemplateId,
  { nameKey: TemplateLabelKey; descKey: TemplateDescKey; icon: typeof Clapperboard }
> = {
  creator: { nameKey: "templateCreator", descKey: "templateCreatorDesc", icon: Clapperboard },
  business: { nameKey: "templateBusiness", descKey: "templateBusinessDesc", icon: Briefcase },
  event: { nameKey: "templateEvent", descKey: "templateEventDesc", icon: CalendarDays },
  portfolio: { nameKey: "templatePortfolio", descKey: "templatePortfolioDesc", icon: Camera },
  "link-hub": { nameKey: "templateLinkHub", descKey: "templateLinkHubDesc", icon: Link2 },
};

const STEPS: { id: Step; label: string; icon: typeof User }[] = [
  { id: "credentials", label: "Account", icon: User },
  { id: "profile", label: "Profile", icon: Sparkles },
  { id: "theme", label: "Theme", icon: Palette },
  { id: "template", label: "Content", icon: LayoutTemplate },
];

export function SetupWizard({
  defaultUsername,
  themes,
  activeThemeId,
}: SetupWizardProps) {
  const t = useTranslations("setup");
  const tCommon = useTranslations("common");
  const tTemplates = useTranslations("templates");
  const router = useRouter();
  const [step, setStep] = React.useState<Step>("credentials");
  const [selectedTheme, setSelectedTheme] = React.useState<number | null>(
    activeThemeId ?? themes[0]?.id ?? null,
  );

  // ── Step 1: credentials ──────────────────────────────────────────────
  // Uses fetch (not a server action) to avoid triggering Next.js RSC
  // revalidation, which would see userCount > 0 and redirect away before
  // the wizard can advance to step 2.
  const [credPending, setCredPending] = React.useState(false);
  const [credError, setCredError] = React.useState<string | null>(null);

  const handleCredSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setCredPending(true);
    setCredError(null);
    try {
      const form = e.currentTarget;
      const res = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: (form.username as HTMLInputElement).value,
          password: (form.password as HTMLInputElement).value,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setStep("profile");
      } else {
        setCredError(data.error);
      }
    } catch {
      setCredError(t("networkError"));
    } finally {
      setCredPending(false);
    }
  };

  // ── Step 2: profile ──────────────────────────────────────────────────
  const [profilePending, setProfilePending] = React.useState(false);
  const [profileError, setProfileError] = React.useState<string | null>(null);

  const handleProfileSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProfilePending(true);
    setProfileError(null);
    try {
      const form = e.currentTarget;
      const res = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: (form.displayName as HTMLInputElement).value,
          bio: (form.bio as HTMLInputElement).value,
          slug: (form.slug as HTMLInputElement).value,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setStep("theme");
      } else {
        setProfileError(data.error);
      }
    } catch {
      setProfileError(t("networkError"));
    } finally {
      setProfilePending(false);
    }
  };

  // ── Step 3: theme ────────────────────────────────────────────────────
  const [themePending, setThemePending] = React.useState(false);
  const [themeError, setThemeError] = React.useState<string | null>(null);

  const handleThemeSubmit = async () => {
    if (!selectedTheme) {
      setStep("template");
      return;
    }
    setThemePending(true);
    setThemeError(null);
    try {
      const res = await fetch("/api/onboarding", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ themeId: selectedTheme }),
      });
      const data = await res.json();
      if (data.success) {
        setStep("template");
      } else {
        setThemeError(data.error);
      }
    } catch {
      setThemeError(t("networkError"));
    } finally {
      setThemePending(false);
    }
  };

  // ── Step 4: content template ─────────────────────────────────────────
  // null = "Start blank" (skip the PATCH entirely).
  const [selectedTemplate, setSelectedTemplate] =
    React.useState<PageTemplateId | null>(null);
  const [templatePending, setTemplatePending] = React.useState(false);
  const [templateError, setTemplateError] = React.useState<string | null>(null);

  const handleTemplateSubmit = async () => {
    if (!selectedTemplate) {
      setStep("done");
      return;
    }
    setTemplatePending(true);
    setTemplateError(null);
    try {
      const res = await fetch("/api/onboarding", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId: selectedTemplate }),
      });
      const data = await res.json();
      if (data.success) {
        setStep("done");
      } else {
        setTemplateError(data.error);
      }
    } catch {
      setTemplateError(t("networkError"));
    } finally {
      setTemplatePending(false);
    }
  };

  // ── Step 4: done ─────────────────────────────────────────────────────
  const finishOnboarding = () => {
    router.push("/dashboard");
    router.refresh();
  };

  const currentIndex = STEPS.findIndex((s) => s.id === step);

  return (
    <div className="relative flex min-h-screen w-full items-center justify-center px-5 py-10">
      <LanguageDropdown className="absolute end-5 top-5 sm:end-8 sm:top-8" align="end" />
      <div className="w-full max-w-md aurora-rise">
        {/* Header */}
        <header className="mb-6 flex flex-col items-center text-center">
          <Image
            src="/logo-mark.svg"
            alt=""
            aria-hidden
            width={48}
            height={48}
            unoptimized
            className="mb-4 size-12"
            style={{ filter: "drop-shadow(0 0 24px rgba(124,58,237,0.45))" }}
          />
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
            {t("welcomeTitle")}
          </h1>
        </header>

        {/* Step indicator (hidden on credentials + done steps) */}
        {step !== "credentials" && step !== "done" && (
          <div className="mb-6 flex items-center justify-center gap-2">
            {STEPS.map((s, i) => {
              const Icon = s.icon;
              const isDone = i < currentIndex;
              const isActive = i === currentIndex;
              return (
                <React.Fragment key={s.id}>
                  {i > 0 && (
                    <div
                      className={`h-px w-6 ${isDone || isActive ? "bg-violet" : "bg-border"}`}
                    />
                  )}
                  <div
                    className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                      isActive
                        ? "bg-violet/15 text-violet"
                        : isDone
                          ? "text-violet"
                          : "text-muted-foreground"
                    }`}
                  >
                    {isDone ? (
                      <Check className="size-3" />
                    ) : (
                      <Icon className="size-3" />
                    )}
                    {s.label}
                  </div>
                </React.Fragment>
              );
            })}
          </div>
        )}

        {/* ── Step 1: Credentials ─────────────────────────────────────── */}
        {step === "credentials" && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("createAdminTitle")}</CardTitle>
              <p className="text-sm text-muted-foreground">{t("thisIsTheOnlyAccount")}</p>
            </CardHeader>
            <form onSubmit={handleCredSubmit}>
              <CardContent className="flex flex-col gap-4">
                <FormField label={t("username")} htmlFor="username" required>
                  <Input
                    id="username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    defaultValue={defaultUsername}
                    required
                    minLength={3}
                    autoFocus
                  />
                </FormField>
                <FormField
                  label={t("password")}
                  htmlFor="password"
                  required
                  hint={t("passwordHint")}
                  className="mb-4"
                >
                  <PasswordInput
                  labels={{
            show: tCommon("showPassword"),
            hide: tCommon("hidePassword"),
          }}
                    id="password"
                    name="password"
                    
                    autoComplete="new-password"
                    required
                    minLength={8}
                  />
                </FormField>
                {credError ? (
                  <p className="text-sm text-destructive">{credError}</p>
                ) : null}
              </CardContent>
              <CardFooter className="flex-col gap-3">
                <Button type="submit" className="w-full" disabled={credPending}>
                  {credPending ? (
                    <>
                      <Loader2 className="size-4 animate-spin" /> {t("creatingAccount")}
                    </>
                  ) : (
                    <>
                      {t("createAccount")} <ChevronRight className="size-4" />
                    </>
                  )}
                </Button>
                <p className="text-center text-xs text-muted-foreground">
                  {t("noEmailNote")}
                </p>
              </CardFooter>
            </form>
          </Card>
        )}

        {/* ── Step 2: Profile ─────────────────────────────────────────── */}
        {step === "profile" && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("setUpPage")}</CardTitle>
              <p className="text-sm text-muted-foreground">
                {t("profileStepNote")}
              </p>
            </CardHeader>
            <form onSubmit={handleProfileSubmit}>
              <CardContent className="flex flex-col gap-4">
                <FormField label={t("displayName")} htmlFor="displayName" required>
                  <Input
                    id="displayName"
                    name="displayName"
                    type="text"
                    placeholder={t("displayNamePlaceholder")}
                    required
                    maxLength={80}
                    autoFocus
                  />
                </FormField>
                <FormField label={t("bio")} htmlFor="bio" hint={t("bioHint")}>
                  <Input
                    id="bio"
                    name="bio"
                    type="text"
                    placeholder={t("bioPlaceholder")}
                    maxLength={300}
                  />
                </FormField>
                <FormField
                  label={t("pageUrl")}
                  htmlFor="slug"
                  required
                  hint={t("pageUrlHint")}
                >
                  <Input
                    id="slug"
                    name="slug"
                    type="text"
                    placeholder="jane-doe"
                    required
                    // Single backslash: JSX delivers it raw, and v-mode HTML
                    // pattern regexes require the dash escaped (a bare or
                    // double-escaped dash makes browsers drop the pattern).
                    pattern="[a-zA-Z0-9_\-]+"
                    maxLength={64}
                  />
                </FormField>
                {profileError ? (
                  <p className="text-sm text-destructive">{profileError}</p>
                ) : null}
              </CardContent>
              <CardFooter className="gap-3">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setStep("credentials")}
                >
                  <ChevronLeft className="size-4" /> {tCommon("back")}
                </Button>
                <Button type="submit" className="flex-1" disabled={profilePending}>
                  {profilePending ? (
                    <>
                      <Loader2 className="size-4 animate-spin" /> {t("saving")}
                    </>
                  ) : (
                    <>
                      {tCommon("next")} <ChevronRight className="size-4" />
                    </>
                  )}
                </Button>
              </CardFooter>
            </form>
          </Card>
        )}

        {/* ── Step 3: Theme ───────────────────────────────────────────── */}
        {step === "theme" && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("pickTheme")}</CardTitle>
              <p className="text-sm text-muted-foreground">{t("chooseStartingPoint")}</p>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-2">
                {themes.map((theme) => (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => setSelectedTheme(theme.id)}
                    className={`group relative overflow-hidden rounded-lg border-2 p-3 text-left transition ${
                      selectedTheme === theme.id
                        ? "border-violet ring-1 ring-violet"
                        : "border-border hover:border-muted-foreground/40"
                    }`}
                  >
                    {/* Mini preview */}
                    <div
                      className="mb-2 flex h-16 flex-col items-center justify-center rounded"
                      style={{
                        background:
                          theme.backgroundType === "solid" ||
                          theme.backgroundType === "aurora"
                            ? theme.backgroundValue ?? "#0a0820"
                            : `linear-gradient(135deg, ${theme.backgroundValue ?? "#0a0820"})`,
                      }}
                    >
                      <div
                        className="mb-1 size-4 rounded-full"
                        style={{ background: theme.primaryColor ?? "#7c5ff0" }}
                      />
                      <div className="flex w-full flex-col gap-0.5 px-2">
                        <div
                          className="h-0.5 w-full rounded-full"
                          style={{
                            background: theme.cardBackground ?? "rgba(255,255,255,0.15)",
                          }}
                        />
                        <div
                          className="h-0.5 w-3/4 rounded-full"
                          style={{
                            background: theme.cardBackground ?? "rgba(255,255,255,0.15)",
                          }}
                        />
                      </div>
                    </div>
                    <span className="text-xs font-medium text-foreground">
                      {theme.name}
                    </span>
                    {selectedTheme === theme.id && (
                      <div className="absolute right-2 top-2 rounded-full bg-violet p-0.5">
                        <Check className="size-3 text-white" />
                      </div>
                    )}
                  </button>
                ))}
              </div>
              {themeError ? (
                <p className="mt-3 text-sm text-destructive">{themeError}</p>
              ) : null}
            </CardContent>
            <CardFooter className="gap-3">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setStep("profile")}
              >
                <ChevronLeft className="size-4" /> {tCommon("back")}
              </Button>
              <Button
                type="button"
                className="flex-1"
                disabled={themePending}
                onClick={handleThemeSubmit}
              >
                {themePending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" /> {t("saving")}
                  </>
                ) : (
                  <>
                    {tCommon("next")} <ChevronRight className="size-4" />
                  </>
                )}
              </Button>
            </CardFooter>
          </Card>
        )}

        {/* ── Step 4: Content template ────────────────────────────────── */}
        {step === "template" && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("pickTemplate")}</CardTitle>
              <p className="text-sm text-muted-foreground">
                {t("templateStepNote")}
              </p>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedTemplate(null)}
                  className={`group relative overflow-hidden rounded-lg border-2 p-3 text-left transition ${
                    selectedTemplate === null
                      ? "border-violet ring-1 ring-violet"
                      : "border-border hover:border-muted-foreground/40"
                  }`}
                >
                  <div className="mb-2 flex h-10 items-center justify-center rounded bg-muted/40">
                    <CircleSlash className="size-4 text-muted-foreground" />
                  </div>
                  <span className="block text-xs font-medium text-foreground">
                    {t("startBlank")}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                    {t("startBlankDesc")}
                  </span>
                  {selectedTemplate === null && (
                    <div className="absolute right-2 top-2 rounded-full bg-violet p-0.5">
                      <Check className="size-3 text-white" />
                    </div>
                  )}
                </button>
                {PAGE_TEMPLATES.map((template) => {
                  const meta = TEMPLATE_META[template.id];
                  const Icon = meta.icon;
                  const selected = selectedTemplate === template.id;
                  return (
                    <button
                      key={template.id}
                      type="button"
                      onClick={() => setSelectedTemplate(template.id)}
                      className={`group relative overflow-hidden rounded-lg border-2 p-3 text-left transition ${
                        selected
                          ? "border-violet ring-1 ring-violet"
                          : "border-border hover:border-muted-foreground/40"
                      }`}
                    >
                      <div className="mb-2 flex h-10 items-center justify-center rounded bg-violet/10">
                        <Icon className="size-4 text-violet" />
                      </div>
                      <span className="block text-xs font-medium text-foreground">
                        {tTemplates(meta.nameKey)}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                        {tTemplates(meta.descKey)}
                      </span>
                      {selected && (
                        <div className="absolute right-2 top-2 rounded-full bg-violet p-0.5">
                          <Check className="size-3 text-white" />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
              {templateError ? (
                <p className="mt-3 text-sm text-destructive">{templateError}</p>
              ) : null}
            </CardContent>
            <CardFooter className="gap-3">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setStep("theme")}
              >
                <ChevronLeft className="size-4" /> {tCommon("back")}
              </Button>
              <Button
                type="button"
                className="flex-1"
                disabled={templatePending}
                onClick={handleTemplateSubmit}
              >
                {templatePending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />{" "}
                    {t("applyingTemplate")}
                  </>
                ) : (
                  <>
                    {t("finishSetup")} <Check className="size-4" />
                  </>
                )}
              </Button>
            </CardFooter>
          </Card>
        )}

        {/* ── Step 5: Done ────────────────────────────────────────────── */}
        {step === "done" && (
          <Card>
            <CardContent className="flex flex-col items-center gap-4 py-10 text-center">
              <div className="flex size-16 items-center justify-center rounded-full bg-violet/15">
                <Check className="size-8 text-violet" strokeWidth={2.5} />
              </div>
              <div>
                <h2 className="font-heading text-xl font-semibold">
                  {t('allSet')}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {t("pageLiveDesc")}
                </p>
              </div>
              <div className="flex w-full flex-col gap-2">
                <Button onClick={finishOnboarding} className="w-full">
                  <Link2 className="size-4" /> {t("goToDashboard")}
                </Button>
                <Button
                  variant="ghost"
                  className="w-full"
                  onClick={() => router.push("/settings?tab=data")}
                >
                  <DownloadCloud className="size-4" />{t("importYourExistingPage")}</Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
