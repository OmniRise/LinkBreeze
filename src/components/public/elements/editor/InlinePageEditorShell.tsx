"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  closestCorners,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { ExternalLink, Eye, EyeOff, Pencil, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSavedAction } from "@/hooks/use-saved-action";
import { InlineEditorProvider } from "./EditBlockShells";
import type { EditableBlockMeta } from "./block-meta";
import { updateLink, createLink, deleteLink, toggleLink, createDivider } from "@/server/actions/links";
import { saveSection, deleteSection, reorderContent } from "@/server/actions/sections";
import { setFormPositionAction } from "@/server/actions/forms";
import { updatePageAction } from "@/server/actions/pages";
import { savePageSnapshot } from "@/server/actions/page-snapshots";

/**
 * The inline page editor SHELL (v2 arc): floating toolbar, drag-end
 * persistence, quick-edit sheets, add-block menu — everything the edit
 * chrome needs, operating on EditableBlockMeta. The block CONTENT is
 * rendered by the server (PageFlow + registry) and passed through as
 * children; this shell never re-renders block output, so server-only
 * renderers (GitHub repo embeds) and exact visitor markup are preserved.
 *
 * Every mutation goes through the EXISTING server actions with their
 * exact contracts (updateLink resends the fields zod defaults would
 * silently rewrite: type, isActive, isHighlighted, autoIcon, iconMode,
 * cardStyle). The first mutation snapshots the page (reason "auto") —
 * page versioning is the undo story. Public page surface: English-only
 * labels by design, app-product chrome (not the visitor theme).
 */

/** Link kinds whose url column is a real destination the popover edits. */
const URL_KINDS = new Set(["url", "embed", "email", "phone", "whatsapp", "sms", "file", "custom", "text", "location"]);

/** Build updateLink's FormData the way the link dialog does: fields the
 *  schema defaults would rewrite always carry the row's CURRENT value. */
function buildLinkSaveFormData(meta: EditableBlockMeta, edits: { title?: string; url?: string }): FormData {
  const fd = new FormData();
  fd.set("id", String(meta.id));
  fd.set("type", meta.blockType);
  fd.set("title", edits.title !== undefined ? edits.title : meta.title);
  fd.set("url", edits.url !== undefined ? edits.url : meta.url);
  fd.set("isActive", meta.isActive ? "true" : "false");
  // Defaults the schema would otherwise write: resend the safe values.
  fd.set("isHighlighted", "false");
  fd.set("autoIcon", "true");
  fd.set("iconMode", "auto");
  fd.set("cardStyle", "compact");
  if (meta.sectionId != null) fd.set("sectionId", String(meta.sectionId));
  return fd;
}

export function InlinePageEditorShell({
  pageId,
  slug,
  links,
  sectionIds,
  profile,
  children,
}: {
  pageId: number;
  slug: string;
  /** Metadata for every editable flow/link-family block (incl. inactive). */
  links: EditableBlockMeta[];
  sectionIds: number[];
  profile: { title: string; bio: string };
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const savedAction = useSavedAction();
  const [linkMetas, setLinkMetas] = React.useState<EditableBlockMeta[]>(links);
  const [editingLink, setEditingLink] = React.useState<EditableBlockMeta | null>(null);
  const [editingSection, setEditingSection] = React.useState<EditableBlockMeta | null>(null);
  const [profileOpen, setProfileOpen] = React.useState(false);
  const [profileState, setProfileState] = React.useState(profile);
  const [addOpen, setAddOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState<{ kind: "link" | "section"; id: number; title: string } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);
  const [addLinkTitle, setAddLinkTitle] = React.useState("");
  const [addLinkUrl, setAddLinkUrl] = React.useState("");
  const [addSectionTitle, setAddSectionTitle] = React.useState("");

  const [lastLinks, setLastLinks] = React.useState(links);
  if (links !== lastLinks) {
    setLastLinks(links);
    setLinkMetas(links);
  }

  // ── Undo story: snapshot before the FIRST mutation of this session ──
  const snapshottedRef = React.useRef(false);
  const withSnapshot = React.useCallback(
    async (fn: () => Promise<unknown>): Promise<unknown> => {
      if (!snapshottedRef.current) {
        snapshottedRef.current = true;
        try {
          const fd = new FormData();
          fd.set("pageId", String(pageId));
          fd.set("reason", "auto");
          await savePageSnapshot(fd);
        } catch {
          // Failure-tolerant: the instance backup stays the outer net.
        }
      }
      return fn();
    },
    [pageId],
  );

  const failed = (result: unknown): string | null => {
    const res = result as { success?: boolean; error?: string } | null;
    if (res && typeof res === "object" && res.success === false) {
      return res.error ?? "Something went wrong. Please try again.";
    }
    return null;
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  // ── Quick-edit mutations ──────────────────────────────────────────────
  const saveLinkEdits = async (meta: EditableBlockMeta, title: string, url: string) => {
    setError(null);
    const result = await withSnapshot(() => savedAction.run(updateLink, buildLinkSaveFormData(meta, { title, url })));
    const err = failed(result);
    if (err) {
      setError(err);
      return;
    }
    setLinkMetas((prev) => prev.map((m) => (m.id === meta.id && m.kind === "link" ? { ...m, title, url } : m)));
    setEditingLink(null);
    setToast("Block updated");
  };

  const doToggleLink = async (meta: EditableBlockMeta) => {
    setError(null);
    const result = await withSnapshot(() => savedAction.run(toggleLink, meta.id));
    const err = failed(result);
    if (err) {
      setError(err);
      return;
    }
    setLinkMetas((prev) => prev.map((m) => (m.id === meta.id && m.kind === "link" ? { ...m, isActive: !m.isActive } : m)));
    setEditingLink(null);
    setToast(meta.isActive ? "Block hidden" : "Block visible");
  };

  const saveSectionEdits = async (meta: EditableBlockMeta, title: string, icon: string) => {
    setError(null);
    const fd = new FormData();
    fd.set("id", String(meta.id));
    fd.set("pageId", String(pageId));
    fd.set("title", title);
    if (icon.trim()) fd.set("icon", icon.trim());
    const result = await withSnapshot(() => savedAction.run(saveSection, fd));
    const err = failed(result);
    if (err) {
      setError(err);
      return;
    }
    setEditingSection(null);
    setToast("Section updated");
  };

  const saveProfile = async (title: string, bio: string) => {
    setError(null);
    const fd = new FormData();
    // updatePageAction reads pageId (not id) — its own FormData contract.
    fd.set("pageId", String(pageId));
    fd.set("title", title);
    fd.set("bio", bio);
    const result = await withSnapshot(() => savedAction.run(updatePageAction, fd));
    const err = failed(result);
    if (err) {
      setError(err);
      return;
    }
    setProfileState({ title, bio });
    setProfileOpen(false);
    setToast("Profile updated");
  };

  const addLink = async () => {
    setError(null);
    const fd = new FormData();
    fd.set("pageId", String(pageId));
    fd.set("title", addLinkTitle.trim());
    fd.set("url", addLinkUrl.trim());
    fd.set("type", "url");
    fd.set("isActive", "true");
    const result = await withSnapshot(() => savedAction.run(createLink, fd));
    const err = failed(result);
    if (err) {
      setError(err);
      return;
    }
    setAddOpen(false);
    setAddLinkTitle("");
    setAddLinkUrl("");
    setToast("Link added");
  };

  const addDivider = async () => {
    setError(null);
    const result = await withSnapshot(() => savedAction.run(createDivider, pageId));
    const err = failed(result);
    if (err) {
      setError(err);
      return;
    }
    setAddOpen(false);
    setToast("Divider added");
  };

  const addSection = async () => {
    setError(null);
    const fd = new FormData();
    fd.set("pageId", String(pageId));
    fd.set("title", addSectionTitle.trim());
    const result = await withSnapshot(() => savedAction.run(saveSection, fd));
    const err = failed(result);
    if (err) {
      setError(err);
      return;
    }
    setAddOpen(false);
    setAddSectionTitle("");
    setToast("Section added");
  };

  const doDelete = async () => {
    if (!deleting) return;
    const { kind, id } = deleting;
    const fd = new FormData();
    fd.set("id", String(id));
    const action = kind === "link" ? deleteLink : deleteSection;
    setError(null);
    const result = await withSnapshot(() => savedAction.run(action, fd));
    const err = failed(result);
    if (err) {
      setError(err);
      return;
    }
    if (kind === "link") setLinkMetas((prev) => prev.filter((m) => !(m.kind === "link" && m.id === id)));
    setDeleting(null);
    setEditingLink(null);
    setEditingSection(null);
    setToast("Block deleted");
  };

  // ── Drag-end persistence: the SAME server contracts the dashboard uses.
  //    No optimistic block re-render — the server refresh repaints the
  //    (server-composed) flow in its new order. ───────────────────────────
  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;
    const activeId = String(active.id);
    const overId = String(over.id);

    const activeLink = activeId.startsWith("link:") ? linkMetas.find((m) => m.key === activeId) : undefined;
    const activeIsForm = activeId.startsWith("form:");
    if (!activeLink && !activeIsForm) return;

    let targetSectionId: number | null;
    if (overId.startsWith("section:")) {
      const raw = overId.slice(8);
      targetSectionId = raw === "none" ? null : Number(raw);
    } else {
      const overMeta = linkMetas.find((m) => m.key === overId);
      targetSectionId = overMeta ? overMeta.sectionId : null;
    }

    if (activeLink) {
      const without = linkMetas.filter((m) => m.key !== activeLink.key);
      const updated: EditableBlockMeta = { ...activeLink, sectionId: targetSectionId };
      let insertAt = without.length;
      const overMeta = linkMetas.find((m) => m.key === overId);
      if (overMeta) {
        const fromIdx = linkMetas.findIndex((m) => m.key === activeLink.key);
        const overIdx = without.findIndex((m) => m.key === overId);
        const overIdxOrig = linkMetas.findIndex((m) => m.key === overId);
        insertAt = fromIdx < overIdxOrig ? overIdx + 1 : overIdx;
      }
      const next = [...without.slice(0, insertAt), updated, ...without.slice(insertAt)];
      setLinkMetas(next);
      await withSnapshot(() =>
        savedAction.run(reorderContent, {
          linkOrder: next.map((m) => ({ id: m.id, sectionId: m.sectionId })),
          sectionOrder: sectionIds,
        }),
      );
      return;
    }

    if (activeIsForm) {
      const formId = Number(activeId.slice(5));
      const fd = new FormData();
      fd.set("formId", String(formId));
      fd.set("sectionId", targetSectionId === null ? "" : String(targetSectionId));
      const overMeta = linkMetas.find((m) => m.key === overId);
      const sectionLinks = linkMetas.filter((m) => m.sectionId === targetSectionId);
      const lastInSection = sectionLinks[sectionLinks.length - 1];
      const orderIndex = overMeta
        ? Math.max(0, overMeta.orderIndex)
        : lastInSection
          ? Math.max(0, lastInSection.orderIndex)
          : 0;
      fd.set("orderIndex", String(orderIndex));
      await withSnapshot(() => savedAction.run(setFormPositionAction, fd));
    }
  };

  return (
    <InlineEditorProvider
      value={{
        openLinkEditor: (meta) => setEditingLink(meta),
        openSectionEditor: (meta) => setEditingSection(meta),
      }}
    >
      <div data-inline-editor>
        {/* Floating edit toolbar — bottom, thumb-reachable. */}
        <div
          className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-[480px] items-center gap-1 rounded-full border bg-background/95 px-3 py-2 shadow-lg backdrop-blur"
          style={{ borderColor: "var(--border)" }}
        >
          <button
            type="button"
            onClick={() => setProfileOpen(true)}
            className="flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            <Pencil aria-hidden className="size-3.5" />
            Profile
          </button>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            <Plus aria-hidden className="size-4" />
            Add
          </button>
          <a
            href={`/links?page=${pageId}`}
            className="flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ExternalLink aria-hidden className="size-3.5" />
            Dashboard
          </a>
          <span className="flex-1" />
          <Button type="button" size="sm" className="h-8 rounded-full px-4" onClick={() => router.replace(`/${slug}`)}>
            Done
          </Button>
        </div>

        <DndContext id="inline-editor-dnd" sensors={sensors} collisionDetection={closestCorners} onDragEnd={handleDragEnd}>
          {children}
        </DndContext>

        {/* ── Link quick-edit sheet ── */}
        <Dialog open={editingLink !== null} onOpenChange={(v) => { if (!v) setEditingLink(null); }}>
          <DialogContent className="sm:max-w-md">
            {editingLink ? (
              <>
                <DialogHeader>
                  <DialogTitle>Edit block</DialogTitle>
                  <DialogDescription>
                    {editingLink.blockType === "divider"
                      ? "A thematic break between blocks."
                      : "Quick edits here — the full editor lives in the dashboard."}
                  </DialogDescription>
                </DialogHeader>
                {editingLink.blockType !== "divider" ? (
                  <div className="flex flex-col gap-3">
                    <label className="flex flex-col gap-1 text-sm font-medium text-foreground">
                      Title
                      <Input id="inline-edit-title" defaultValue={editingLink.title} maxLength={120} />
                    </label>
                    {URL_KINDS.has(editingLink.blockType) ? (
                      <label className="flex flex-col gap-1 text-sm font-medium text-foreground">
                        URL
                        <Input id="inline-edit-url" defaultValue={editingLink.url} inputMode="url" />
                      </label>
                    ) : null}
                  </div>
                ) : null}
                {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
                <DialogFooter className="flex-row items-center gap-2 sm:justify-between">
                  <div className="flex items-center gap-1">
                    <Button type="button" variant="outline" size="sm" onClick={() => doToggleLink(editingLink)}>
                      {editingLink.isActive ? <EyeOff aria-hidden className="size-3.5" /> : <Eye aria-hidden className="size-3.5" />}
                      {editingLink.isActive ? "Hide" : "Show"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="text-destructive hover:text-destructive"
                      onClick={() => setDeleting({ kind: "link", id: editingLink.id, title: editingLink.title })}
                    >
                      <Trash2 aria-hidden className="size-3.5" />
                      Delete
                    </Button>
                  </div>
                  <Button
                    type="button"
                    onClick={() => {
                      const title = (document.getElementById("inline-edit-title") as HTMLInputElement | null)?.value ?? editingLink.title;
                      const url = (document.getElementById("inline-edit-url") as HTMLInputElement | null)?.value ?? editingLink.url;
                      void saveLinkEdits(editingLink, title.trim(), url.trim());
                    }}
                    disabled={savedAction.pending}
                  >
                    Save
                  </Button>
                </DialogFooter>
              </>
            ) : null}
          </DialogContent>
        </Dialog>

        {/* ── Section quick-edit sheet ── */}
        <Dialog open={editingSection !== null} onOpenChange={(v) => { if (!v) setEditingSection(null); }}>
          <DialogContent className="sm:max-w-md">
            {editingSection ? (
              <>
                <DialogHeader>
                  <DialogTitle>Edit section</DialogTitle>
                  <DialogDescription>The header shown above this group of blocks.</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                  <label className="flex flex-col gap-1 text-sm font-medium text-foreground">
                    Title
                    <Input id="inline-section-title" defaultValue={editingSection.title} maxLength={80} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm font-medium text-foreground">
                    Icon (optional emoji)
                    <Input id="inline-section-icon" defaultValue="" maxLength={8} placeholder="Optional" />
                  </label>
                </div>
                {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
                <DialogFooter className="flex-row items-center gap-2 sm:justify-between">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setDeleting({ kind: "section", id: editingSection.id, title: editingSection.title })}
                  >
                    <Trash2 aria-hidden className="size-3.5" />
                    Delete
                  </Button>
                  <Button
                    type="button"
                    onClick={() => {
                      const title = (document.getElementById("inline-section-title") as HTMLInputElement | null)?.value ?? editingSection.title;
                      const icon = (document.getElementById("inline-section-icon") as HTMLInputElement | null)?.value ?? "";
                      void saveSectionEdits(editingSection, title.trim(), icon.trim());
                    }}
                    disabled={savedAction.pending}
                  >
                    Save
                  </Button>
                </DialogFooter>
              </>
            ) : null}
          </DialogContent>
        </Dialog>

        {/* ── Profile quick-edit sheet ── */}
        <Dialog open={profileOpen} onOpenChange={setProfileOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Edit profile</DialogTitle>
              <DialogDescription>The name and bio at the top of the page.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-sm font-medium text-foreground">
                Name
                <Input id="inline-profile-title" defaultValue={profileState.title} maxLength={80} />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium text-foreground">
                Bio
                <Input id="inline-profile-bio" defaultValue={profileState.bio} maxLength={300} />
              </label>
            </div>
            {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button
                type="button"
                onClick={() => {
                  const title = (document.getElementById("inline-profile-title") as HTMLInputElement | null)?.value ?? profileState.title;
                  const bio = (document.getElementById("inline-profile-bio") as HTMLInputElement | null)?.value ?? profileState.bio;
                  void saveProfile(title.trim(), bio);
                }}
                disabled={savedAction.pending}
              >
                Save
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ── Add-block menu ── */}
        <Dialog open={addOpen} onOpenChange={setAddOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Add a block</DialogTitle>
              <DialogDescription>Embeds, calendar events and forms live in the dashboard editor.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <p className="text-sm font-medium text-foreground">Link</p>
                <Input placeholder="Title" value={addLinkTitle} onChange={(e) => setAddLinkTitle(e.target.value)} maxLength={120} />
                <Input placeholder="https://example.com" value={addLinkUrl} onChange={(e) => setAddLinkUrl(e.target.value)} inputMode="url" />
                <Button type="button" variant="outline" size="sm" onClick={addLink} disabled={savedAction.pending || !addLinkTitle.trim()}>
                  Add link
                </Button>
              </div>
              <div className="flex flex-col gap-2">
                <p className="text-sm font-medium text-foreground">Divider</p>
                <Button type="button" variant="outline" size="sm" onClick={addDivider} disabled={savedAction.pending}>
                  Add divider
                </Button>
              </div>
              <div className="flex flex-col gap-2">
                <p className="text-sm font-medium text-foreground">Section</p>
                <Input placeholder="Section title" value={addSectionTitle} onChange={(e) => setAddSectionTitle(e.target.value)} maxLength={80} />
                <Button type="button" variant="outline" size="sm" onClick={addSection} disabled={savedAction.pending || !addSectionTitle.trim()}>
                  Add section
                </Button>
              </div>
              {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ── Delete confirm ── */}
        <Dialog open={deleting !== null} onOpenChange={(v) => { if (!v) setDeleting(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Delete this block?</DialogTitle>
              <DialogDescription>
                {deleting?.kind === "section"
                  ? "Blocks inside the section move to the top of the page. You can undo this from Version history while still in edit mode."
                  : "The block is removed from the page. You can undo this from Version history while still in edit mode."}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleting(null)}>Cancel</Button>
              <Button type="button" variant="destructive" onClick={doDelete} disabled={savedAction.pending}>
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {toast ? (
          <div
            role="status"
            className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full border bg-background px-4 py-2 text-sm font-medium text-foreground shadow-lg"
            style={{ borderColor: "var(--border)" }}
          >
            {toast}
          </div>
        ) : null}
        {error && !editingLink && !editingSection && !addOpen ? (
          <div
            role="alert"
            className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full border bg-background px-4 py-2 text-sm font-medium text-destructive shadow-lg"
            style={{ borderColor: "var(--border)" }}
          >
            {error}
          </div>
        ) : null}
      </div>
    </InlineEditorProvider>
  );
}
