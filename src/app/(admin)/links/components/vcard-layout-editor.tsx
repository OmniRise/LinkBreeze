"use client";

import React from "react";
import { useTranslations } from "next-intl";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
  DragOverlay,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  X, Plus, Phone, Mail, MapPin, Link2, Cake, GripVertical,
  Rows3, Minus, Type, Upload, XCircle, Landmark, Share2, FolderPlus, StickyNote, Info,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconPicker } from "./icon-picker";
import { MarkdownEditor } from "@/components/admin/markdown-editor";
import { uploadVcardRowIcon } from "@/server/actions/uploads";
import { isLucideIconName } from "@/lib/icon-registry";
import { LucideIcon } from "@/components/public/LucideIcon";
import { getSocialIconSvg, detectPlatform, getPlatformLabel } from "@/lib/social-icons";

/**
 * vCard layout editor (2.2) — ONE drag & drop list (dnd-kit, same pattern
 * as the links manager): fields, separators, text blocks and custom
 * sections (titled containers mixing field kinds) are freely arrangeable.
 *
 * Editor rules (user-decided):
 * - a section drops BETWEEN areas, never inside a same-kind run (no
 *   splitting the phone block with a section box)
 * - separators/texts may sit anywhere, even between two phones
 * - the row chip ALWAYS shows an icon: upload > lucide override > brand
 *   (socials) > kind default. Picker overrides, X resets, paperclip
 *   uploads a custom image (icon_url wins over lucide).
 *
 * Divider/text/sections render ONLY in the public popup — never in the
 * .vcf and never in the save selection.
 */

export interface VcPhone {
  label: string;
  value: string;
  type: "cell" | "home" | "work" | "fax" | "other";
  icon?: string;
  iconUrl?: string;
}
export interface VcEmail {
  label: string;
  value: string;
  icon?: string;
  iconUrl?: string;
}
export interface VcAddress {
  label: string;
  street: string;
  zip: string;
  city: string;
  country: string;
  note: string;
  icon?: string;
  iconUrl?: string;
}
export interface VcUrl {
  label: string;
  value: string;
  icon?: string;
  iconUrl?: string;
}
export interface VcSocial {
  platform: string;
  url: string;
  icon?: string;
  iconUrl?: string;
}

/** Editor node: everything carries a uid for dnd-kit. */
export type VcNode =
  | ({ uid: string; kind: "phone" } & VcPhone)
  | ({ uid: string; kind: "email" } & VcEmail)
  | ({ uid: string; kind: "address" } & VcAddress)
  | ({ uid: string; kind: "url" } & VcUrl)
  | ({ uid: string; kind: "social" } & VcSocial)
  | ({ uid: string; kind: "divider"; label?: string; icon?: string; iconUrl?: string })
  | ({ uid: string; kind: "text"; title?: string; body: string; icon?: string; iconUrl?: string })
  | { uid: string; kind: "section"; title?: string; items: VcNode[] };

let uidCounter = 0;
export function nextUid(): string {
  uidCounter += 1;
  return `vc${uidCounter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Assign uids to a stored (uid-less) layout — dialog/settings hydration. */
export function withUids(layout: Array<Record<string, unknown>>): VcNode[] {
  return layout.map((e) => {
    if (e.kind === "section") {
      return {
        kind: "section",
        title: e.title ?? "",
        uid: nextUid(),
        items: ((e.items ?? []) as Array<Record<string, unknown>>).map((it) => ({
          ...it,
          uid: nextUid(),
        })),
      } as VcNode;
    }
    return { ...e, uid: nextUid() } as VcNode;
  });
}

/** Strip uids for the server payload (schema-conformant v4 layout). */
function stripUid({ uid, ...rest }: VcNode): Record<string, unknown> {
  void uid;
  return rest;
}

export function stripUids(layout: VcNode[]): Array<Record<string, unknown>> {
  return layout.map((n) => {
    if (n.kind === "section") {
      return {
        kind: "section",
        title: n.title ?? null,
        items: n.items.map(stripUid),
      };
    }
    return stripUid(n);
  });
}

const KIND_DEFAULT_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  phone: Phone,
  email: Mail,
  address: MapPin,
  url: Link2,
  divider: Minus,
  text: Type,
};

/** SHORT badge names — the full labels live in the field placeholders. */
const KIND_LABEL_KEY: Record<string, string> = {
  phone: "vcardTypeBadgePhone",
  email: "vcardTypeBadgeEmail",
  address: "vcardTypeBadgeAddress",
  url: "vcardTypeBadgeLink",
  social: "vcardTypeBadgeSocial",
  divider: "vcardDivider",
  text: "vcardText",
};

const SMALL_INPUT =
  "h-8 w-full rounded-md border border-border bg-background px-2 py-1 text-sm shadow-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-violet focus-visible:ring-2 focus-visible:ring-violet/20";

/** ── Row chip: upload > lucide override > brand (socials) > default ── */
function RowChip({
  kind,
  icon,
  iconUrl,
  socialUrl,
  onChangeIcon,
  onChangeIconUrl,
}: {
  kind: string;
  icon?: string;
  iconUrl?: string;
  socialUrl?: string;
  onChangeIcon: (name: string) => void;
  onChangeIconUrl: (url: string) => void;
}) {
  const t = useTranslations("linksPage");
  const [uploading, setUploading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const brandSvg = React.useMemo(() => {
    if (iconUrl || icon || kind !== "social" || !socialUrl) return null;
    const detected = detectPlatform(socialUrl);
    return detected ? getSocialIconSvg(detected) : null;
  }, [kind, socialUrl, icon, iconUrl]);

  const DefaultComp = KIND_DEFAULT_ICON[kind];

  const doUpload = async (file: File) => {
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("file", file);
      const res = await uploadVcardRowIcon(fd);
      if (res.success) onChangeIconUrl(res.url);
      else setError(res.error);
    } catch {
      setError(t("vcardIconUploadFailed"));
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="relative flex flex-col items-center gap-0.5">
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          className="flex size-7 items-center justify-center rounded-lg bg-violet/10 text-violet"
          aria-expanded={pickerOpen}
          aria-label={t("chooseIcon")}
          title={t("chooseIcon")}
          onClick={() => setPickerOpen((o) => !o)}
        >
          {iconUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={iconUrl} alt="" className="size-[15px] rounded object-cover" />
          ) : brandSvg ? (
            <span
              aria-hidden
              className="flex size-[15px] items-center justify-center [&>svg]:h-[15px] [&>svg]:w-[15px]"
              dangerouslySetInnerHTML={{ __html: brandSvg }}
            />
          ) : icon && isLucideIconName(icon) ? (
            <LucideIcon name={icon} size={15} />
          ) : DefaultComp ? (
            <DefaultComp className="size-[15px]" />
          ) : null}
        </button>
        <button
          type="button"
          className="rounded p-0.5 text-muted-foreground/60 hover:text-foreground"
          aria-label={t("vcardUploadIcon")}
          title={t("vcardUploadIcon")}
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
        >
          <Upload className="size-3" />
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void doUpload(f);
            e.target.value = "";
          }}
        />
      </div>
      {pickerOpen ? (
        <div className="absolute left-9 top-0 z-50 w-64 rounded-lg border border-border bg-background p-2 shadow-lg">
          <IconPicker
            value={icon ?? ""}
            onChange={(name) => {
              onChangeIcon(name);
              onChangeIconUrl(""); // lucide pick clears an upload
              setPickerOpen(false);
            }}
          />
          {iconUrl ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1 w-full text-muted-foreground"
              onClick={() => {
                onChangeIconUrl("");
                setPickerOpen(false);
              }}
            >
              <XCircle className="mr-1 size-3.5" />
              {t("vcardRemoveUpload")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {error ? <p className="max-w-[140px] text-[10px] text-destructive">{error}</p> : null}
    </div>
  );
}

/** ── One draggable node CARD (any kind except section) ──
    Card layout instead of a squeezed grid: header row (handle, icon chip,
    kind inputs that fit, X) + full-width value fields below — nothing can
    collapse to zero width anymore. Text bodies use the shared
    MarkdownEditor (toolbar + shortcuts, same as the popup fields). */
function NodeRow({
  node,
  onPatch,
  onRemove,
}: {
  node: VcNode;
  onPatch: (patch: Partial<VcNode>) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("linksPage");
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: node.uid,
  });

  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const patch = (p: Record<string, unknown>) => onPatch(p as Partial<VcNode>);
  const chipIcon = (node as { icon?: string }).icon;
  const chipIconUrl = (node as { iconUrl?: string }).iconUrl;
  const kindLabel = t(KIND_LABEL_KEY[node.kind] as Parameters<typeof t>[0]);

  const labelInput =
    node.kind === "social" ? (
      // Social rows have NO label key in the stored schema — their free
      // text input edits the PLATFORM label (rendered above the URL on
      // the card). Left empty, the save derives it from the URL host.
      <input
        className={SMALL_INPUT}
        value={node.platform}
        onChange={(e) => patch({ platform: e.target.value })}
        maxLength={40}
        placeholder={t("vcardPlatform")}
        aria-label={t("vcardPlatform")}
      />
    ) : (
      <input
        className={SMALL_INPUT}
        value={node.kind === "divider" ? (node.label ?? "") : (node as { label?: string }).label ?? ""}
        onChange={(e) => patch({ label: e.target.value })}
        maxLength={60}
        placeholder={t("vcardLabelOptional")}
        aria-label={t("vcardLabelOptional")}
      />
    );

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="rounded-xl border border-border/70 bg-background/60 p-2"
    >
      {/* header: handle + chip + label/type + X */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          className="cursor-grab touch-none rounded p-1 text-muted-foreground/50 hover:text-foreground active:cursor-grabbing"
          aria-label={t("vcardDragHandle")}
          title={t("vcardDragHandle")}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </button>

        <RowChip
          kind={node.kind}
          icon={chipIcon}
          iconUrl={chipIconUrl}
          socialUrl={node.kind === "social" ? node.url : undefined}
          onChangeIcon={(name) => patch({ icon: name || undefined })}
          onChangeIconUrl={(url) => patch({ iconUrl: url || undefined })}
        />

        <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
          {kindLabel}
        </span>

        {/* header inputs that fit on one line */}
        {node.kind === "phone" ? (
          <select
            className="h-8 w-28 shrink-0 rounded-md border border-border bg-background px-2 py-1 text-sm shadow-sm outline-none transition-colors focus-visible:border-violet focus-visible:ring-2 focus-visible:ring-violet/20"
            value={node.type}
            onChange={(e) => patch({ type: e.target.value })}
            aria-label={t("vcardTypeTechLabel")}
            title={t("vcardTypeTechHint")}
          >
            <option value="cell">{t("vcardTypeCell")}</option>
            <option value="home">{t("vcardTypeHome")}</option>
            <option value="work">{t("vcardTypeWork")}</option>
            <option value="fax">{t("vcardTypeFax")}</option>
            <option value="other">{t("vcardTypeOther")}</option>
          </select>
          ) : null}
        {node.kind === "phone" ? (
          <span
            aria-hidden
            className="text-muted-foreground/60"
            title={t("vcardTypeTechHint")}
          >
            <Info className="size-3.5" />
          </span>
        ) : null}
        {node.kind === "divider" ? (
          <input
            className={SMALL_INPUT}
            value={node.label ?? ""}
            onChange={(e) => patch({ label: e.target.value })}
            maxLength={60}
            placeholder={t("vcardDividerLabel")}
            aria-label={t("vcardDividerLabel")}
          />
        ) : null}
        {node.kind === "text" ? (
          <input
            className={SMALL_INPUT}
            value={node.title ?? ""}
            onChange={(e) => patch({ title: e.target.value })}
            maxLength={80}
            placeholder={t("vcardTextTitle")}
            aria-label={t("vcardTextTitle")}
          />
        ) : null}

        <div className="flex-1" />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
          onClick={onRemove}
          aria-label={t("vcardRemove")}
          title={t("vcardRemove")}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* full-width fields */}
      <div className="mt-1.5 space-y-1.5 pl-1">
        {node.kind !== "divider" && node.kind !== "text" ? labelInput : null}

        {node.kind === "phone" ? (
          <input className={SMALL_INPUT} value={node.value} onChange={(e) => patch({ value: e.target.value })} maxLength={60} type="tel" placeholder="+49 170 1234567" aria-label={t("vcardFieldPhone")} />
        ) : null}
        {node.kind === "email" ? (
          <input className={SMALL_INPUT} value={node.value} onChange={(e) => patch({ value: e.target.value })} maxLength={200} type="email" placeholder="mail@example.com" aria-label={t("vcardFieldEmail")} />
        ) : null}
        {node.kind === "address" ? (
          <>
            <input className={SMALL_INPUT} value={node.street} onChange={(e) => patch({ street: e.target.value })} maxLength={300} placeholder={t("vcardStreet")} aria-label={t("vcardStreet")} />
            <div className="grid grid-cols-3 gap-1.5">
              <input className={SMALL_INPUT} value={node.zip} onChange={(e) => patch({ zip: e.target.value })} maxLength={30} placeholder={t("vcardZip")} aria-label={t("vcardZip")} />
              <input className={SMALL_INPUT} value={node.city} onChange={(e) => patch({ city: e.target.value })} maxLength={120} placeholder={t("vcardCity")} aria-label={t("vcardCity")} />
              <input className={SMALL_INPUT} value={node.country} onChange={(e) => patch({ country: e.target.value })} maxLength={120} placeholder={t("vcardCountry")} aria-label={t("vcardCountry")} />
            </div>
          </>
        ) : null}
        {node.kind === "url" ? (
          <input className={SMALL_INPUT} value={node.value} onChange={(e) => patch({ value: e.target.value })} maxLength={500} type="url" placeholder="https://" aria-label={t("vcardFieldUrl")} />
        ) : null}
        {node.kind === "social" ? (
          <input
            className={SMALL_INPUT}
            value={node.url}
            onChange={(e) => {
              const url = e.target.value;
              // Auto-fill the platform label as soon as the URL matches a
              // known host — only while it is still untouched; an explicit
              // label the operator typed is never overwritten. Unknown
              // hosts stay empty here; the save derives a fallback.
              const next: Record<string, unknown> = { url };
              if (!node.platform.trim()) {
                const detected = detectPlatform(url.trim());
                if (detected) next.platform = getPlatformLabel(detected);
              }
              patch(next);
            }}
            maxLength={500}
            type="url"
            placeholder="https://instagram.com/..."
            aria-label={t("vcardFieldSocial")}
          />
        ) : null}
        {node.kind === "text" ? (
          <div aria-label={t("vcardTextBody")}>
            <MarkdownEditor
              id={`vctext-${node.uid}`}
              name={`vctext-${node.uid}`}
              value={node.body}
              onChange={(e) => patch({ body: e.target.value })}
              rows={4}
              maxLength={600}
              placeholder={t("vcardTextBody")}
              footer={false}
              ariaLabel={t("vcardTextBody")}
              textareaClassName="min-h-[96px] w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm shadow-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-violet focus-visible:ring-2 focus-visible:ring-violet/20"
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** ── Draggable custom section container ── */
function SectionNode({
  node,
  onPatch,
  onRemove,
  onItemPatch,
  onItemRemove,
  onItemAdd,
  renderAddMenu,
}: {
  node: Extract<VcNode, { kind: "section" }>;
  onPatch: (patch: Partial<Extract<VcNode, { kind: "section" }>>) => void;
  onRemove: () => void;
  onItemPatch: (uid: string, patch: Record<string, unknown>) => void;
  onItemRemove: (uid: string) => void;
  onItemAdd: (kind: string) => void;
  renderAddMenu: (onPick: (kind: string) => void) => React.ReactNode;
}) {
  const t = useTranslations("linksPage");
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: node.uid,
  });
  const [addOpen, setAddOpen] = React.useState(false);

  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div ref={setNodeRef} style={style} className="rounded-xl border border-violet/30 bg-violet/5 p-2.5">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          className="cursor-grab touch-none rounded p-1 text-muted-foreground/50 hover:text-foreground active:cursor-grabbing"
          aria-label={t("vcardDragHandle")}
          title={t("vcardDragHandle")}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </button>
        <Landmark className="size-4 shrink-0 text-violet" />
        <input
          className={SMALL_INPUT}
          value={node.title ?? ""}
          onChange={(e) => onPatch({ title: e.target.value })}
          maxLength={60}
          placeholder={t("vcardSectionTitle")}
          aria-label={t("vcardSectionTitle")}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
          onClick={onRemove}
          aria-label={t("vcardRemove")}
          title={t("vcardRemove")}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="mt-2 space-y-1.5 pl-4">
        <SortableContext items={node.items.map((it) => it.uid)} strategy={verticalListSortingStrategy}>
          {node.items.map((item) => (
            <NodeRow
              key={item.uid}
              node={item}
              onPatch={(p) => onItemPatch(item.uid, p as Record<string, unknown>)}
              onRemove={() => onItemRemove(item.uid)}
            />
          ))}
        </SortableContext>
        {node.items.length === 0 ? (
          <p className="px-1 py-2 text-[11px] text-muted-foreground">{t("vcardSectionEmpty")}</p>
        ) : null}
        <div className="relative">
          <Button
            type="button"
            variant="outline"
            className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
            onClick={() => setAddOpen((o) => !o)}
          >
            <Plus className="size-3.5" />
            {t("vcardAddField")}
          </Button>
          {addOpen ? (
            <div className="absolute bottom-8 left-0 z-40 w-52 rounded-lg border border-border bg-background p-1.5 shadow-lg">
              {renderAddMenu((kind) => {
                onItemAdd(kind);
                setAddOpen(false);
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** ── Helpers shared with the dialog/settings/preview ── */

function newNode(kind: string): VcNode {
  switch (kind) {
    case "phone": return { uid: nextUid(), kind: "phone", label: "", value: "", type: "cell" };
    case "email": return { uid: nextUid(), kind: "email", label: "", value: "" };
    case "address": return { uid: nextUid(), kind: "address", label: "", street: "", zip: "", city: "", country: "", note: "" };
    case "url": return { uid: nextUid(), kind: "url", label: "", value: "" };
    case "social": return { uid: nextUid(), kind: "social", platform: "", url: "" };
    case "divider": return { uid: nextUid(), kind: "divider", label: "" };
    case "text": return { uid: nextUid(), kind: "text", title: "", body: "" };
    case "section": return { uid: nextUid(), kind: "section", title: "", items: [] };
    default: throw new Error(`unknown kind ${kind}`);
  }
}

export interface VcardLayoutEditorProps {
  layout: VcNode[];
  onChange: (layout: VcNode[]) => void;
}

export function VcardLayoutEditor({ layout, onChange }: VcardLayoutEditorProps) {
  const t = useTranslations("linksPage");
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [activeKind, setActiveKind] = React.useState<string | null>(null);
  const [activeUid, setActiveUid] = React.useState<string | null>(null);

  const patchNode = (uid: string, patch: Record<string, unknown>) => {
    onChange(
      layout.map((n) =>
        n.uid === uid
          ? ({ ...n, ...patch } as VcNode)
          : n.kind === "section"
            ? { ...n, items: n.items.map((it) => (it.uid === uid ? ({ ...it, ...patch } as VcNode) : it)) }
            : n,
      ),
    );
  };

  const removeNode = (uid: string) => {
    onChange(
      layout
        .map((n) => (n.kind === "section" ? { ...n, items: n.items.filter((it) => it.uid !== uid) } : n))
        .filter((n) => n.uid !== uid),
    );
  };

  const addNode = (kind: string, sectionUid?: string) => {
    const node = newNode(kind);
    if (sectionUid) {
      onChange(
        layout.map((n) =>
          n.uid === sectionUid && n.kind === "section" ? { ...n, items: [...n.items, node] } : n,
        ),
      );
    } else {
      onChange([...layout, node]);
    }
  };

  const onDragEnd = (event: DragEndEvent) => {
    setActiveKind(null);
    const { active, over } = event;
    if (!over) return;
    const activeUid = String(active.id);
    const overUid = String(over.id);
    if (activeUid === overUid) return;

    const activeNode = layout.find((n) => n.uid === activeUid);
    const isActiveSection = activeNode?.kind === "section";

    // Container of the OVER node
    const overSection = layout.find(
      (n) => n.kind === "section" && n.items.some((it) => it.uid === overUid),
    ) as Extract<VcNode, { kind: "section" }> | undefined;

    const overContainer: VcNode[] | null = overSection
      ? overSection.items
      : layout.some((n) => n.uid === overUid)
        ? layout
        : null;
    if (!overContainer) return;

    // Rule: sections never nest
    if (isActiveSection && overContainer !== layout) return;
    // Rule: a section dropped into the ROOT must not split a same-kind run
    if (isActiveSection && overContainer === layout) {
      const overIndex = layout.findIndex((n) => n.uid === overUid);
      const activeIndex = layout.findIndex((n) => n.uid === activeUid);
      // insertion index AFTER over (same as dnd-kit's sortable semantics)
      const insertAt = overIndex + (activeIndex > -1 && activeIndex < overIndex ? 0 : 1);
      const without = layout.filter((n) => n.uid !== activeUid);
      // validate against the run at the DROP position (excluding active itself)
      const prev = without[insertAt - 1] ?? without[insertAt];
      const nextN = without[insertAt] ?? without[insertAt - 1];
      const fieldKinds = new Set(["phone", "email", "address", "url", "social"]);
      if (
        prev && nextN && prev !== nextN &&
        fieldKinds.has(prev.kind) && prev.kind === nextN.kind &&
        insertAt > 0 && insertAt < without.length
      ) {
        return; // would split the run — reject silently
      }
    }

    const activeIndexInContainer = overContainer.findIndex((n) => n.uid === activeUid);
    const overIndexInContainer = overContainer.findIndex((n) => n.uid === overUid);

    if (activeIndexInContainer === -1) {
      // Cross-container move. The active node can live at the ROOT or
      // inside ANOTHER section — the recovery lookup used to search only
      // top-level nodes, so dragging an item OUT of a section was a
      // silent no-op (#149 follow-up).
      const activeAtRoot = layout.some((n) => n.uid === activeUid);
      const sourceSection = activeAtRoot
        ? undefined
        : (layout.find(
            (n) => n.kind === "section" && n.items.some((it) => it.uid === activeUid),
          ) as Extract<VcNode, { kind: "section" }> | undefined);
      const node = activeAtRoot
        ? layout.find((n) => n.uid === activeUid)
        : sourceSection?.items.find((it) => it.uid === activeUid);
      if (!node || node.kind === "section") return;

      // 1. remove from the source container
      const without: VcNode[] = activeAtRoot
        ? layout.filter((n) => n.uid !== activeUid)
        : layout.map((n) =>
            n.kind === "section" && n.uid === sourceSection?.uid
              ? { ...n, items: n.items.filter((it) => it.uid !== activeUid) }
              : n,
          );

      // 2. insert into the target container after the over node
      //    (overIndexInContainer is relative to a container that does not
      //    hold the active node, so it stays valid here)
      if (overContainer === layout) {
        const next = [...without];
        next.splice(overIndexInContainer + 1, 0, node);
        onChange(next);
      } else if (overSection) {
        onChange(
          without.map((n) => {
            if (n.kind === "section" && n.uid === overSection.uid) {
              const items = [...n.items];
              items.splice(overIndexInContainer + 1, 0, node);
              return { ...n, items };
            }
            return n;
          }),
        );
      }
      return;
    }

    // same-container reorder
    const next = [...overContainer];
    const [moved] = next.splice(activeIndexInContainer, 1);
    const adjusted = next.findIndex((n) => n.uid === overUid);
    next.splice(adjusted + 1, 0, moved);

    if (overContainer === layout) {
      onChange(next);
    } else if (overSection) {
      onChange(
        layout.map((n) => (n.uid === overSection.uid && n.kind === "section" ? { ...n, items: next } : n)),
      );
    }
  };

  const addMenuKinds: Array<[string, string]> = [
    ["phone", "vcardFieldPhone"],
    ["email", "vcardFieldEmail"],
    ["address", "vcardFieldAddress"],
    ["url", "vcardFieldUrl"],
    ["social", "vcardFieldSocial"],
    ["divider", "vcardAddDivider"],
    ["text", "vcardAddText"],
  ];

  const renderAddMenu = (onPick: (kind: string) => void): React.ReactNode => (
    <>
      {addMenuKinds.map(([kind, key]) => (
        <button
          key={kind}
          type="button"
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
          onClick={() => onPick(kind)}
        >
          {kind === "phone" ? <Phone className="size-3.5" /> : null}
          {kind === "email" ? <Mail className="size-3.5" /> : null}
          {kind === "address" ? <MapPin className="size-3.5" /> : null}
          {kind === "url" ? <Link2 className="size-3.5" /> : null}
          {kind === "social" ? <Share2 className="size-3.5" /> : null}
          {kind === "divider" ? <Minus className="size-3.5" /> : null}
          {kind === "text" ? <Type className="size-3.5" /> : null}
          {t(key as Parameters<typeof t>[0])}
        </button>
      ))}
    </>
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={(e) => {
        const uid = String(e.active.id);
        setActiveUid(uid);
        const n = layout.find((x) => x.uid === uid);
        setActiveKind(n?.kind ?? null);
      }}
      onDragEnd={onDragEnd}
      onDragCancel={() => { setActiveKind(null); setActiveUid(null); }}
    >
      <SortableContext items={layout.map((n) => n.uid)} strategy={verticalListSortingStrategy}>
        <div className="space-y-2">
          {layout.map((node) =>
            node.kind === "section" ? (
              <SectionNode
                key={node.uid}
                node={node}
                onPatch={(p) => patchNode(node.uid, p as Record<string, unknown>)}
                onRemove={() => removeNode(node.uid)}
                onItemPatch={(uid, p) => patchNode(uid, p)}
                onItemRemove={(uid) => removeNode(uid)}
                onItemAdd={(kind) => addNode(kind, node.uid)}
                renderAddMenu={renderAddMenu}
              />
            ) : (
              <NodeRow
                key={node.uid}
                node={node}
                onPatch={(p) => patchNode(node.uid, p as Record<string, unknown>)}
                onRemove={() => removeNode(node.uid)}
              />
            ),
          )}
        </div>
      </SortableContext>
      <DragOverlay>
        {activeKind
          ? (() => {
              const node = layout.find((n) => n.uid === activeUid);
              const isSection = activeKind === "section";
              const icon = isSection ? (
                <FolderPlus className="size-3.5 text-violet" />
              ) : activeKind === "text" ? (
                <StickyNote className="size-3.5 text-violet" />
              ) : activeKind === "divider" ? (
                <Minus className="size-3.5 text-violet" />
              ) : (
                <Rows3 className="size-3.5 text-violet" />
              );
              const overlayLabel = isSection
                ? (node && node.kind === "section" && node.title?.trim()) || t("vcardAddSection")
                : activeKind === "text"
                  ? (node && node.kind === "text" && node.title?.trim()) || t("vcardText")
                  : activeKind === "divider"
                    ? (node && node.kind === "divider" && node.label?.trim()) || t("vcardDivider")
                    : t((KIND_LABEL_KEY[activeKind] ?? "vcardFieldPhone") as Parameters<typeof t>[0]);
              return (
                <div className="flex items-center gap-2 rounded-lg border border-violet/40 bg-background px-3 py-1.5 text-xs shadow-lg">
                  {icon}
                  {overlayLabel}
                </div>
              );
            })()
          : null}
      </DragOverlay>

      {/* Add row: field kinds + section */}
      <div className="relative mt-1 flex flex-wrap gap-2">
        <div className="relative">
          <Button
            type="button"
            variant="outline"
            className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
            onClick={() => addNode("phone")}
          >
            <Plus className="size-3.5" />
            {t("vcardFieldPhone")}
          </Button>
        </div>
        <Button type="button" variant="outline" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground" onClick={() => addNode("email")}>
          <Plus className="size-3.5" /> {t("vcardFieldEmail")}
        </Button>
        <Button type="button" variant="outline" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground" onClick={() => addNode("address")}>
          <Plus className="size-3.5" /> {t("vcardFieldAddress")}
        </Button>
        <Button type="button" variant="outline" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground" onClick={() => addNode("url")}>
          <Plus className="size-3.5" /> {t("vcardFieldUrl")}
        </Button>
        <Button type="button" variant="outline" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground" onClick={() => addNode("social")}>
          <Plus className="size-3.5" /> {t("vcardFieldSocial")}
        </Button>
        <div className="relative">
          <Button
            type="button"
            variant="outline"
            className="h-7 gap-1.5 border-violet/40 px-2 text-xs text-foreground"
            onClick={() => addNode("section")}
          >
            <FolderPlus className="size-3.5" />
            {t("vcardAddSection")}
          </Button>
        </div>
        <Button type="button" variant="outline" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground" onClick={() => addNode("divider")}>
          <Plus className="size-3.5" /> {t("vcardAddDivider")}
        </Button>
        <Button type="button" variant="outline" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground" onClick={() => addNode("text")}>
          <Plus className="size-3.5" /> {t("vcardAddText")}
        </Button>
      </div>
    </DndContext>
  );
}

/** ── Preview: mirrors the public modal from the same layout ── */
function PreviewIcon({ node }: { node: VcNode }) {
  const n = node as { kind: string; icon?: string; iconUrl?: string; url?: string };
  const brandSvg =
    n.kind === "social" && !n.icon && !n.iconUrl
      ? (() => {
          const detected = detectPlatform(n.url ?? "");
          return detected ? getSocialIconSvg(detected) : null;
        })()
      : null;
  if (n.iconUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={n.iconUrl} alt="" className="size-[15px] rounded object-cover" />;
  }
  if (brandSvg) {
    return (
      <span
        aria-hidden
        className="flex size-[15px] items-center justify-center [&>svg]:h-[15px] [&>svg]:w-[15px]"
        dangerouslySetInnerHTML={{ __html: brandSvg }}
      />
    );
  }
  if (n.icon && isLucideIconName(n.icon)) {
    return <LucideIcon name={n.icon} size={15} />;
  }
  const Comp = KIND_DEFAULT_ICON[n.kind];
  return Comp ? <Comp className="size-[15px]" /> : null;
}

export function VcardLayoutPreview({
  layout,
  title,
  organization,
  jobTitle,
  birthday,
  note,
  avatarUrl,
}: {
  layout: VcNode[];
  title: string;
  organization: string;
  jobTitle: string;
  birthday: string;
  note: string;
  avatarUrl?: string | null;
}) {
  const t = useTranslations("linksPage");
  const stop = (e: React.MouseEvent) => e.preventDefault();
  const sub = [organization.trim(), jobTitle.trim()].filter(Boolean).join(" · ");
  const initial = (title.trim() || "?").charAt(0).toUpperCase();

  const hrefOf = (node: VcNode): string | null => {
    switch (node.kind) {
      case "phone": {
        const clean = node.value.replace(/[^0-9+().\s-]/g, "").trim();
        return clean ? `tel:${clean.replace(/\s+/g, "")}` : null;
      }
      case "email":
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(node.value.trim())
          ? `mailto:${encodeURIComponent(node.value.trim())}`
          : null;
      case "address": {
        const query = [node.street, node.zip, node.city, node.country].map((x) => x.trim()).filter(Boolean).join(", ");
        return query
          ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
          : null;
      }
      case "url":
        return /^https?:\/\//i.test(node.value.trim()) ? node.value.trim() : null;
      case "social": {
        const u = (node as { url?: string }).url?.trim() ?? "";
        return /^https?:\/\//i.test(u) ? u : null;
      }
      default:
        return null;
    }
  };

  const valueOf = (node: VcNode): string => {
    switch (node.kind) {
      case "address":
        return [node.street, node.zip, node.city, node.country].map((x) => x.trim()).filter(Boolean).join(", ");
      case "social":
        return node.url;
      case "divider":
        return node.label ?? "";
      case "text":
        return node.body;
      default:
        return (node as { value?: string }).value ?? "";
    }
  };

  const labelOf = (node: VcNode): string | null => {
    switch (node.kind) {
      case "phone": return node.label.trim() || null;
      case "email": return node.label.trim() || null;
      case "address": return node.label.trim() || null;
      case "url": return node.label.trim() || null;
      case "social": return node.platform.trim() || null;
      case "divider": return node.label?.trim() || null;
      case "text": return node.title?.trim() || null;
      default: return null;
    }
  };

  const renderNode = (node: VcNode, key: string): React.ReactNode => {
    if (node.kind === "section") {
      return (
        <div key={key} className="mt-2 rounded-lg border border-border/60 p-2">
          {(node.title ?? "").trim() ? (
            <p className="mb-1 text-center text-[10px] uppercase tracking-wide text-muted-foreground/70">{node.title}</p>
          ) : null}
          <div className="space-y-0.5">{node.items.map((it) => renderNode(it, it.uid))}</div>
        </div>
      );
    }
    if (node.kind === "divider") {
      return (node.label ?? "").trim() ? (
        <div key={key} className="mt-2 text-center text-[10px] uppercase tracking-wide text-muted-foreground/70">
          {node.label}
        </div>
      ) : (
        <div key={key} className="mx-2 mt-2 border-t border-border/60" />
      );
    }
    if (node.kind === "text") {
      return (
        <div key={key} className="px-1 py-1">
          {(node.title ?? "").trim() ? (
            <p className="mb-0.5 text-[11px] font-bold text-foreground">{node.title}</p>
          ) : null}
          <p className="whitespace-pre-wrap text-xs leading-snug text-muted-foreground">{node.body}</p>
        </div>
      );
    }
    const href = hrefOf(node);
    const value = valueOf(node);
    const label = labelOf(node);
    const body = (
      <>
        {label ? (
          <span className="block text-[11px] leading-snug text-muted-foreground/70">{label}</span>
        ) : null}
        <span className="block truncate text-[13px] font-medium leading-snug text-foreground">{value}</span>
      </>
    );
    const inner = (
      <>
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet/10 text-violet"
        >
          <PreviewIcon node={node} />
        </span>
        <span className="min-w-0">{body}</span>
      </>
    );
    return href ? (
      <a key={key} href={href} onClick={stop} className="flex items-center gap-2.5 rounded-md py-1 pl-1 pr-2 transition-colors hover:bg-accent/10">
        {inner}
      </a>
    ) : (
      <div key={key} className="flex items-center gap-2.5 rounded-md py-1 pl-1 pr-2">{inner}</div>
    );
  };

  return (
    <div className="w-full max-w-[340px] overflow-hidden rounded-xl border border-border bg-background shadow-sm" aria-hidden="true">
      <div className="flex items-center gap-3 border-b border-border/70 bg-accent/10 px-4 py-3">
        {avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={avatarUrl} alt="" className="size-10 shrink-0 rounded-full border border-border object-cover" />
        ) : (
          <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-violet/15 text-sm font-bold text-violet">
            {initial}
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-bold">{title.trim() || "…"}</p>
          {sub ? <p className="truncate text-xs text-muted-foreground">{sub}</p> : null}
        </div>
      </div>
      <div className="px-2 py-2">
        {layout.map((n) => renderNode(n, n.uid))}
        {birthday.trim() ? (
          <div className="flex items-center gap-2.5 rounded-md py-1 pl-1 pr-2">
            <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet/10 text-violet">
              <Cake className="size-[15px]" />
            </span>
            <span className="min-w-0">
              <span className="block text-[11px] leading-snug text-muted-foreground/70">{t("vcardBirthday")}</span>
              <span className="block text-[13px] font-medium leading-snug text-foreground">{birthday}</span>
            </span>
          </div>
        ) : null}
        {note.trim() ? (
          <div className="flex items-center gap-2.5 rounded-md py-1 pl-1 pr-2">
            <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet/10 text-violet">
              <StickyNote className="size-[15px]" />
            </span>
            <span className="min-w-0">
              <span className="block text-[11px] leading-snug text-muted-foreground/70">{t("vcardNote")}</span>
              <span className="block text-[13px] font-medium leading-snug text-foreground">{note}</span>
            </span>
          </div>
        ) : null}
        {!layout.some((n) => n.kind !== "divider" && n.kind !== "text" && n.kind !== "section") &&
        !birthday.trim() &&
        !note.trim() ? (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">{t("vcardPreviewEmpty")}</p>
        ) : null}
      </div>
    </div>
  );
}
