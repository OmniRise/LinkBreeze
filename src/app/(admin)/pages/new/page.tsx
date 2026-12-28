"use client";

import * as React from "react";
import { localizeActionError } from "@/lib/action-error-i18n";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { ArrowLeft, Plus, Check, CircleSlash, Clapperboard, Briefcase, CalendarDays, Camera, Link2 } from "lucide-react";
import { applyTemplateAction } from "@/server/actions/templates";
import {
  PAGE_TEMPLATES,
  type PageTemplateId,
} from "@/lib/page-templates";
import { useSavedAction } from "@/hooks/use-saved-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import Link from "next/link";

// Card chrome per registry id — mirror of the wizard's TEMPLATE_META.
// Record<PageTemplateId, ...> makes the compiler force both surfaces to
// gain a new template at once.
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

export default function NewPageForm() {
  const t = useTranslations("pages");
  const tErr = useTranslations("errors");
  const tTemplates = useTranslations("templates");
  const router = useRouter();
  const savedAction = useSavedAction();
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  // Gallery choice: null = blank page (templateId submits as "").
  const [template, setTemplate] = React.useState<PageTemplateId | null>(null);

  const handleSubmit = (formData: FormData) => {
    setError(null);
    formData.set("templateId", template ?? "");
    startTransition(async () => {
      const res = await savedAction.run(applyTemplateAction, formData);
      if (res.success) {
        router.push(`/links?page=${res.pageId}`);
      } else {
        setError(localizeActionError(tErr, res.error));
      }
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div>
        <Link
          href="/links"
          className="mb-2 inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />{t("backToLinks")}</Link>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">{t("newPage")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("newPageDesc")}
        </p>
      </div>

      <form
        onSubmit={(e) => {
          // Opt out of React 19's post-action auto-reset of uncontrolled
          // inputs: a failed create must keep the typed slug/title/bio.
          // Native constraint validation still runs before the submit event.
          e.preventDefault();
          handleSubmit(new FormData(e.currentTarget));
        }}
        className="flex flex-col gap-6"
      >
        <Card>
          <CardHeader>
            <CardTitle>{t("detailsTitle")}</CardTitle>
            <CardDescription>{t("slugHint")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="slug">{t("slug")}</Label>
              <Input
                id="slug"
                name="slug"
                required
                maxLength={80}
                placeholder="music"
                className="max-w-xs"
              />
              <p className="text-xs text-muted-foreground">{t("slugCharsHint")}</p>
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="title">{t("titleOptional")}</Label>
              <Input
                id="title"
                name="title"
                maxLength={80}
                placeholder={t("titlePagePlaceholder")}
              />
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="bio">{t("bioOptional")}</Label>
              <Input
                id="bio"
                name="bio"
                maxLength={300}
                placeholder={t("bioPlaceholder")}
              />
            </div>
          </CardContent>
          <CardFooter className="gap-3">
            <Button type="submit" disabled={pending}>
              <Plus className="size-4" />
              {pending ? t("creating") : t("create")}
            </Button>
            {error ? (
              <span className="text-sm text-destructive">{error}</span>
            ) : null}
          </CardFooter>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("startFromTemplate")}</CardTitle>
            <CardDescription>{t("startFromTemplateDesc")}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => setTemplate(null)}
                aria-pressed={template === null}
                className={`group relative overflow-hidden rounded-lg border-2 p-3 text-left transition ${
                  template === null
                    ? "border-violet ring-1 ring-violet"
                    : "border-border hover:border-muted-foreground/40"
                }`}
              >
                <div className="mb-2 flex h-10 items-center justify-center rounded bg-muted/40">
                  <CircleSlash className="size-4 text-muted-foreground" />
                </div>
                <span className="block text-xs font-medium text-foreground">
                  {tTemplates("startBlank")}
                </span>
                <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                  {tTemplates("startBlankDesc")}
                </span>
                {template === null && (
                  <div className="absolute right-2 top-2 rounded-full bg-violet p-0.5">
                    <Check className="size-3 text-white" />
                  </div>
                )}
              </button>
              {PAGE_TEMPLATES.map((tpl) => {
                const meta = TEMPLATE_META[tpl.id];
                const Icon = meta.icon;
                const selected = template === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setTemplate(tpl.id)}
                    aria-pressed={selected}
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
          </CardContent>
        </Card>
      </form>
    </div>
  );
}
