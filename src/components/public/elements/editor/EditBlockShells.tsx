"use client";

import * as React from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Pencil } from "lucide-react";

import type { EditableBlockMeta } from "./block-meta";

/**
 * Edit overlay shells (inline page editor, v2 arc) — the client chrome
 * wrapped AROUND each server-rendered block node: drag handle, edit chip,
 * hidden badge. The block CONTENT stays exactly the server output (the
 * registry renderers run server-side; several depend on server-only data),
 * so the visitor render is untouched and edit mode adds chrome only.
 *
 * These shells consume the editor context provided by
 * InlinePageEditorShell higher in the tree (the provider wraps the
 * server-composed PageFlow, so context reaches the client leaves across
 * the server layer).
 */

export interface InlineEditorContextValue {
  openLinkEditor: (meta: EditableBlockMeta) => void;
  openSectionEditor: (meta: EditableBlockMeta) => void;
}

const InlineEditorContext = React.createContext<InlineEditorContextValue | null>(null);

export function InlineEditorProvider({
  value,
  children,
}: {
  value: InlineEditorContextValue;
  children?: React.ReactNode;
}) {
  return <InlineEditorContext.Provider value={value}>{children}</InlineEditorContext.Provider>;
}

function useInlineEditor(): InlineEditorContextValue {
  const value = React.useContext(InlineEditorContext);
  if (!value) throw new Error("InlinePageEditor shells require the InlineEditorProvider");
  return value;
}

export function sectionDndId(sectionId: number | null): string {
  return `section:${sectionId ?? "none"}`;
}

/** One flow block (link-family or form): sortable wrapper + chrome. */
export function EditBlockShell({
  meta,
  children,
}: {
  meta: EditableBlockMeta;
  children?: React.ReactNode;
}) {
  const editor = useInlineEditor();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: meta.key,
  });

  const isForm = meta.kind === "form";
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 30 : undefined,
        position: "relative",
      }}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label="Drag to reorder"
        className="absolute -left-1 top-1/2 z-20 flex size-7 -translate-y-1/2 cursor-grab items-center justify-center rounded-full border bg-background/90 text-muted-foreground shadow-sm active:cursor-grabbing"
        style={{ borderColor: "var(--border)" }}
      >
        <GripVertical aria-hidden className="size-3.5" />
      </button>
      {!isForm ? (
        <button
          type="button"
          aria-label="Edit block"
          onClick={() =>
            meta.kind === "section_header"
              ? editor.openSectionEditor(meta)
              : editor.openLinkEditor(meta)
          }
          className="absolute right-1 top-1 z-20 flex size-7 items-center justify-center rounded-full border bg-background/90 text-muted-foreground shadow-sm transition-colors hover:text-foreground"
          style={{ borderColor: "var(--border)" }}
        >
          <Pencil aria-hidden className="size-3.5" />
        </button>
      ) : null}
      {meta.kind === "link" && !meta.isActive ? (
        <span
          className="absolute left-2 top-1 z-20 rounded-full border bg-background/90 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
          style={{ borderColor: "var(--border)" }}
        >
          Hidden
        </span>
      ) : null}
      <div style={{ opacity: meta.kind === "link" && !meta.isActive ? 0.55 : undefined }}>
        {children}
      </div>
    </div>
  );
}

/** Section header: edit chip only (headers reorder via section order). */
export function EditHeaderShell({
  meta,
  children,
}: {
  meta: EditableBlockMeta;
  children?: React.ReactNode;
}) {
  const editor = useInlineEditor();
  return (
    <div className="relative">
      <button
        type="button"
        aria-label="Edit section"
        onClick={() => editor.openSectionEditor(meta)}
        className="absolute right-1 top-1 z-20 flex size-7 items-center justify-center rounded-full border bg-background/90 text-muted-foreground shadow-sm transition-colors hover:text-foreground"
        style={{ borderColor: "var(--border)" }}
      >
        <Pencil aria-hidden className="size-3.5" />
      </button>
      {children}
    </div>
  );
}

/** Section container: droppable target for cross-section drags. */
export function EditSectionDropShell({
  sectionId,
  children,
}: {
  sectionId: number | null;
  children?: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: sectionDndId(sectionId) });
  return (
    <div
      ref={setNodeRef}
      className="rounded-lg"
      style={isOver ? { outline: "2px dashed var(--primary)", outlineOffset: "6px" } : undefined}
    >
      {children}
    </div>
  );
}

/**
 * Per-section SortableContext registration — the id list mirrors the flow's
 * visual merge (order sort, links before forms on ties). Rendered by the
 * server page inside PageFlow's renderSection wrapper.
 */
export function EditSectionSortables({
  itemIds,
  children,
}: {
  itemIds: string[];
  children?: React.ReactNode;
}) {
  return (
    <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
      {children}
    </SortableContext>
  );
}

// sortableKeyboardCoordinates re-export keeps the shell's sensor list in one
// module (the shell imports it from here).
export { sortableKeyboardCoordinates };
