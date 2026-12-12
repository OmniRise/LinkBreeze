"use client";

import { useTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { GripVertical, Plus, Trash2, Inbox, FileDown } from "lucide-react";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import {
  setFormFieldsAction,
  updateFormAction,
} from "@/server/actions/forms";

type FieldDraft = {
  keyId: string;
  type: string;
  label: string;
  placeholder: string | null;
  helpText: string | null;
  required: boolean;
  options: string[] | null;
  maxLength: number | null;
  fileConfig: { accept: string[]; maxSizeMb: number } | null;
  subscribeOptin?: boolean;
};

type BuilderField = {
  id: number;
  type: string;
  label: string;
  placeholder: string | null;
  helpText: string | null;
  required: boolean;
  options: string[] | null;
  maxLength: number | null;
  fileConfig: { accept: string[]; maxSizeMb: number } | null;
  subscribeOptin?: boolean;
};

const FIELD_TYPES = [
  "text",
  "textarea",
  "email",
  "phone",
  "url",
  "number",
  "date",
  "dropdown",
  "radio",
  "checkboxes",
  "file",
  "consent",
] as const;

const CHOICE_TYPES = new Set(["dropdown", "radio", "checkboxes"]);

export function FormBuilder({
  form,
  fields,
  sections,
  submissionCount,
}: {
  form: {
    id: number;
    title: string;
    description: string | null;
    submitLabel: string | null;
    successMessage: string | null;
    sectionId: number | null;
    autoPruneDays: number | null;
    placement: string;
    displayMode: string;
  };
  fields: BuilderField[];
  sections: Array<{ id: number; title: string }>;
  submissionCount: number;
}) {
  const t = useTranslations("forms");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [metaError, setMetaError] = useState<string | null>(null);
  const [fieldsError, setFieldsError] = useState<string | null>(null);
  const [newType, setNewType] = useState<string>("text");
  const [newCounter, setNewCounter] = useState(0);
  const [placement, setPlacement] = useState<string>(form.placement);
  const [drafts, setDrafts] = useState<FieldDraft[]>(
    fields.map((f) => ({
      keyId: `db-${f.id}`,
      type: f.type,
      label: f.label,
      placeholder: f.placeholder,
      helpText: f.helpText,
      required: f.required,
      options: f.options,
      maxLength: f.maxLength,
      fileConfig: f.fileConfig,
      subscribeOptin: f.subscribeOptin ?? false,
    })),
  );

  // Same sensor contract as the links page reorder: small pointer distance
  // so clicks on inputs don't drag, keyboard reordering via the handle.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onSaveMeta = (formData: FormData) => {
    setMetaError(null);
    formData.set("formId", String(form.id));
    startTransition(async () => {
      const result = await updateFormAction(formData);
      if (!result.success) setMetaError(result.error);
      router.refresh();
    });
  };

  const onSaveFields = () => {
    setFieldsError(null);
    const formData = new FormData();
    formData.set("formId", String(form.id));
    formData.set(
      "fields",
      JSON.stringify(
        drafts.map((d) => {
          const { keyId, ...d2 } = d;
          void keyId;
          return {
            ...d2,
            placeholder: d2.placeholder || null,
            helpText: d2.helpText || null,
          };
        }),
      ),
    );
    startTransition(async () => {
      const result = await setFormFieldsAction(formData);
      if (!result.success) setFieldsError(result.error);
      router.refresh();
    });
  };

  const patchDraft = (keyId: string, patch: Partial<FieldDraft>) => {
    setDrafts((prev) =>
      prev.map((d) => (d.keyId === keyId ? { ...d, ...patch } : d)),
    );
  };

  const removeDraft = (keyId: string) => {
    setDrafts((prev) => prev.filter((d) => d.keyId !== keyId));
  };

  const addField = () => {
    const type = newType as (typeof FIELD_TYPES)[number];
    setNewCounter((c) => c + 1);
    setDrafts((prev) => [
      ...prev,
      {
        keyId: `new-${newCounter}`,
        type,
        label: "",
        placeholder: type === "dropdown" ? null : "",
        helpText: null,
        required: false,
        options: CHOICE_TYPES.has(type) ? [] : null,
        maxLength: null,
        fileConfig:
          type === "file" ? { accept: ["pdf", "png", "jpg"], maxSizeMb: 5 } : null,
      },
    ]);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setDrafts((prev) => {
      const from = prev.findIndex((d) => d.keyId === active.id);
      const to = prev.findIndex((d) => d.keyId === over.id);
      if (from < 0 || to < 0) return prev;
      return arrayMove(prev, from, to);
    });
  };

  const withoutKeys = drafts.map((d) => {
    const { keyId, ...rest } = d;
    void keyId;
    return JSON.stringify(rest);
  });
  const savedWithoutKeys = fields.map((f) =>
    JSON.stringify({
      type: f.type,
      label: f.label,
      placeholder: f.placeholder,
      helpText: f.helpText,
      required: f.required,
      options: f.options,
      maxLength: f.maxLength,
      fileConfig: f.fileConfig,
      subscribeOptin: f.subscribeOptin ?? false,
    }),
  );
  const dirty =
    JSON.stringify(withoutKeys) !== JSON.stringify(savedWithoutKeys);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="min-w-0 truncate text-xl font-semibold">
          {form.title}
        </h1>
        <div className="flex shrink-0 items-center gap-1">
          <Link
            href={`/forms/${form.id}/export`}
            prefetch={false}
            className="flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm"
            download
          >
            <FileDown className="size-4" />
            {t("export")}
          </Link>
          <Link
            href={`/forms/${form.id}/submissions`}
            prefetch={false}
            className="flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm"
          >
            <Inbox className="size-4" />
            {t("submissions")} ({submissionCount})
          </Link>
        </div>
      </div>

      {/* Meta */}
      <form action={onSaveMeta} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
        <h2 className="text-sm font-semibold">{t("settings")}</h2>
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" htmlFor="f-title">
            {t("formTitle")} *
          </label>
          <input
            id="f-title"
            name="title"
            required
            maxLength={120}
            defaultValue={form.title}
            className="rounded-lg border bg-background px-3 py-2 text-sm"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" htmlFor="f-desc">
            {t("description")}
          </label>
          <input
            id="f-desc"
            name="description"
            maxLength={500}
            defaultValue={form.description ?? ""}
            placeholder={t("descriptionPlaceholder")}
            className="rounded-lg border bg-background px-3 py-2 text-sm"
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium" htmlFor="f-submit">
              {t("submitLabel")}
            </label>
            <input
              id="f-submit"
              name="submitLabel"
              maxLength={60}
              defaultValue={form.submitLabel ?? ""}
              placeholder={t("submitLabelPlaceholder")}
              className="rounded-lg border bg-background px-3 py-2 text-sm"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium" htmlFor="f-prune">
              {t("autoPrune")}
            </label>
            <select
              id="f-prune"
              name="autoPruneDays"
              defaultValue={form.autoPruneDays ? String(form.autoPruneDays) : ""}
              className="rounded-lg border bg-background px-3 py-2 text-sm"
            >
              <option value="">{t("autoPruneNever")}</option>
              {[7, 30, 90, 365].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" htmlFor="f-section">
            {t("section")}
          </label>
          <select
            id="f-section"
            name="sectionId"
            defaultValue={form.sectionId ? String(form.sectionId) : ""}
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
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium" htmlFor="f-placement">
              {t("placement")}
            </label>
            <select
              id="f-placement"
              name="placement"
              value={placement}
              onChange={(e) => setPlacement(e.target.value)}
              className="rounded-lg border bg-background px-3 py-2 text-sm"
            >
              <option value="flow">{t("placementFlow")}</option>
              <option value="footer">{t("placementFooter")}</option>
            </select>
          </div>
          {placement === "footer" ? (
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium" htmlFor="f-display-mode">
                {t("displayMode")}
              </label>
              <select
                id="f-display-mode"
                name="displayMode"
                defaultValue={form.displayMode || "popup"}
                className="rounded-lg border bg-background px-3 py-2 text-sm"
              >
                <option value="popup">{t("displayModePopup")}</option>
                <option value="inline">{t("displayModeInline")}</option>
              </select>
            </div>
          ) : null}
        </div>
        {metaError ? <p className="text-xs text-destructive">{metaError}</p> : null}
        <button
          type="submit"
          disabled={pending}
          className="self-start rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          {t("save")}
        </button>
      </form>

      {/* Fields builder — drag to reorder, same dnd contract as /links */}
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
        <h2 className="text-sm font-semibold">
          {t("fields")} ({drafts.length})
        </h2>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={drafts.map((d) => d.keyId)}
            strategy={verticalListSortingStrategy}
          >
            {drafts.map((draft) => (
              <SortableFieldCard
                key={draft.keyId}
                draft={draft}
                onPatch={patchDraft}
                onRemove={removeDraft}
              />
            ))}
          </SortableContext>
        </DndContext>

        <div className="flex items-center gap-2">
          <select
            value={newType}
            onChange={(e) => setNewType(e.target.value)}
            className="rounded-lg border bg-background px-3 py-2 text-sm"
            aria-label={t("addField")}
          >
            {FIELD_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`fieldType.${type}` as Parameters<typeof t>[0])}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={addField}
            className="flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm"
          >
            <Plus className="size-4" />
            {t("addField")}
          </button>
        </div>
        {fieldsError ? <p className="text-xs text-destructive">{fieldsError}</p> : null}
        <button
          type="button"
          onClick={onSaveFields}
          disabled={pending || !dirty}
          className="self-start rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          {t("save")}
        </button>
      </div>
    </div>
  );
}

function SortableFieldCard({
  draft,
  onPatch,
  onRemove,
}: {
  draft: FieldDraft;
  onPatch: (keyId: string, patch: Partial<FieldDraft>) => void;
  onRemove: (keyId: string) => void;
}) {
  const t = useTranslations("forms");
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: draft.keyId });
  const keyId = draft.keyId;

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    ...(isDragging
      ? {
          boxShadow: "0 0 30px -4px rgba(124,58,237,0.4)",
          borderRadius: "0.5rem",
        }
      : {}),
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex flex-col gap-2 rounded-lg border bg-background/50 p-3"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={t("dragReorderField")}
          className="flex cursor-grab touch-none items-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-3.5" />
        </button>
        <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] font-medium uppercase">
          {t(`fieldType.${draft.type}` as Parameters<typeof t>[0])}
        </span>
        <button
          type="button"
          onClick={() => onRemove(keyId)}
          className="ml-auto rounded-md p-1.5 text-muted-foreground hover:text-destructive"
          title={t("remove")}
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-xs font-medium">{t("fieldLabel")} *</label>
        <input
          value={draft.label}
          onChange={(e) => onPatch(keyId, { label: e.target.value })}
          maxLength={200}
          className="rounded-lg border bg-background px-3 py-2 text-sm"
        />
      </div>
      {draft.type !== "consent" ? (
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium">{t("fieldPlaceholder")}</label>
          <input
            value={draft.placeholder ?? ""}
            onChange={(e) => onPatch(keyId, { placeholder: e.target.value })}
            maxLength={200}
            className="rounded-lg border bg-background px-3 py-2 text-sm"
          />
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <label className="text-xs font-medium">{t("helpText")}</label>
        <input
          value={draft.helpText ?? ""}
          onChange={(e) => onPatch(keyId, { helpText: e.target.value })}
          maxLength={300}
          className="rounded-lg border bg-background px-3 py-2 text-sm"
        />
      </div>
      {CHOICE_TYPES.has(draft.type) ? (
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium">{t("options")}</label>
          <textarea
            rows={3}
            value={(draft.options ?? []).join("\n")}
            onChange={(e) => onPatch(keyId, { options: e.target.value.split("\n") })}
            className="rounded-lg border bg-background px-3 py-2 text-sm font-mono"
          />
        </div>
      ) : null}
      {draft.type === "file" && draft.fileConfig ? (
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium">{t("fileAccept")}</label>
            <input
              value={draft.fileConfig.accept.join(", ")}
              onChange={(e) =>
                onPatch(keyId, {
                  fileConfig: {
                    ...draft.fileConfig!,
                    accept: e.target.value
                      .split(",")
                      .map((s) => s.trim().replace(/^\./, ""))
                      .filter(Boolean),
                  },
                })
              }
              className="rounded-lg border bg-background px-3 py-2 text-sm font-mono"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium">{t("fileMaxMb")}</label>
            <input
              type="number"
              min={0.1}
              max={25}
              step={0.5}
              value={draft.fileConfig.maxSizeMb}
              onChange={(e) =>
                onPatch(keyId, {
                  fileConfig: {
                    ...draft.fileConfig!,
                    maxSizeMb: Number(e.target.value) || 5,
                  },
                })
              }
              className="rounded-lg border bg-background px-3 py-2 text-sm"
            />
          </div>
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <label className="text-xs font-medium">{t("maxLength")}</label>
        <input
          type="number"
          min={1}
          max={5000}
          value={draft.maxLength ?? ""}
          onChange={(e) =>
            onPatch(keyId, {
              maxLength: e.target.value ? Number(e.target.value) : null,
            })
          }
          className="w-32 rounded-lg border bg-background px-3 py-2 text-sm"
        />
      </div>
      <label className="flex items-center gap-2 text-xs font-medium">
        <input
          type="checkbox"
          checked={draft.required}
          onChange={(e) => onPatch(keyId, { required: e.target.checked })}
          className="size-3.5"
        />
        {t("required")}
      </label>
      {draft.type === "email" ? (
        <label className="flex items-center gap-2 text-xs font-medium">
          <input
            type="checkbox"
            checked={!!draft.subscribeOptin}
            onChange={(e) => onPatch(keyId, { subscribeOptin: e.target.checked })}
            className="size-3.5"
          />
          {t("subscribeOptin")}
        </label>
      ) : null}
    </div>
  );
}
