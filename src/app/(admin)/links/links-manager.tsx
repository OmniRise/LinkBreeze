"use client";

import * as React from "react";
import {
  DndContext,
  closestCorners,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Plus, DownloadCloud, FolderOpen, GripVertical, Pencil, Trash2, Minus, Tag, X, Bookmark, BookmarkPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { reorderContent } from "@/server/actions/sections";
import { setFormPositionAction } from "@/server/actions/forms";
import { createDivider } from "@/server/actions/links";
import {
  bulkSetLinkActive,
  bulkSetSchedule,
  bulkSetTags,
  bulkMoveLinks,
  bulkSetUtm,
} from "@/server/actions/bulk-links";
import { saveCurrentFilter, deleteSavedFilterAction } from "@/server/actions/saved-filters";
import type { LinkRow, LinkSectionRow, ThemeRow } from "@/server/queries";
import { groupLinksBySection } from "@/lib/link-sections";
import { LucideIcon, isLucideIconName } from "@/components/public/LucideIcon";
import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";
import { Card, CardContent } from "@/components/ui/card";
import { usePreview } from "@/components/admin/PreviewPane";
import { SortableLink } from "./components/sortable-link";
import { SortableFormRow } from "./components/sortable-form-row";
import { LinkDialog } from "./components/link-dialog";
import { DeleteLinkDialog } from "./components/delete-link-dialog";
import { SectionDialog } from "./components/section-dialog";
import { DeleteSectionDialog } from "./components/delete-section-dialog";
import { SuccessToast } from "@/components/ui/success-toast";

/** Sections are droppable containers identified by `section:<id>` / `section:null`. */
function sectionDndId(sectionId: number | null): string {
  return `section:${sectionId ?? "none"}`;
}

/** A drop zone for one group (links + section header). */
function SectionGroup({
  section,
  links,
  onEditSection,
  onDeleteSection,
  children,
}: {
  section: LinkSectionRow | null;
  links: LinkRow[];
  onEditSection: (s: LinkSectionRow) => void;
  onDeleteSection: (s: LinkSectionRow) => void;
  children: React.ReactNode;
}) {
  const t = useTranslations("linksPage");
  const dndId = sectionDndId(section?.id ?? null);
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: dndId });
  const {
    attributes,
    listeners,
    setNodeRef: setHeaderRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: `section-header-${section?.id ?? "none"}`,
    data: { type: "section-header" },
  });

  return (
    <div
      ref={setDropRef}
      className={`flex flex-col gap-2 rounded-xl border p-3 transition-colors ${
        isOver ? "border-violet/60 bg-violet/5" : "border-border"
      }`}
    >
      <div
        ref={setHeaderRef}
        className="flex items-center justify-between gap-2"
        style={{
          transform: CSS.Transform.toString(transform),
          transition,
          opacity: isDragging ? 0.5 : 1,
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {section ? (
            <button
              className="flex cursor-grab touch-none items-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:cursor-grabbing"
              {...attributes}
              {...listeners}
              aria-label={t("dragReorderSection")}
              type="button"
            >
              <GripVertical className="size-4" />
            </button>
          ) : null}
          {section ? (
            <span
              aria-hidden
              className="flex size-7 shrink-0 items-center justify-center rounded-md bg-violet/15 text-violet"
            >
              <FolderOpen className="size-4" />
            </span>
          ) : null}
          <span className="truncate text-sm font-semibold">
            {section ? (
              <>
                {isLucideIconName(section.icon) ? (
                  <LucideIcon name={section.icon as string} size={14} className="mr-1 inline-block align-[-2px] text-muted-foreground" />
                ) : null}
                {section.title}
              </>
            ) : (
              "Uncategorized"
            )}
          </span>
          <span className="ml-1 shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {links.length}
          </span>
        </div>
        {section ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => onEditSection(section)}
              aria-label={t("editSectionAria")}
            >
              <Pencil className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => onDeleteSection(section)}
              aria-label={t("deleteSectionAria")}
              className="text-destructive hover:text-destructive"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        {children}
        {links.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">{t("dropLinksHere")}</p>
        ) : null}
      </div>
    </div>
  );
}

export function LinksManager({
  initialLinks,
  sections,
  pageId,
  pageTheme,
  pageSlug,
  forms,
  tagsByLink = {},
  savedFilters = [],
  pageFooterText,
  pagesForMove,
}: {
  initialLinks: LinkRow[];
  sections: LinkSectionRow[];
  pageId?: number;
  /** Page's resolved theme row — feeds the live card preview in LinkDialog. */
  pageTheme?: ThemeRow | null;
  pageSlug?: string | null;
  /** #125 flow forms — rendered as distinct draggable rows between links. */
  forms?: Array<{
    id: number;
    title: string;
    sectionId: number | null;
    orderIndex: number;
    submissionCount: number;
  }>;
  /** v1.7 link tags: linkId (as string) -> canonical tag list. */
  tagsByLink?: Record<string, string[]>;
  /** v1.7 saved filters for the CURRENT admin account (private per user). */
  savedFilters?: Array<{ id: number; name: string; tags: string[] }>;
  /** Page footerText — the source for 'page' popup footers (live preview). */
  pageFooterText?: string | null;
  /** Bulk operations: candidate target pages for the move action. */
  pagesForMove?: Array<{ id: number; name: string }>;
}) {
  const t = useTranslations("linksPage");
  const tCommon = useTranslations("common");
  const { reload: reloadPreview } = usePreview();
  const [items, setItems] = React.useState<LinkRow[]>(initialLinks);
  const [sectionList, setSectionList] = React.useState<LinkSectionRow[]>(sections);
  const [formItems, setFormItems] = React.useState(forms ?? []);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<LinkRow | null>(null);
  // Save feedback (#5): created vs updated wording; the FIRST link nudge
  // points at the next checklist step (name + bio) instead of a bare "done".
  const [toastMsg, setToastMsg] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<LinkRow | null>(null);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [sectionDialogOpen, setSectionDialogOpen] = React.useState(false);
  const [editingSection, setEditingSection] = React.useState<LinkSectionRow | null>(null);
  const [deletingSection, setDeletingSection] = React.useState<LinkSectionRow | null>(null);
  const [deleteSectionOpen, setDeleteSectionOpen] = React.useState(false);

  // ── Bulk operations (roadmap): multi-select + action bar ──
  const [selected, setSelected] = React.useState<Set<number>>(new Set());
  const [bulkDialog, setBulkDialog] = React.useState<
    null | "schedule" | "tags" | "move" | "utm"
  >(null);
  const [bulkBusy, setBulkBusy] = React.useState(false);
  const toggleSelect = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const clearSelection = () => setSelected(new Set());
  const runBulk = async (
    action: (fd: FormData) => Promise<{ success: boolean; error?: string; updated?: number }>,
    build: (fd: FormData) => void,
    successMsg: string,
  ): Promise<boolean> => {
    setBulkBusy(true);
    try {
      const fd = new FormData();
      fd.set("ids", JSON.stringify([...selected]));
      build(fd);
      const result = await action(fd);
      if (result.success) {
        setToastMsg(successMsg);
        clearSelection();
        setBulkDialog(null);
        router.refresh();
        return true;
      }
      setToastMsg(result.error ?? t("bulkErrorToast"));
      return false;
    } finally {
      setBulkBusy(false);
    }
  };

  // Sync local state when the server passes fresh data (after router.refresh()).
  // Adjusting state during render avoids the setState-in-effect anti-pattern.
  const [lastInitial, setLastInitial] = React.useState(initialLinks);
  if (initialLinks !== lastInitial) {
    setLastInitial(initialLinks);
    setItems(initialLinks);
  }
  const [lastSections, setLastSections] = React.useState(sections);
  if (sections !== lastSections) {
    setLastSections(sections);
    setSectionList(sections);
  }
  const [lastForms, setLastForms] = React.useState(forms);
  if (forms !== lastForms) {
    setLastForms(forms);
    setFormItems(forms ?? []);
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // ─── Tag filter chips (v1.7) ──────────────────────────────────────────
  // Multi-select UNION semantics: a link matches when it carries AT LEAST
  // ONE of the selected tags (OR) — the common tag-filter convention. An
  // empty selection = no tag filtering. Counts come from the CURRENT page's
  // links (tags themselves are instance-wide across all pages).
  const [selectedTags, setSelectedTags] = React.useState<string[]>([]);
  const filterActive = selectedTags.length > 0;
  const tagsOf = (linkId: number): string[] => tagsByLink[String(linkId)] ?? [];
  const tagCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of items) {
      for (const tag of tagsByLink[String(l.id)] ?? []) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
  }, [items, tagsByLink]);
  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t2) => t2 !== tag) : [...prev, tag],
    );
  };
  // Filter preserves the underlying order, so sections/groups keep their
  // shape while filtered.
  const visibleItems = filterActive
    ? items.filter((l) => tagsOf(l.id).some((tag) => selectedTags.includes(tag)))
    : items;


  // Current visual order, flattened across groups in render order.
  // dropEmpty=false keeps empty sections visible as drop targets.
  const groups = React.useMemo(
    () => groupLinksBySection(visibleItems, sectionList, false),
    [visibleItems, sectionList],
  );

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    // While a tag filter is active the visible list is a subset — a drag
    // would rebuild the FULL order from partial coordinates and scramble
    // hidden links. Reordering is disabled until the selection clears.
    if (filterActive) return;

    const activeId = String(active.id);
    const overId = String(over.id);

    // Section headers are sortable among themselves.
    if (activeId.startsWith("section-header-")) {
      if (!overId.startsWith("section-header-")) return;
      const a = Number(activeId.replace("section-header-", ""));
      const b = Number(overId.replace("section-header-", ""));
      const oldIndex = sectionList.findIndex((s) => s.id === a);
      const newIndex = sectionList.findIndex((s) => s.id === b);
      if (oldIndex < 0 || newIndex < 0) return;
      const reordered = [...sectionList];
      const [moved] = reordered.splice(oldIndex, 1);
      reordered.splice(newIndex, 0, moved);
      setSectionList(reordered);
      await reorderContent({
        linkOrder: items.map((l) => ({ id: l.id, sectionId: l.sectionId })),
        sectionOrder: reordered.map((s) => s.id),
      });
      reloadPreview();
      return;
    }

    // #125: form drag — the moved form takes the drop-target's orderIndex
    // (public merge sorts links before forms on ties → it lands right after
    // that link / that form). Links keep their order; only this form moves.
    if (activeId.startsWith("form:")) {
      const formId = Number(activeId.replace("form:", ""));
      const form = formItems.find((f) => f.id === formId);
      if (!form) return;

      let targetSectionId: number | null;
      let newOrder: number;
      if (overId.startsWith("section:")) {
        const raw = overId.replace("section:", "");
        targetSectionId = raw === "none" ? null : Number(raw);
        const orders = [
          ...items.filter((l) => l.sectionId === targetSectionId).map((l) => l.orderIndex ?? 0),
          ...formItems
            .filter((f) => f.id !== formId && f.sectionId === targetSectionId)
            .map((f) => f.orderIndex ?? 0),
        ];
        newOrder = orders.length ? Math.max(...orders) + 1 : 0;
      } else if (overId.startsWith("form:")) {
        const overForm = formItems.find((f) => `form:${f.id}` === overId);
        if (!overForm) return;
        targetSectionId = overForm.sectionId;
        // Tie with the target form → public merge keeps fetch order; bump the
        // target below the moved form so the drop position is deterministic.
        newOrder = overForm.orderIndex;
        setFormItems((prev) =>
          prev.map((f) =>
            f.id === overForm.id ? { ...f, orderIndex: f.orderIndex + 1 } : f,
          ),
        );
        const bumpFd = new FormData();
        bumpFd.set("formId", String(overForm.id));
        bumpFd.set("sectionId", overForm.sectionId === null ? "" : String(overForm.sectionId));
        bumpFd.set("orderIndex", String(overForm.orderIndex + 1));
        void setFormPositionAction(bumpFd);
      } else {
        const overLink = items.find((l) => l.id === Number(overId));
        if (!overLink) return;
        targetSectionId = overLink.sectionId;
        newOrder = overLink.orderIndex ?? 0;
      }

      setFormItems((prev) =>
        prev.map((f) =>
          f.id === formId ? { ...f, sectionId: targetSectionId, orderIndex: newOrder } : f,
        ),
      );
      const fd = new FormData();
      fd.set("formId", String(formId));
      fd.set("sectionId", targetSectionId === null ? "" : String(targetSectionId));
      fd.set("orderIndex", String(newOrder));
      await setFormPositionAction(fd);
      reloadPreview();
      return;
    }

    // Link drag. Determine target section from the drop target:
    // a section container id, or the section of the link we dropped on.
    const linkId = Number(activeId);
    const link = items.find((l) => l.id === linkId);
    if (!link) return;

    let targetSectionId: number | null;
    if (overId.startsWith("section:")) {
      const raw = overId.replace("section:", "");
      targetSectionId = raw === "none" ? null : Number(raw);
    } else {
      const overLink = items.find((l) => l.id === Number(overId));
      if (!overLink) return;
      targetSectionId = overLink.sectionId;
    }

    // Rebuild the flat order: remove, then insert at the over-link's position
    // (or at the end of the target group when dropped on the container).
    const without: LinkRow[] = [];
    for (const l of items) {
      if (l.id !== linkId) without.push({ ...l });
    }
    let insertAt = without.length;
    if (!overId.startsWith("section:")) {
      const overIdx = without.findIndex((l) => l.id === Number(overId));
      if (overIdx >= 0) {
        // Insert before/after the drop target. Both indices must come from
        // the SAME array: fromIdx is measured on the original order, so the
        // target index is converted back to original coordinates. Comparing
        // against `without`'s index instead was off by one for every move
        // upward (drag up = silent no-op) and landed long down-moves one
        // slot short.
        const fromIdx = items.findIndex((l) => l.id === linkId);
        const overIdxOrig = items.findIndex((l) => l.id === Number(overId));
        insertAt = fromIdx < overIdxOrig ? overIdx + 1 : overIdx;
      }
    }

    const updated: LinkRow = { ...link, sectionId: targetSectionId };
    without.splice(insertAt, 0, updated);
    setItems(without);

    await reorderContent({
      linkOrder: without.map((l) => ({ id: l.id, sectionId: l.sectionId })),
      sectionOrder: sectionList.map((s) => s.id),
    });
    reloadPreview();
  };

  const openEdit = (link: LinkRow) => {
    setEditing(link);
    setDialogOpen(true);
  };

  const openDelete = (link: LinkRow) => {
    setDeleting(link);
    setDeleteOpen(true);
  };

  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  // #87: one-click divider. Appends the row server-side; router.refresh()
  // picks up the new item and the preview reloads like any link save.
  const [dividerPending, setDividerPending] = React.useState(false);
  const router = useRouter();

  // ─── Saved filters (v1.7) — PRIVATE per admin account ─────────────────
  // One-click "save current filters" derives the name from the selection;
  // restore applies the stored tag list to the chips; delete removes the
  // row (ownership checked server-side). Feedback via SuccessToast.
  const [savingFilter, setSavingFilter] = React.useState(false);
  const [filterError, setFilterError] = React.useState<string | null>(null);
  const [filterToast, setFilterToast] = React.useState<string | null>(null);
  const saveCurrentSelection = async () => {
    setSavingFilter(true);
    setFilterError(null);
    try {
      const fd = new FormData();
      fd.set("name", selectedTags.join(", ").slice(0, 80) || t("filtersSavedTitle"));
      fd.set("query", JSON.stringify({ tags: selectedTags }));
      const result = await saveCurrentFilter(fd);
      if (result.success) {
        setFilterToast(t("filtersSavedToast"));
        router.refresh();
      } else {
        setFilterError(result.error ?? t("filtersSaveFailed"));
      }
    } finally {
      setSavingFilter(false);
    }
  };
  const restoreSavedFilter = (tags: string[]) => {
    setSelectedTags(tags);
  };
  const [deletingFilterId, setDeletingFilterId] = React.useState<number | null>(null);
  const removeSavedFilter = async (id: number) => {
    setDeletingFilterId(id);
    setFilterError(null);
    try {
      const fd = new FormData();
      fd.set("id", String(id));
      const result = await deleteSavedFilterAction(fd);
      if (result.success) {
        // Drop the selection if it belonged to the deleted filter.
        const removed = savedFilters.find((f) => f.id === id);
        if (removed && removed.tags.join("|") === selectedTags.join("|")) {
          setSelectedTags([]);
        }
        setFilterToast(t("filtersDeletedToast"));
        router.refresh();
      } else {
        setFilterError(result.error ?? t("filtersSaveFailed"));
      }
    } finally {
      setDeletingFilterId(null);
    }
  };
  const addDivider = async () => {
    setDividerPending(true);
    try {
      const result = await createDivider(pageId);
      if (result.success) {
        router.refresh();
        reloadPreview();
      }
    } finally {
      setDividerPending(false);
    }
  };

  const openCreateSection = () => {
    setEditingSection(null);
    setSectionDialogOpen(true);
  };

  const openEditSection = (section: LinkSectionRow) => {
    setEditingSection(section);
    setSectionDialogOpen(true);
  };

  const openDeleteSection = (section: LinkSectionRow) => {
    setDeletingSection(section);
    setDeleteSectionOpen(true);
  };

  const hasAnyContent = items.length > 0 || sectionList.length > 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">{t("links")}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">{t("addEditAndReorder")}</p>
        </div>
        {/* Vertical stack on mobile (right side), horizontal row on sm+. */}
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
          <Button variant="outline" onClick={openCreateSection} aria-label={t("addSection")}>
            <FolderOpen className="size-4" /><span className="hidden sm:inline">{t("addSection")}</span>
          </Button>
          <Button variant="outline" onClick={addDivider} disabled={dividerPending} aria-label={t("addDivider")}>
            <Minus className="size-4" /><span className="hidden sm:inline">{t("addDivider")}</span>
          </Button>
          <Button onClick={openCreate} aria-label={t("addLink")}>
            <Plus className="size-4" /><span className="hidden sm:inline">{t("addLink")}</span>
          </Button>
        </div>
      </div>

      {/* Bulk operations action bar (roadmap): appears when rows are
          selected. All verbs run through the gated bulk-links actions. */}
      {selected.size > 0 ? (
        <div
          className="sticky top-2 z-30 flex flex-wrap items-center gap-2 rounded-xl border border-violet/40 bg-card/95 px-3 py-2 shadow-[0_8px_30px_-12px_rgba(5,3,20,0.5)] backdrop-blur"
          role="toolbar"
          aria-label={t("bulkToolbarAria")}
        >
          <span className="text-xs font-medium text-foreground">
            {t("bulkSelected", { count: selected.size })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={bulkBusy}
            onClick={() =>
              void runBulk(bulkSetLinkActive, (fd) => fd.set("active", "false"), t("bulkPausedToast"))
            }
          >
            {t("bulkPause")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={bulkBusy}
            onClick={() =>
              void runBulk(bulkSetLinkActive, (fd) => fd.set("active", "true"), t("bulkResumedToast"))
            }
          >
            {t("bulkResume")}
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={bulkBusy} onClick={() => setBulkDialog("schedule")}>
            {t("bulkSchedule")}
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={bulkBusy} onClick={() => setBulkDialog("tags")}>
            {t("bulkTags")}
          </Button>
          {pagesForMove && pagesForMove.length > 1 ? (
            <Button type="button" variant="outline" size="sm" disabled={bulkBusy} onClick={() => setBulkDialog("move")}>
              {t("bulkMove")}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" disabled={bulkBusy} onClick={() => setBulkDialog("utm")}>
            {t("bulkUtm")}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>
            {t("bulkClear")}
          </Button>
        </div>
      ) : null}

      {/* Bulk parameter dialog: one compact form per verb. */}
      {bulkDialog ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t(`bulk_${bulkDialog}Title`)}
          onClick={(e) => {
            if (e.target === e.currentTarget) setBulkDialog(null);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-4 shadow-xl">
            <h2 className="font-heading text-base font-semibold">
              {t(`bulk_${bulkDialog}Title`, { count: selected.size })}
            </h2>
            {bulkDialog === "schedule" ? (
              <BulkScheduleForm busy={bulkBusy} onSubmit={(b) => void runBulk(bulkSetSchedule, b, t("bulkScheduleToast"))} onCancel={() => setBulkDialog(null)} />
            ) : null}
            {bulkDialog === "tags" ? (
              <BulkTagsForm busy={bulkBusy} onSubmit={(b) => void runBulk(bulkSetTags, b, t("bulkTagsToast"))} onCancel={() => setBulkDialog(null)} />
            ) : null}
            {bulkDialog === "move" ? (
              <BulkMoveForm pages={pagesForMove ?? []} busy={bulkBusy} onSubmit={(b) => void runBulk(bulkMoveLinks, b, t("bulkMoveToast"))} onCancel={() => setBulkDialog(null)} />
            ) : null}
            {bulkDialog === "utm" ? (
              <BulkUtmForm busy={bulkBusy} onSubmit={(b) => void runBulk(bulkSetUtm, b, t("bulkUtmToast"))} onCancel={() => setBulkDialog(null)} />
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Tag filter chips (v1.7): hidden until the page's links carry tags. */}
      {tagCounts.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={t("filterTagsAria")}
        >
          <Tag aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          {tagCounts.map(([tag, count]) => {
            const selected = selectedTags.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={selected}
                aria-label={t("filterChipAria", { tag })}
                onClick={() => toggleTag(tag)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  selected
                    ? "border-violet-bright/60 bg-violet/15 text-foreground"
                    : "border-border bg-accent/50 text-muted-foreground hover:text-foreground"
                }`}
              >
                {tag}
                <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">
                  {count}
                </span>
              </button>
            );
          })}
          {filterActive ? (
            <button
              type="button"
              onClick={() => setSelectedTags([])}
              aria-label={t("filterClearAria")}
              className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X aria-hidden className="size-3" />
              {t("filterClear")}
            </button>
          ) : null}
          {/* One-click save of the CURRENT selection (private per account).
              Disabled with no selection — saving "no filter" is noise. */}
          {filterActive ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-1"
              onClick={saveCurrentSelection}
              disabled={savingFilter}
              aria-label={t("filtersSaveAria")}
            >
              <BookmarkPlus aria-hidden className="size-3.5" />
              {savingFilter ? tCommon("saving") : t("filtersSave")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Saved filters (v1.7): listed/restorable/deletable in the toolbar
          area. Click a chip to apply it; the × deletes it (ownership is
          enforced server-side). Hidden when the account has none. */}
      {savedFilters.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Bookmark aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="text-xs font-medium text-muted-foreground">
            {t("filtersSavedTitle")}
          </span>
          {savedFilters.map((f) => (
            <span key={f.id} className="inline-flex items-center gap-0.5">
              <button
                type="button"
                aria-label={t("filtersRestoreAria", { name: f.name })}
                onClick={() => restoreSavedFilter(f.tags)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  selectedTags.join("|") === f.tags.join("|") && f.tags.length > 0
                    ? "border-violet-bright/60 bg-violet/15 text-foreground"
                    : "border-border bg-accent/50 text-muted-foreground hover:text-foreground"
                }`}
              >
                {f.name}
              </button>
              <button
                type="button"
                aria-label={t("filtersDeleteAria", { name: f.name })}
                onClick={() => removeSavedFilter(f.id)}
                disabled={deletingFilterId === f.id}
                className="flex size-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
              >
                <X aria-hidden className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {filterError ? (
        <p role="alert" className="text-xs text-destructive">
          {filterError}
        </p>
      ) : null}

      {!hasAnyContent ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <div className="flex size-12 items-center justify-center rounded-full bg-violet/15">
              <Plus className="size-5 text-violet" />
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">{t("noLinksYet")}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{t("addALinkOrImport")}</p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button onClick={openCreate}>
                <Plus className="size-4" />{t("addYourFirstLink")}</Button>
              <a
                href="/settings?tab=data"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium transition-colors hover:bg-muted"
              >
                <DownloadCloud className="size-4" />{t("importYourExistingPage")}</a>
            </div>
          </CardContent>
        </Card>
      ) : (
        <DndContext
          id="links-dnd"
          sensors={sensors}
          collisionDetection={closestCorners}
          onDragEnd={handleDragEnd}
        >
          <div className="flex flex-col gap-4">
            {groups.map((group) => {
              const sectionId = group.section?.id ?? null;
              return (
                <SectionGroup
                  key={sectionId ?? "none"}
                  section={group.section}
                  links={group.links}
                  onEditSection={openEditSection}
                  onDeleteSection={openDeleteSection}
                >
                  <SortableContext
                    items={[
                      ...group.links.map((l) => l.id),
                      ...formItems
                        .filter((f) => f.sectionId === sectionId)
                        .sort((a, b) => a.orderIndex - b.orderIndex)
                        .map((f) => `form:${f.id}`),
                    ]}
                    strategy={verticalListSortingStrategy}
                  >
                    {(() => {
                      // Same merge contract as the public page: sort by
                      // orderIndex, links before forms on ties.
                      const groupForms = formItems
                        .filter((f) => f.sectionId === sectionId)
                        .sort((a, b) => a.orderIndex - b.orderIndex);
                      const merged = [
                        ...group.links.map((l) => ({
                          key: l.id,
                          order: l.orderIndex ?? 0,
                          kind: 0,
                          node: (
                            <SortableLink
                              key={l.id}
                              link={l}
                              onEdit={openEdit}
                              onDelete={openDelete}
                              selectable={{
                                checked: selected.has(l.id),
                                onToggle: toggleSelect,
                              }}
                            />
                          ),
                        })),
                        ...groupForms.map((f) => ({
                          key: `form:${f.id}`,
                          order: f.orderIndex,
                          kind: 1,
                          node: <SortableFormRow key={`form:${f.id}`} form={f} />,
                        })),
                      ].sort((a, b) => a.order - b.order || a.kind - b.kind);
                      return merged.map((m) => m.node);
                    })()}
                  </SortableContext>
                </SectionGroup>
              );
            })}
          </div>
        </DndContext>
      )}

      <LinkDialog
        open={dialogOpen}
        onOpenChange={(v) => {
          setDialogOpen(v);
          if (!v) reloadPreview();
        }}
        onSaved={({ created }) => {
          setToastMsg(
            created
              ? items.length === 0
                ? t("firstLinkNudge")
                : t("linkAdded")
              : t("linkUpdated"),
          );
        }}
        editing={editing}
        editingTags={editing ? tagsOf(editing.id) : []}
        pageId={pageId}
        sections={sectionList}
        pageTheme={pageTheme}
        pageSlug={pageSlug}
        pageFooterText={pageFooterText}
      />
      <DeleteLinkDialog
        link={deleting}
        open={deleteOpen}
        onOpenChange={(v) => {
          setDeleteOpen(v);
          if (!v) reloadPreview();
        }}
      />
      <SectionDialog
        open={sectionDialogOpen}
        onOpenChange={(v) => {
          setSectionDialogOpen(v);
          if (!v) reloadPreview();
        }}
        editing={editingSection}
        pageId={pageId}
      />
      <DeleteSectionDialog
        section={deletingSection}
        open={deleteSectionOpen}
        onOpenChange={(v) => {
          setDeleteSectionOpen(v);
          if (!v) reloadPreview();
        }}
      />
      {toastMsg ? (
        <SuccessToast message={toastMsg} onDismiss={() => setToastMsg(null)} />
      ) : null}
      {filterToast ? (
        <SuccessToast message={filterToast} onDismiss={() => setFilterToast(null)} />
        ) : null}
        </div>
        );
        }

/** Bulk schedule form (roadmap): datetime-local pair; empty = clear bound. */
function BulkScheduleForm({
busy,
onSubmit,
onCancel,
}: {
busy: boolean;
onSubmit: (build: (fd: FormData) => void) => void;
onCancel: () => void;
}) {
const t = useTranslations("linksPage");
const tCommon = useTranslations("common");
const [start, setStart] = React.useState("");
const [end, setEnd] = React.useState("");
return (
<form
className="mt-3 flex flex-col gap-3"
onSubmit={(e) => {
e.preventDefault();
onSubmit((fd) => {
fd.set("start", start ? new Date(start).toISOString() : "");
fd.set("end", end ? new Date(end).toISOString() : "");
});
}}
>
<label className="flex flex-col gap-1 text-sm">
<span className="text-muted-foreground">{t("bulkScheduleStart")}</span>
<input
type="datetime-local"
value={start}
onChange={(e) => setStart(e.target.value)}
className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none [color-scheme:light] dark:[color-scheme:dark]"
/>
</label>
<label className="flex flex-col gap-1 text-sm">
<span className="text-muted-foreground">{t("bulkScheduleEnd")}</span>
<input
type="datetime-local"
value={end}
onChange={(e) => setEnd(e.target.value)}
className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none [color-scheme:light] dark:[color-scheme:dark]"
/>
</label>
<div className="flex justify-end gap-2">
<Button type="button" variant="outline" onClick={onCancel}>{tCommon("cancel")}</Button>
<Button type="submit" disabled={busy}>{busy ? tCommon("saving") : t("bulkApply")}</Button>
</div>
</form>
);
}

/** Bulk tags form: comma-separated + add/replace mode. */
function BulkTagsForm({
busy,
onSubmit,
onCancel,
}: {
busy: boolean;
onSubmit: (build: (fd: FormData) => void) => void;
onCancel: () => void;
}) {
const t = useTranslations("linksPage");
const tCommon = useTranslations("common");
const [tags, setTags] = React.useState("");
const [mode, setMode] = React.useState<"add" | "replace">("add");
return (
<form
className="mt-3 flex flex-col gap-3"
onSubmit={(e) => {
e.preventDefault();
onSubmit((fd) => {
fd.set("tags", JSON.stringify(tags.split(",").map((s) => s.trim()).filter(Boolean)));
fd.set("mode", mode);
});
}}
>
<label className="flex flex-col gap-1 text-sm">
<span className="text-muted-foreground">{t("bulkTagsLabel")}</span>
<input
value={tags}
onChange={(e) => setTags(e.target.value)}
placeholder={t("bulkTagsPlaceholder")}
className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none"
/>
</label>
<label className="flex flex-col gap-1 text-sm">
<span className="text-muted-foreground">{t("bulkTagsMode")}</span>
<select
value={mode}
onChange={(e) => setMode(e.target.value as "add" | "replace")}
className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none [color-scheme:light] dark:[color-scheme:dark]"
>
<option value="add">{t("bulkTagsModeAdd")}</option>
<option value="replace">{t("bulkTagsModeReplace")}</option>
</select>
</label>
<div className="flex justify-end gap-2">
<Button type="button" variant="outline" onClick={onCancel}>{tCommon("cancel")}</Button>
<Button type="submit" disabled={busy || tags.trim() === ""}>{busy ? tCommon("saving") : t("bulkApply")}</Button>
</div>
</form>
);
}

/** Bulk move form: target page picker. */
function BulkMoveForm({
pages,
busy,
onSubmit,
onCancel,
}: {
pages: Array<{ id: number; name: string }>;
busy: boolean;
onSubmit: (build: (fd: FormData) => void) => void;
onCancel: () => void;
}) {
const t = useTranslations("linksPage");
const tCommon = useTranslations("common");
const [target, setTarget] = React.useState("");
return (
<form
className="mt-3 flex flex-col gap-3"
onSubmit={(e) => {
e.preventDefault();
onSubmit((fd) => fd.set("targetPageId", target));
}}
>
<label className="flex flex-col gap-1 text-sm">
<span className="text-muted-foreground">{t("bulkTargetPage")}</span>
<select
value={target}
onChange={(e) => setTarget(e.target.value)}
className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none [color-scheme:light] dark:[color-scheme:dark]"
>
<option value="">{t("bulkTargetChoose")}</option>
{pages.map((p) => (
<option key={p.id} value={p.id}>{p.name}</option>
))}
</select>
</label>
<div className="flex justify-end gap-2">
<Button type="button" variant="outline" onClick={onCancel}>{tCommon("cancel")}</Button>
<Button type="submit" disabled={busy || target === ""}>{busy ? tCommon("saving") : t("bulkApply")}</Button>
</div>
</form>
);
}

/** Bulk UTM form: any subset of the five standard params. */
function BulkUtmForm({
busy,
onSubmit,
onCancel,
}: {
busy: boolean;
onSubmit: (build: (fd: FormData) => void) => void;
onCancel: () => void;
}) {
const t = useTranslations("linksPage");
const tCommon = useTranslations("common");
const [source, setSource] = React.useState("");
const [medium, setMedium] = React.useState("");
const [campaign, setCampaign] = React.useState("");
const [term, setTerm] = React.useState("");
const [content, setContent] = React.useState("");
return (
<form
className="mt-3 flex flex-col gap-2"
onSubmit={(e) => {
e.preventDefault();
onSubmit((fd) => {
fd.set("source", source);
fd.set("medium", medium);
fd.set("campaign", campaign);
fd.set("term", term);
fd.set("content", content);
});
}}
>
{([
["source", source, setSource],
["medium", medium, setMedium],
["campaign", campaign, setCampaign],
["term", term, setTerm],
["content", content, setContent],
] as const).map(([key, value, setter]) => (
<label key={key} className="flex flex-col gap-1 text-sm">
<span className="text-muted-foreground">{t(`bulkUtm_${key}`)}</span>
<input
value={value}
onChange={(e) => setter(e.target.value)}
className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none"
/>
</label>
))}
<p className="text-xs text-muted-foreground">{t("bulkUtmHint")}</p>
<div className="flex justify-end gap-2">
<Button type="button" variant="outline" onClick={onCancel}>{tCommon("cancel")}</Button>
<Button type="submit" disabled={busy}>{busy ? tCommon("saving") : t("bulkApply")}</Button>
</div>
</form>
);
}
