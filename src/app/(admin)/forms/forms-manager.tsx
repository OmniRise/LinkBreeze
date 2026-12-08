"use client";

import { useTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { Plus, ClipboardList, Copy, Trash2, Eye } from "lucide-react";

import {
  createFormAction,
  deleteFormAction,
  duplicateFormAction,
  setFormFieldsAction,
} from "@/server/actions/forms";

type FormsRow = {
  id: number;
  title: string;
  description: string | null;
  sectionId: number | null;
  placement: string;
  displayMode: string;
  fieldCount: number;
  submissionCount: number;
  unread: number;
};

/** Builder presets (#125): pre-filled field lists, fully editable after. */
const PRESETS: Record<string, Array<Record<string, unknown>>> = {
  blank: [],
  contact: [
    { type: "text", label: "Your name", required: true, maxLength: 100 },
    { type: "email", label: "Email address", required: true },
    { type: "textarea", label: "Message", required: true, maxLength: 1000 },
  ],
  newsletter: [
    { type: "email", label: "Email address", required: true, subscribeOptin: true },
    { type: "consent", label: "I agree to receive emails", required: true },
  ],
  feedback: [
    {
      type: "radio",
      label: "How would you rate this?",
      options: ["Great", "Good", "Okay", "Bad"],
    },
    { type: "textarea", label: "Feedback", required: true, maxLength: 1000 },
  ],
};

export function FormsManager({
  forms,
  pageId,
  pageSlug,
  sections,
}: {
  forms: FormsRow[];
  pageId: number;
  pageSlug: string;
  sections: Array<{ id: number; title: string }>;
}) {
  const t = useTranslations("forms");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onCreate = (formData: FormData) => {
    setError(null);
    formData.set("pageId", String(pageId));
    const preset = String(formData.get("preset") ?? "blank");
    startTransition(async () => {
      const result = await createFormAction(formData);
      if (!result.success) {
        setError(result.error);
        return;
      }
      const presetFields = PRESETS[preset] ?? [];
      if (presetFields.length > 0) {
        const fd = new FormData();
        fd.set("formId", String(result.id));
        fd.set("fields", JSON.stringify(presetFields));
        const fieldsResult = await setFormFieldsAction(fd);
        if (!fieldsResult.success) {
          // Form exists; land in the builder so the operator can fix fields.
          router.push(`/forms/${result.id}`);
          return;
        }
      }
      router.push(`/forms/${result.id}`);
    });
  };

  const onDuplicate = (formId: number) => {
    setError(null);
    const formData = new FormData();
    formData.set("formId", String(formId));
    startTransition(async () => {
      const result = await duplicateFormAction(formData);
      if (!result.success) setError(result.error);
      router.refresh();
    });
  };

  const onDelete = (formId: number) => {
    if (!window.confirm(t("deleteConfirm"))) return;
    setError(null);
    const formData = new FormData();
    formData.set("formId", String(formId));
    startTransition(async () => {
      const result = await deleteFormAction(formData);
      if (!result.success) setError(result.error);
      router.refresh();
    });
  };

  const placementLine = (form: FormsRow): string =>
    form.placement === "footer"
      ? `${t("placementFooter")} · ${form.displayMode === "inline" ? t("displayModeInline") : t("displayModePopup")}`
      : t("placementFlow");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">{t("title")}</h1>
          <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
        </div>
        {!creating ? (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
          >
            <Plus className="size-4" />
            {t("newForm")}
          </button>
        ) : null}
      </div>

      {creating ? (
        <form
          action={onCreate}
          className="flex flex-col gap-3 rounded-xl border bg-card p-4"
        >
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium" htmlFor="new-form-title">
              {t("formTitle")} *
            </label>
            <input
              id="new-form-title"
              name="title"
              required
              maxLength={120}
              className="rounded-lg border bg-background px-3 py-2 text-sm"
              autoFocus
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium" htmlFor="new-form-preset">
                {t("preset")}
              </label>
              <select
                id="new-form-preset"
                name="preset"
                defaultValue="blank"
                className="rounded-lg border bg-background px-3 py-2 text-sm"
              >
                <option value="blank">{t("presetBlank")}</option>
                <option value="contact">{t("presetContact")}</option>
                <option value="newsletter">{t("presetNewsletter")}</option>
                <option value="feedback">{t("presetFeedback")}</option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium" htmlFor="new-form-section">
                {t("section")}
              </label>
              <select
                id="new-form-section"
                name="sectionId"
                defaultValue=""
                className="rounded-lg border bg-background px-3 py-2 text-sm"
              >
                <option value="">{t("noSection")}</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium" htmlFor="new-form-placement">
                {t("placement")}
              </label>
              <select
                id="new-form-placement"
                name="placement"
                defaultValue="flow"
                className="rounded-lg border bg-background px-3 py-2 text-sm"
              >
                <option value="flow">{t("placementFlow")}</option>
                <option value="footer">{t("placementFooter")}</option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium" htmlFor="new-form-display-mode">
                {t("displayMode")}
              </label>
              <select
                id="new-form-display-mode"
                name="displayMode"
                defaultValue="popup"
                className="rounded-lg border bg-background px-3 py-2 text-sm"
              >
                <option value="popup">{t("displayModePopup")}</option>
                <option value="inline">{t("displayModeInline")}</option>
              </select>
            </div>
          </div>
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={pending}
              className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {t("createForm")}
            </button>
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="rounded-lg border px-3 py-2 text-sm"
            >
              {t("cancel")}
            </button>
          </div>
        </form>
      ) : null}

      {forms.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-10 text-muted-foreground">
          <ClipboardList className="size-8" />
          <p className="text-sm">{t("empty")}</p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {forms.map((form) => (
            <li
              key={form.id}
              className="flex items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3"
            >
              <Link
                href={`/forms/${form.id}`}
                className="min-w-0 flex-1 rounded-lg"
              >
                <p className="flex items-center gap-2 truncate text-sm font-medium">
                  {form.title}
                  {form.unread > 0 ? (
                    <span className="rounded-full bg-violet/15 px-2 py-0.5 text-[10px] font-semibold text-violet">
                      {form.unread}
                    </span>
                  ) : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {placementLine(form)} · {form.fieldCount} {t("fields")} ·{" "}
                  {form.submissionCount} {t("submissions")}
                </p>
              </Link>
              <div className="flex shrink-0 items-center gap-1">
                <Link
                  href={`/${pageSlug}`}
                  className="rounded-lg p-2 text-muted-foreground hover:text-foreground"
                  title={t("view")}
                  prefetch={false}
                >
                  <Eye className="size-4" />
                </Link>
                <button
                  type="button"
                  onClick={() => onDuplicate(form.id)}
                  disabled={pending}
                  className="rounded-lg p-2 text-muted-foreground hover:text-foreground disabled:opacity-50"
                  title={t("duplicate")}
                >
                  <Copy className="size-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(form.id)}
                  disabled={pending}
                  className="rounded-lg p-2 text-muted-foreground hover:text-destructive disabled:opacity-50"
                  title={t("delete")}
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
