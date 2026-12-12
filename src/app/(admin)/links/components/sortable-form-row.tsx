"use client";

import * as React from "react";
import Link from "next/link";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ClipboardList, Pencil } from "lucide-react";

import { useTranslations } from "next-intl";

export interface AdminFormRowItem {
  id: number;
  title: string;
  submissionCount: number;
}

/**
 * #125: a contact form as a row in the links-admin flow. Distinct from a
 * link card (accent-tinted, glyph + FORM chip, no URL actions) but sortable
 * with the same handles/sensors — dragging repositions the form between
 * links on the public page.
 */
export function SortableFormRow({ form }: { form: AdminFormRowItem }) {
  const t = useTranslations("forms");
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: `form:${form.id}`, data: { type: "form" } });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    ...(isDragging
      ? {
          boxShadow: "0 0 30px -4px rgba(124,58,237,0.4)",
          borderRadius: "0.875rem",
        }
      : {}),
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-2 rounded-xl border border-violet/40 bg-violet/5 px-3 py-2"
    >
      <button
        type="button"
        aria-label={t("dragReorderField")}
        className="flex cursor-grab touch-none items-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:cursor-grabbing"
        {...attributes}
        {...listeners}
      >
        <ClipboardList className="size-4 shrink-0 text-violet" />
      </button>
      <span className="rounded-md bg-violet/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-violet">
        FORM
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">
        {form.title}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {form.submissionCount} {t("submissions")}
      </span>
      <Link
        href={`/forms/${form.id}`}
        className="flex shrink-0 items-center gap-1 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        title={t("edit")}
      >
        <Pencil className="size-4" />
      </Link>
    </div>
  );
}
