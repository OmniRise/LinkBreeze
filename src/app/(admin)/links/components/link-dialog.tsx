"use client";

import * as React from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  createLink,
  updateLink,
} from "@/server/actions/links";
import type { LinkRow, LinkSectionRow, ThemeRow } from "@/server/queries";
import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import { MarkdownEditor } from "@/components/admin/markdown-editor";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  LINK_TYPES,
  getUrlLabel,
  getUrlPlaceholder,
  prefixLinkUrl,
} from "../link-helpers";
import { LucideIcon, isLucideIconName } from "@/components/public/LucideIcon";
import { ChevronDownIcon, EyeIcon, EyeOffIcon, GripVertical, ImagePlus, Sparkles, UserRound, Upload, X } from "lucide-react";
import { IconPicker } from "./icon-picker";
import type { IconMode } from "@/lib/link-icons";
import { CTA_MAX_BUTTONS, parseCtaConfig, type CtaButton } from "@/lib/cta-config";
import {
  CONTAINER_MAX_ITEMS,
  encodeContainerConfig,
  parseContainerConfig,
  type ContainerItem,
} from "@/lib/container-config";
import {
  encodeFaqConfig,
  parseFaqConfig,
  FAQ_MAX_ITEMS,
  type FaqItem,
} from "@/lib/faq-config";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  normalizeSlug,
  slugError,
  MAX_SLUG_LENGTH,
} from "@/lib/link-slug";
import { parseVCardLinkConfig } from "@/lib/vcard-link";
import {
  VcardLayoutEditor,
  VcardLayoutPreview,
  withUids,
  stripUids,
  type VcNode,
} from "./vcard-layout-editor";
import {
  checkSlugAvailability,
  revealLockSecret,
  setAbTest,
} from "@/server/actions/links";
import { useSavedAction } from "@/hooks/use-saved-action";
import { previewOgData } from "@/server/actions/og-preview";
import { uploadLinkImage, uploadLinkFile } from "@/server/actions/uploads";
import { AbTestEditor } from "./ab-test-editor";
import { CardPreview, PopupBodyPreview } from "./card-preview";
import { POPUP_FOOTER_TEXT_MAX, resolvePopupFooter } from "@/lib/popup-footer";
import {
  loadLinkDraft,
  saveLinkDraft,
  clearLinkDraft,
  linkDraftHasContent,
  type LinkDraft,
} from "@/lib/link-drafts";

/** Derive the dialog's initial icon mode from an editing row (#91). */
function initialIconMode(editing?: LinkRow | null): IconMode {
  if (editing?.iconMode === "lucide" && isLucideIconName(editing.icon)) return "lucide";
  if (editing?.iconMode === "custom" && editing.customIconUrl) return "custom";
  return "auto";
}
import {
  parseUTM,
  stripUTM,
  appendUTM,
  emptyUTM,
  hasUTM,
  type UTMParams,
} from "@/lib/utm";

export interface LinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing?: LinkRow | null;
  pageId?: number;
  sections?: LinkSectionRow[];
  /** Page's resolved theme row — drives the 1:1 live card preview. */
  pageTheme?: ThemeRow | null;
  pageSlug?: string | null;
  /** Page footerText — the source for 'page' popup footers (live preview). */
  pageFooterText?: string | null;
  /**
   * Called once after a successful save, BEFORE the dialog closes —
   * the parent shows the success toast (created vs updated wording,
   * first-link onboarding nudge).
   */
  onSaved?: (info: { created: boolean }) => void;
}

function SectionSelect({
  value,
  onValueChange,
  sections,
}: {
  value: string;
  onValueChange: (v: string | null) => void;
  sections: LinkSectionRow[];
}) {
  const t = useTranslations("linksPage");

  return (
    <FormField label={t("section")}>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger className="w-full">
          {/* Base UI's Value renders the RAW value string in the closed trigger
              unless given a formatter — and our value is String(section.id), so
              without this the trigger showed the id ("3") while the open list
              showed names. Render the section title instead. */}
          <SelectValue>
            {(v: string | null) => {
              if (v == null || v === "none") return t("noSection");
              return sections.find((s) => String(s.id) === v)?.title ?? v;
            }}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{t("noSection")}</SelectItem>
          {sections.map((s) => (
            <SelectItem key={s.id} value={String(s.id)}>
              {isLucideIconName(s.icon) ? (
                <LucideIcon name={s.icon as string} size={14} className="mr-1 inline-block align-[-2px] text-muted-foreground" />
              ) : null}
              {s.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {/* "none" → empty string so the server action stores NULL. */}
      <input type="hidden" name="sectionId" value={value === "none" ? "" : value} />
    </FormField>
  );
}

/**
 * #96 custom /go/ redirect slug — controlled input with a live availability
 * check (debounced 500ms server round-trip; validation itself is local via
 * the pure helpers).
 *
 * onChange normalizes the WHOLE DOM value with keepTrailingSeparator so a
 * separator the user just typed survives the controlled re-render: plain
 * normalization would trim "my-" back to "my" — the SAME string React had —
 * so it skips the update and the next keystroke swallows the separator
 * ("myC" instead of "my-c").
 */
const SLUG_ERROR_KEYS = {
  invalid: "slugErrInvalid",
  reserved: "slugErrReserved",
  numeric: "slugErrNumeric",
  length: "slugErrLength",
} as const;

function SlugField({
  editing,
  initialSlug,
  onSlugChange,
}: {
  editing?: LinkRow | null;
  /** Draft-restored value — wins over the stored row (session remount). */
  initialSlug?: string;
  /** Mirror for the parent's draft persistence. */
  onSlugChange?: (slug: string) => void;
}) {
  const t = useTranslations("linksPage");
  const storedSlug = editing?.redirectSlug ?? "";
  const [value, setValue] = React.useState(initialSlug ?? storedSlug);
  // Set ONLY from the async check callback — render derives everything else
  // (react-hooks/set-state-in-effect forbids sync setState in effects).
  const [lastCheck, setLastCheck] = React.useState<{ slug: string; available: boolean } | null>(null);

  const display = normalizeSlug(value, { keepTrailingSeparator: true });
  const settled = normalizeSlug(value);
  const localReason = settled ? slugError(settled) : null;

  const isOwnStored = !!editing && settled === storedSlug;
  const status: "idle" | "checking" | "available" | "taken" = localReason
    ? "idle"
    : !settled
      ? "idle"
      : isOwnStored
        ? "available"
        : lastCheck?.slug === settled
          ? lastCheck.available
            ? "available"
            : "taken"
          : "checking";

  React.useEffect(() => {
    if (!settled || localReason || isOwnStored) return;
    const timer = setTimeout(async () => {
      const res = await checkSlugAvailability(settled, editing?.id);
      setLastCheck({ slug: settled, available: res.available === true });
    }, 500);
    return () => clearTimeout(timer);
  }, [settled, localReason, isOwnStored, editing]);

  return (
    <FormField label={t("slugLabel")} hint={t("slugHint")}>
      <div className="flex items-center gap-2">
        <span aria-hidden className="shrink-0 text-xs text-muted-foreground">/go/</span>
        <Input
          id="redirectSlug"
          name="redirectSlug"
          value={display}
          onChange={(e) => {
            setValue(e.target.value);
            onSlugChange?.(e.target.value);
          }}
          maxLength={MAX_SLUG_LENGTH + 1}
          placeholder="my-consulting"
          autoComplete="off"
          spellCheck={false}
          className="flex-1"
        />
      </div>
      {localReason ? (
        <p role="alert" className="text-xs text-destructive">{t(SLUG_ERROR_KEYS[localReason])}</p>
      ) : status === "checking" ? (
        <p className="text-xs text-muted-foreground">{t("slugChecking")}</p>
      ) : status === "taken" ? (
        <p role="alert" className="text-xs text-destructive">{t("slugTaken")}</p>
      ) : status === "available" ? (
        <p className="text-xs text-emerald-600">{t("slugAvailable")}</p>
      ) : null}
    </FormField>
  );
}

/** One additional CTA button in the admin editor (index 0 stays the
 *  existing label/window/url fields so a single-button link is unchanged). */
type CtaExtraDraft = {
  /** Stable per-link button id (null = new, the server assigns one). */
  id: number | null;
  label: string;
  url: string;
  row: number;
  scheduled: boolean;
  scheduleStart: string;
  scheduleEnd: string;
  /** Optional vanity alias (/go/<slug>), shares the /go namespace. */
  slug: string;
};

/** Stored canonical UTC string -> the datetime-local value the input wants. */
function toDatetimeInput(value: string | null | undefined): string {
  return value ? value.replace(" ", "T").slice(0, 16) : "";
}

function toCtaDraft(button: CtaButton): CtaExtraDraft {
  return {
    id: button.id,
    label: button.label,
    url: button.url ?? "",
    row: button.row,
    scheduled: !!(button.scheduleStart || button.scheduleEnd),
    scheduleStart: toDatetimeInput(button.scheduleStart),
    scheduleEnd: toDatetimeInput(button.scheduleEnd),
    slug: button.slug ?? "",
  };
}

/** One container item draft: a button living inside a container card. */
type ContainerItemDraft = {
  /** Stable per-link item id (null = new, the server assigns one). */
  id: number | null;
  label: string;
  url: string;
  scheduled: boolean;
  scheduleStart: string;
  scheduleEnd: string;
  /** Optional vanity alias (/go/<slug>), shares the /go namespace. */
  slug: string;
};

function toContainerDraft(item: ContainerItem): ContainerItemDraft {
  return {
    id: item.id,
    label: item.label,
    url: item.url,
    scheduled: !!(item.scheduleStart || item.scheduleEnd),
    scheduleStart: toDatetimeInput(item.scheduleStart),
    scheduleEnd: toDatetimeInput(item.scheduleEnd),
    slug: item.slug ?? "",
  };
}

/** One FAQ item draft: a question/answer pair inside a FAQ card. */
type FaqItemDraft = {
  q: string;
  a: string;
};

function toFaqDraft(item: FaqItem): FaqItemDraft {
  return { q: item.q, a: item.a };
}

/** One draggable extra-CTA card (dnd-kit, same pattern as the vCard editor). */
function SortableCtaCard({
  id,
  btn,
  position,
  canMoveLeft,
  canMoveRight,
  onMoveLeft,
  onMoveRight,
  update,
  remove,
}: {
  id: string;
  btn: CtaExtraDraft;
  position: number;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  onMoveLeft: () => void;
  onMoveRight: () => void;
  update: (patch: Partial<CtaExtraDraft>) => void;
  remove: () => void;
}) {
  const t = useTranslations("linksPage");
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div ref={setNodeRef} style={style} className="rounded-md border border-border/60 p-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-muted"
            aria-label={t("ctaDrag")}
            {...attributes}
            {...listeners}
          >
            <GripVertical className="h-4 w-4" />
          </button>
          <span className="text-xs text-muted-foreground">
            {t("ctaRow")} {btn.row + 1} · {t("ctaPosition")} {position}
          </span>
        </div>
        <details className="relative" data-cta-menu>
          <summary className="cursor-pointer list-none rounded px-1.5 py-0.5 text-base leading-none hover:bg-muted">
            &#8942;
          </summary>
          <div className="absolute right-0 z-20 mt-1 flex w-48 flex-col rounded-md border bg-background p-1 text-sm shadow-md">
            <button
              type="button"
              className="rounded px-2 py-1 text-left hover:bg-muted disabled:opacity-40"
              disabled={!canMoveLeft}
              onClick={onMoveLeft}
            >
              &#8592; {t("ctaMoveLeft")}
            </button>
            <button
              type="button"
              className="rounded px-2 py-1 text-left hover:bg-muted disabled:opacity-40"
              disabled={!canMoveRight}
              onClick={onMoveRight}
            >
              {t("ctaMoveRight")} &#8594;
            </button>
            <button
              type="button"
              className="rounded px-2 py-1 text-left hover:bg-muted"
              onClick={() => update({ row: Math.max(0, btn.row - 1) })}
            >
              {t("ctaRow")} &#8722;
            </button>
            <button
              type="button"
              className="rounded px-2 py-1 text-left hover:bg-muted"
              onClick={() => update({ row: btn.row + 1 })}
            >
              {t("ctaRow")} +
            </button>
            <button
              type="button"
              className="rounded px-2 py-1 text-left text-destructive hover:bg-muted"
              onClick={remove}
            >
              {t("ctaRemove")}
            </button>
          </div>
        </details>
      </div>
      <Input
        value={btn.url}
        onChange={(e) => update({ url: e.target.value })}
        maxLength={2048}
        placeholder="https://"
        className="mt-2"
      />
      <Input
        value={btn.label}
        onChange={(e) => update({ label: e.target.value })}
        maxLength={80}
        placeholder={t("ctaLabel")}
        className="mt-2"
      />
      <label className="mt-2 flex items-center gap-2 text-sm">
        <Switch checked={btn.scheduled} onCheckedChange={(checked) => update({ scheduled: checked })} />
        {t("ctaSchedule")}
      </label>
      {btn.scheduled ? (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Input
            type="datetime-local"
            value={btn.scheduleStart}
            onChange={(e) => update({ scheduleStart: e.target.value })}
          />
          <Input
            type="datetime-local"
            value={btn.scheduleEnd}
            onChange={(e) => update({ scheduleEnd: e.target.value })}
          />
        </div>
      ) : null}
      <div className="mt-2 flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t("ctaSlug")}</span>
        <Input
          value={btn.slug}
          onChange={(e) => update({ slug: e.target.value })}
          maxLength={200}
          placeholder="/go/my-button"
        />
      </div>
    </div>
  );
}


export function LinkDialog({ open, onOpenChange, editing, pageId, sections = [], pageTheme, pageSlug, pageFooterText, onSaved }: LinkDialogProps) {
  const t = useTranslations("linksPage");
  const tCommon = useTranslations("common");
  const [pending, startTransition] = React.useTransition();
  const [type, setType] = React.useState(editing?.type ?? "url");
  const [highlighted, setHighlighted] = React.useState(editing?.isHighlighted ?? false);
  const [active, setActive] = React.useState(editing?.isActive ?? true);
  const [scheduled, setScheduled] = React.useState(!!editing?.scheduleStart || !!editing?.scheduleEnd);
  // Icon mode (#91): auto favicon / lucide pick / uploaded image.
  const [iconMode, setIconMode] = React.useState<IconMode>(initialIconMode(editing));
  // autoIcon is no longer a separate toggle (#91 redesign): the Icon section's
  // Auto segment IS the toggle. autoIcon derives from the mode — only "auto"
  // fetches favicons — while `editing.autoIcon === false` (explicitly
  // switched off before this redesign) still round-trips: the stored value
  // seeds the mode for old rows and is preserved on save.
  const [autoIconPrefOff] = React.useState(editing?.autoIcon === false);
  const autoIcon = iconMode === "auto" && !autoIconPrefOff;
  const [lucidePick, setLucidePick] = React.useState(editing?.iconMode === "lucide" ? editing.icon ?? "" : "");
  const [customIconUrl, setCustomIconUrl] = React.useState(editing?.iconMode === "custom" ? editing.customIconUrl ?? "" : "");
  const [iconFileName, setIconFileName] = React.useState("");
  const iconFileRef = React.useRef<HTMLInputElement>(null);
  // Thumbnail upload (paste a URL OR upload a file — #10 generalized).
  const [uploadingImage, setUploadingImage] = React.useState(false);
  const imageFileRef = React.useRef<HTMLInputElement>(null);
  // File links: inline PDF preview toggle + upload state.
  const [filePreview, setFilePreview] = React.useState(
    !!editing?.filePreview,
  );
  const [uploadingPdf, setUploadingPdf] = React.useState(false);
  const pdfFileRef = React.useRef<HTMLInputElement>(null);
  // True once a NEW file is chosen in this session (drives preview swap).
  const [hasNewIconFile, setHasNewIconFile] = React.useState(false);
  const [cardStyle, setCardStyle] = React.useState<"compact" | "rich">(
    editing?.cardStyle === "rich" ? "rich" : "compact",
  );
  // Live card preview pane (expandable sheet): open when editing, where the
  // styling usually matters; collapsed for a quick add.
  const [previewOpen, setPreviewOpen] = React.useState(!!editing);
  // Controlled inputs — every keystroke updates these mirrors, which feed
  // the live preview AND the debounced sessionStorage draft (link-drafts.ts).
  const [titleValue, setTitleValue] = React.useState(editing?.title ?? "");
  // Starts at the DISPLAY url (UTM stripped for edited url links) — the same
  // value the old defaultValue showed; UTM params re-append on submit.
  const [urlValue, setUrlValue] = React.useState(() =>
    editing?.type === "url" && hasUTM(editing?.url ?? "")
      ? stripUTM(editing.url)
      : editing?.url ?? "",
  );
  const [descValue, setDescValue] = React.useState(editing?.description ?? "");
  const [imageValue, setImageValue] = React.useState(editing?.imageUrl ?? "");
  // Advanced disclosure (slug, icon, UTM, A/B, schedule): collapsed for a
  // fresh link — title + URL + Save is the whole job — open when editing.
  const [advancedOpen, setAdvancedOpen] = React.useState(!!editing);

  // UTM state — only relevant for type === "url"
  const isUrlType = type === "url";
  // #93 popup types share the popup fields (body, CTA).
  const isPopupType = type === "text" || type === "location";
  const isTextPopup = type === "text";
  // #87 dividers: decorative separator — no URL, description, thumbnail,
  // or icon. Style lives in the theme customizer, not per-link.
  const isDivider = type === "divider";
  // Native vCard: no URL field — the card always points at the page's own
  // /api/vcard/<slug> route and inherits the Contact card settings.
  const isVcard = type === "vcard";
  // Container: the card opens a dialog listing its own buttons — no URL
  // field of its own (the items carry the targets).
  const isContainer = type === "container";
  // FAQ: the card opens a dialog listing its Q&A items — no URL field of
  // its own (same model as container, minus per-item windows/slugs).
  const isFaq = type === "faq";
  const storedUrl = editing?.url ?? "";
  const hadUTM = isUrlType && hasUTM(storedUrl);
  const [showUTM, setShowUTM] = React.useState(hadUTM);

  const router = useRouter();
  const savedAction = useSavedAction();
  // Action error surfaced inline (upload too large, bad SVG, unknown icon…).
  const [actionError, setActionError] = React.useState<string | null>(null);
  // Live-preview source for text popup bodies (mirror of the textarea).
  const [popupText, setPopupText] = React.useState(editing?.popupText ?? "");
  // Draft-persistence state: CTA label (lifted from an uncontrolled input),
  // section choice (lifted from SectionSelect) and the slug mirror — all
  // included in the sessionStorage draft (see link-drafts.ts).
  const [ctaLabelValue, setCtaLabelValue] = React.useState(editing?.ctaLabel ?? "");
  // CTA time window (popup cards): the button hides outside it, while the
  // card and the popup text stay visible. Off by default (inputs only render
  // when on), independent of the link's own schedule in Advanced.
  const [ctaScheduled, setCtaScheduled] = React.useState(
    !!editing?.ctaScheduleStart || !!editing?.ctaScheduleEnd,
  );
  // Link-Lock gate: mode select + plain secret + optional prompt. The secret
  // is write-only (never prefilled, never drafted) — leaving it empty while
  // editing keeps the stored hash.
  const [lockMode, setLockMode] = React.useState(editing?.lockMode ?? "");
  const [lockSecret, setLockSecret] = React.useState("");
  const [lockPrompt, setLockPrompt] = React.useState(editing?.lockPrompt ?? "");
  const [lockMinAge, setLockMinAge] = React.useState(
    editing?.lockMinAge ? String(editing.lockMinAge) : "",
  );
  // Admin-controlled unlock persistence (minutes; '' = default 30 min, '0' = not stored)
  const [lockTtlMin, setLockTtlMin] = React.useState(
    editing?.lockTtlMin === null || editing?.lockTtlMin === undefined
      ? ""
      : String(editing.lockTtlMin),
  );
  const TTL_PRESETS = ["", "0", "5256000", "5", "30", "60", "360", "1440", "10080", "43200"];
  const TTL_UNITS = [
    { id: "min", factor: 1 },
    { id: "h", factor: 60 },
    { id: "d", factor: 1440 },
    { id: "mo", factor: 43200 },
    { id: "y", factor: 525600 },
  ] as const;
  // The select's choice is tracked SEPARATELY from the minutes value:
  // picking "custom" must not be overwritten by the (empty) minutes field,
  // otherwise the option snaps back before the input ever appears.
  const [lockTtlPick, setLockTtlPick] = React.useState<"presets" | "custom" | null>(null);
  const lockTtlIsCustom = lockTtlPick === "custom" || (lockMode !== "" && !TTL_PRESETS.includes(lockTtlMin) && lockTtlMin !== "");
  const lockTtlSelectValue = lockTtlIsCustom ? "custom" : lockTtlMin;
  const [lockTtlUnit, setLockTtlUnit] = React.useState<(typeof TTL_UNITS)[number]["id"]>("min");
  // Display value in the chosen unit; switching the unit converts the
  // stored minutes in place (no effect, no derived-state loop).
  const ttlUnit = TTL_UNITS.find((u) => u.id === lockTtlUnit)!;
  const ttlMinutes = Number(lockTtlMin);
  const ttlDisplay =
    lockTtlMin !== "" && Number.isFinite(ttlMinutes) && lockTtlUnit !== "min"
      ? String(Math.round((ttlMinutes / ttlUnit.factor) * 100) / 100)
      : lockTtlMin;
  const setTtlFromUnit = (display: string) => {
    const n = Number(display);
    setLockTtlMin(display === "" || !Number.isFinite(n) ? "" : String(Math.round(n * ttlUnit.factor)));
  };
  // Eye toggle: the field ALWAYS carries the stored secret (prefilled,
  // masked as stars); the eye merely switches visibility.
  const [lockShown, setLockShown] = React.useState(false);
  // Which link's secret was already prefilled (null = none) — keyed by id so
  // switching links refetches without touching refs during render.
  const lockSecretLoadedRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    // Prefill the stored secret once per dialog session (when a gate with a
    // secret exists). The field stays masked — the eye only switches type.
    if (
      advancedOpen &&
      editing?.lockSecretEnc &&
      lockSecretLoadedRef.current !== editing.id
    ) {
      lockSecretLoadedRef.current = editing.id;
      revealLockSecret(editing.id).then((res) => {
        if (res.success && res.secret) setLockSecret(res.secret);
      });
    }
  }, [advancedOpen, editing]);
  // Multi-CTA: index 0 is the block above; these are the extra buttons plus
  // the row each button lives in. Default = no extras (one button, unchanged).
  const storedCtas = React.useMemo(
    () => parseCtaConfig(editing?.ctaConfig ?? null),
    [editing],
  );
  const [firstCtaRow, setFirstCtaRow] = React.useState(storedCtas[0]?.row ?? 0);
  const [firstCtaSlug, setFirstCtaSlug] = React.useState(storedCtas[0]?.slug ?? "");
  const [extraCtas, setExtraCtas] = React.useState<CtaExtraDraft[]>(() =>
    storedCtas.slice(1).map(toCtaDraft),
  );
  // Container items: the buttons that live inside a type="container" card.
  // Same draft shape as extra CTAs minus the row grouping (v1 renders one
  // full-width button per item) — the array order IS the position.
  const storedContainerItems = React.useMemo(
    () => parseContainerConfig(editing?.containerConfig ?? null),
    [editing],
  );
  const [containerItems, setContainerItems] = React.useState<
    ContainerItemDraft[]
  >(() => storedContainerItems.map(toContainerDraft));
  // FAQ items: the questions/answers that live inside a type="faq" card.
  const storedFaqItems = React.useMemo(
    () => parseFaqConfig(editing?.faqConfig ?? null),
    [editing],
  );
  const [faqItems, setFaqItems] = React.useState<FaqItemDraft[]>(() =>
    storedFaqItems.map(toFaqDraft),
  );
  const ctaSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  // The CTA menus are native <details>: they stay open until toggled. Close
  // any open one on an outside pointerdown or Escape, like a real popover.
  React.useEffect(() => {
    const closeMenus = (event: Event) => {
      if (event.type === "keydown" && (event as KeyboardEvent).key !== "Escape") return;
      const target = event.target instanceof Node ? event.target : null;
      document
        .querySelectorAll<HTMLDetailsElement>("details[data-cta-menu][open]")
        .forEach((menu) => {
          // Escape always closes (even with focus inside); outside clicks close.
          if (event.type === "keydown" || !target || !menu.contains(target)) menu.open = false;
        });
    };
    document.addEventListener("pointerdown", closeMenus);
    document.addEventListener("keydown", closeMenus);
    return () => {
      document.removeEventListener("pointerdown", closeMenus);
      document.removeEventListener("keydown", closeMenus);
    };
  }, []);

  // Drag reorder (like the vCard editor). The dropped button inherits the row
  // of its new neighbour, so dragging across a row boundary moves it there.
  const onCtaDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = Number(String(active.id).replace("cta-", ""));
    const newIndex = Number(String(over.id).replace("cta-", ""));
    if (!Number.isInteger(oldIndex) || !Number.isInteger(newIndex)) return;
    setExtraCtas((prev) => {
      const next = arrayMove(prev, oldIndex, newIndex);
      const moved = next[newIndex];
      const neighbour = next[newIndex - 1] ?? next[newIndex + 1];
      if (neighbour && neighbour.row !== moved.row) {
        next[newIndex] = { ...moved, row: neighbour.row };
      }
      return next;
    });
  };
  // Protected popup footer: off by default; 'page' reuses the page's
  // footerText, 'custom' carries a per-link string (kept OUT of popupText so
  // it can't be deleted by editing the body).
  const [popupFooterEnabled, setPopupFooterEnabled] = React.useState(
    !!editing?.popupFooterSource,
  );
  const [popupFooterSource, setPopupFooterSource] = React.useState<"page" | "custom">(
    editing?.popupFooterSource === "page" ? "page" : "custom",
  );
  const [popupFooterText, setPopupFooterText] = React.useState(editing?.popupFooterText ?? "");
  const [sectionValue, setSectionValue] = React.useState(
    editing?.sectionId ? String(editing.sectionId) : "none",
  );
  const [slugValue, setSlugValue] = React.useState("");
  // Custom vCard: mode + per-link contact fields. Custom cards are FULL
  // REPLACE — blank fields stay blank on the downloaded card (avatar and
  // social links still come from the page). Editing pre-fills from the
  // stored config; a fresh link starts on the page's default card.
  const storedVCard = parseVCardLinkConfig(editing?.vcardConfig ?? null);
  const [vcardMode, setVcardMode] = React.useState<"page" | "custom">(
    storedVCard ? "custom" : "page",
  );
  const [vcardOrg, setVcardOrg] = React.useState(storedVCard?.organization ?? "");
  const [vcardJob, setVcardJob] = React.useState(storedVCard?.jobTitle ?? "");
  const [vcardLayout, setVcardLayout] = React.useState<VcNode[]>(() =>
    withUids((storedVCard?.layout ?? []) as Array<Record<string, unknown>>),
  );
  const [vcardPhoto, setVcardPhoto] = React.useState(storedVCard?.photoUrl ?? "");
  // True when this dialog session restored a saved draft (drives the chip).
  const [draftRestored, setDraftRestored] = React.useState(false);

  // Reset local form state whenever the dialog opens (or switches target).
  // After the defaults, a persisted draft (link-drafts.ts) wins: the
  // operator's half-typed entries survive closing and reopening the sheet,
  // until a successful save, logout, or tab close clears them.
  const sessionKey = open ? `open:${editing?.id ?? "new"}` : "closed";
  const [lastSession, setLastSession] = React.useState(sessionKey);
  const resetToDefaults = () => {
    setType(editing?.type ?? "url");
    setHighlighted(editing?.isHighlighted ?? false);
    setActive(editing?.isActive ?? true);
    setScheduled(!!editing?.scheduleStart || !!editing?.scheduleEnd);
    setIconMode(initialIconMode(editing));
    setLucidePick(editing?.iconMode === "lucide" ? editing.icon ?? "" : "");
    setCustomIconUrl(editing?.iconMode === "custom" ? editing.customIconUrl ?? "" : "");
    setIconFileName("");
    setHasNewIconFile(false);
    setActionError(null);
    setPopupText(editing?.popupText ?? "");
    setCardStyle(editing?.cardStyle === "rich" ? "rich" : "compact");
    setPreviewOpen(!!editing);
    setAdvancedOpen(!!editing);
    setTitleValue(editing?.title ?? "");
    setUrlValue(
      editing?.type === "url" && hasUTM(editing?.url ?? "")
        ? stripUTM(editing.url)
        : editing?.url ?? "",
    );
    setDescValue(editing?.description ?? "");
    setImageValue(editing?.imageUrl ?? "");
    const ctas = parseCtaConfig(editing?.ctaConfig ?? null);
    setCtaLabelValue(ctas[0]?.label ?? editing?.ctaLabel ?? "");
    setCtaScheduled(
      !!(ctas[0]?.scheduleStart || ctas[0]?.scheduleEnd) ||
        !!editing?.ctaScheduleStart ||
        !!editing?.ctaScheduleEnd,
    );
    setFirstCtaRow(ctas[0]?.row ?? 0);
    setFirstCtaSlug(ctas[0]?.slug ?? "");
    setExtraCtas(ctas.slice(1).map(toCtaDraft));
    setContainerItems(storedContainerItems.map(toContainerDraft));
    setFaqItems(storedFaqItems.map(toFaqDraft));
    setFilePreview(!!editing?.filePreview);
    setLockMode(editing?.lockMode ?? "");
    setLockSecret("");
    setLockPrompt(editing?.lockPrompt ?? "");
    setLockMinAge(editing?.lockMinAge ? String(editing.lockMinAge) : "");
    setLockTtlMin(
      editing?.lockTtlMin === null || editing?.lockTtlMin === undefined
        ? ""
        : String(editing.lockTtlMin),
    );
    setLockTtlPick(null);
    setLockShown(false);
    setPopupFooterEnabled(!!editing?.popupFooterSource);
    setPopupFooterSource(editing?.popupFooterSource === "page" ? "page" : "custom");
    setPopupFooterText(editing?.popupFooterText ?? "");
    setSectionValue(editing?.sectionId ? String(editing.sectionId) : "none");
    setSlugValue("");
    setVcardMode(storedVCard ? "custom" : "page");
    setVcardOrg(storedVCard?.organization ?? "");
    setVcardJob(storedVCard?.jobTitle ?? "");
    setVcardLayout(withUids((storedVCard?.layout ?? []) as Array<Record<string, unknown>>));
    setVcardPhoto(storedVCard?.photoUrl ?? "");
    setDraftRestored(false);

    const had = editing?.type === "url" && hasUTM(editing?.url ?? "");
    setShowUTM(had);
  };
  if (sessionKey !== lastSession) {
    setLastSession(sessionKey);
    if (open) {
      resetToDefaults();
      const draft = loadLinkDraft(pageId, editing?.id);
      if (draft) {
        if (draft.type) setType(draft.type as LinkRow["type"]);
        if (typeof draft.highlighted === "boolean") setHighlighted(draft.highlighted);
        if (typeof draft.active === "boolean") setActive(draft.active);
        if (typeof draft.scheduled === "boolean") setScheduled(draft.scheduled);
        if (draft.iconMode) setIconMode(draft.iconMode as IconMode);
        if (typeof draft.lucidePick === "string") setLucidePick(draft.lucidePick);
        if (typeof draft.customIconUrl === "string") setCustomIconUrl(draft.customIconUrl);
        if (draft.cardStyle === "compact" || draft.cardStyle === "rich") setCardStyle(draft.cardStyle);
        if (draft.vcardMode === "custom" || draft.vcardMode === "page") setVcardMode(draft.vcardMode);
        if (typeof draft.vcardOrg === "string") setVcardOrg(draft.vcardOrg);
        if (typeof draft.vcardJob === "string") setVcardJob(draft.vcardJob);
        if (Array.isArray(draft.vcardLayout)) setVcardLayout(withUids(draft.vcardLayout as Array<Record<string, unknown>>));
        if (typeof draft.vcardPhoto === "string") setVcardPhoto(draft.vcardPhoto);
        if (typeof draft.advancedOpen === "boolean") setAdvancedOpen(draft.advancedOpen);
        if (typeof draft.titleValue === "string") setTitleValue(draft.titleValue);
        if (typeof draft.urlValue === "string") setUrlValue(draft.urlValue);
        if (typeof draft.descValue === "string") setDescValue(draft.descValue);
        if (typeof draft.imageValue === "string") setImageValue(draft.imageValue);
        if (typeof draft.showUTM === "boolean") setShowUTM(draft.showUTM);
        if (typeof draft.popupText === "string") setPopupText(draft.popupText);
        if (typeof draft.ctaLabel === "string") setCtaLabelValue(draft.ctaLabel);
        if (Array.isArray(draft.ctaExtra)) setExtraCtas(draft.ctaExtra as CtaExtraDraft[]);
        if (Array.isArray(draft.containerItems))
          setContainerItems(draft.containerItems as ContainerItemDraft[]);
        if (Array.isArray(draft.faqItems))
          setFaqItems(draft.faqItems as FaqItemDraft[]);
        if (typeof draft.filePreview === "boolean") setFilePreview(draft.filePreview);
        if (typeof draft.ctaFirstRow === "number") setFirstCtaRow(draft.ctaFirstRow);
        if (typeof draft.ctaFirstSlug === "string") setFirstCtaSlug(draft.ctaFirstSlug);
        if (typeof draft.popupFooterEnabled === "boolean") setPopupFooterEnabled(draft.popupFooterEnabled);
        if (draft.popupFooterSource === "page" || draft.popupFooterSource === "custom") setPopupFooterSource(draft.popupFooterSource);
        if (typeof draft.popupFooterText === "string") setPopupFooterText(draft.popupFooterText);
        if (typeof draft.lockMode === "string") setLockMode(draft.lockMode);
        if (typeof draft.lockPrompt === "string") setLockPrompt(draft.lockPrompt);
        if (typeof draft.lockMinAge === "string") setLockMinAge(draft.lockMinAge);
        if (typeof draft.lockTtlMin === "string") setLockTtlMin(draft.lockTtlMin);
        if (draft.sectionValue) setSectionValue(draft.sectionValue);
        if (typeof draft.slug === "string") setSlugValue(draft.slug);
        setDraftRestored(true);
      }
    }
  }

  // Discard the restored draft: drop storage AND fall back to the defaults.
  const discardDraft = () => {
    clearLinkDraft(pageId, editing?.id);
    resetToDefaults();
  };

  // Debounced draft write (sessionStorage, see link-drafts.ts): fires while
  // the sheet is open and any field changes; when nothing is typed it drops
  // any stale draft instead, so an empty dialog never claims a restore.
  React.useEffect(() => {
    if (!open) return;
    const snapshot: LinkDraft = {
      v: 1,
      type,
      highlighted,
      active,
      scheduled,
      iconMode,
      lucidePick,
      customIconUrl,
      cardStyle,
      advancedOpen,
      titleValue,
      urlValue,
      descValue,
      imageValue,
      showUTM,
      popupText,
      ctaLabel: ctaLabelValue,
      ctaExtra: extraCtas,
      containerItems,
      faqItems,
      filePreview,
      ctaFirstRow: firstCtaRow,
      ctaFirstSlug: firstCtaSlug,
      popupFooterEnabled,
      popupFooterSource,
      popupFooterText,
      lockMode,
      lockPrompt,
      lockMinAge,
      lockTtlMin,
      sectionValue,
      slug: slugValue,
      vcardMode,
      vcardOrg,
      vcardJob,
      vcardLayout,
      vcardPhoto,
    };
    const timer = setTimeout(() => {
      if (linkDraftHasContent(snapshot)) {
        saveLinkDraft(pageId, editing?.id, snapshot);
      } else {
        clearLinkDraft(pageId, editing?.id);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [open, pageId, editing, type, highlighted, active, scheduled, iconMode,
      lucidePick, customIconUrl, cardStyle, advancedOpen, titleValue, urlValue,
      descValue, imageValue, showUTM, popupText, ctaLabelValue, extraCtas, containerItems, faqItems, filePreview, firstCtaRow, firstCtaSlug,
      popupFooterEnabled, popupFooterSource, popupFooterText, sectionValue,
      slugValue, vcardMode, vcardOrg, vcardJob, vcardLayout, vcardPhoto, lockMode, lockPrompt, lockMinAge, lockTtlMin]);

  // If user switches away from "url" type, collapse UTM (values preserved).
  const utmVisible = isUrlType && showUTM;

  const urlLabel = isPopupType
    ? isTextPopup
      ? t("ctaUrlLabel")
      : t("ltLocationLabel")
    : t(getUrlLabel(type));
  const urlPlaceholder = isPopupType
    ? isTextPopup
      ? t("phCtaUrl")
      : t("phLocation")
    : t(getUrlPlaceholder(type));

  // Pre-compute default values for the UTM fields when editing.
  const utmDefaults: UTMParams = hadUTM ? parseUTM(storedUrl) : emptyUTM();

  // Form action (React 19): the browser runs native validation (required,
  // maxLength…) before invoking this, so Enter and the Save button both
  // submit — no JavaScript-only interception.
  const handleSubmit = (formData: FormData) => {
    // Prepend the correct prefix for non-URL types
    const rawUrl = (formData.get("url") as string) || "";
    let finalUrl = prefixLinkUrl(type, rawUrl);
    formData.set("type", type);

    // Custom vCard: the mode flag drives the server's tri-state (present =
    // write; absent for non-vcard types = untouched). The per-field inputs
    // are unmounted when the type is not vcard, so they never ride along.
    if (isVcard) {
      formData.set("vcardMode", vcardMode);
    } else {
      formData.delete("vcardMode");
    }

    // Append UTM params for URL-type links when the builder is open.
    // Read from form fields (uncontrolled inputs) — no React state needed.
    if (utmVisible) {
      const utm: Partial<UTMParams> = {
        source: (formData.get("utm_source") as string) || "",
        medium: (formData.get("utm_medium") as string) || "",
        campaign: (formData.get("utm_campaign") as string) || "",
        term: (formData.get("utm_term") as string) || "",
        content: (formData.get("utm_content") as string) || "",
      };
      // Remove the raw utm_* fields from formData — they go into the URL.
      formData.delete("utm_source");
      formData.delete("utm_medium");
      formData.delete("utm_campaign");
      formData.delete("utm_term");
      formData.delete("utm_content");
      finalUrl = appendUTM(finalUrl, utm);
    }
    formData.set("url", finalUrl);

    formData.set("isHighlighted", highlighted ? "on" : "off");
    formData.set("isActive", active ? "on" : "off");
    // Protected popup footer: the dialog always submits the trio on popup
    // saves (unchecking persists the OFF pair server-side); non-popup types
    // drop the fields entirely (the action nulls them anyway).
    if (isPopupType) {
      formData.set("popupFooterEnabled", popupFooterEnabled ? "on" : "off");
      formData.set("popupFooterSource", popupFooterSource);
      if (popupFooterEnabled && popupFooterSource === "custom") {
        formData.set("popupFooterText", popupFooterText);
      } else {
        formData.delete("popupFooterText");
      }
    } else {
      formData.delete("popupFooterEnabled");
      formData.delete("popupFooterSource");
      formData.delete("popupFooterText");
    }
    formData.set("autoIcon", autoIcon ? "on" : "off");
    formData.set("cardStyle", cardStyle);

    // Icon system (#91): send the mode + its payload. Uploads ride along
    // as a File in the same FormData — no separate upload endpoint.
    formData.set("iconMode", iconMode);
    if (iconMode === "lucide") {
      formData.set("icon", lucidePick);
    } else {
      formData.delete("icon");
    }
    if (iconMode === "custom" && !iconFileRef.current?.files?.length) {
      // Editing without re-uploading: keep the stored URL.
      formData.set("iconCustomUrl", customIconUrl);
    }

    // Link-Lock: mode is always submitted ('' = off → clears the gate).
    // The secret only rides along when typed; an absent field keeps the
    // stored hash on update (the plain secret is never prefilled).
    formData.set("lockMode", lockMode);
    if (lockSecret.trim()) {
      formData.set("lockSecret", lockSecret.trim());
    } else {
      formData.delete("lockSecret");
    }
    formData.set("lockPrompt", lockPrompt.trim());
    formData.set("lockMinAge", lockMode === "age" ? lockMinAge.trim() : "");
    formData.set("lockTtlMin", lockTtlMin.trim());
    // If scheduling is toggled off, clear any stale schedule values.
    if (!scheduled) {
      formData.delete("scheduleStart");
      formData.delete("scheduleEnd");
    }
    // Same for the CTA window: off = both fields cleared.
    if (!ctaScheduled) {
      formData.delete("ctaScheduleStart");
      formData.delete("ctaScheduleEnd");
    }
    // Multi-CTA: index 0's target is the link's own url (kept OUT of the
    // JSON), so one button stays on the legacy columns. The list is ALWAYS
    // submitted: the action collapses a single button (or none) back to
    // cta_config = NULL, so shrinking 3 -> 1 actually clears the stored list
    // instead of leaving it stale, and classic types always clear it.
    const ctaEntries = isPopupType
      ? [
          {
            id: storedCtas[0]?.id ?? null,
            label: ctaLabelValue.trim(),
            url: null,
            row: firstCtaRow,
            scheduleStart: ctaScheduled ? (String(formData.get("ctaScheduleStart") ?? "") || null) : null,
            scheduleEnd: ctaScheduled ? (String(formData.get("ctaScheduleEnd") ?? "") || null) : null,
            slug: firstCtaSlug.trim() || null,
          },
          ...extraCtas.map((btn) => ({
            id: btn.id,
            label: btn.label.trim(),
            url: btn.url.trim() || null,
            row: btn.row,
            scheduleStart: btn.scheduled ? btn.scheduleStart || null : null,
            scheduleEnd: btn.scheduled ? btn.scheduleEnd || null : null,
            slug: btn.slug.trim() || null,
          })),
        ].filter((entry) => entry.label)
      : [];
    formData.set("ctaConfig", JSON.stringify(ctaEntries));
    // Container: the list is ALWAYS submitted (empty for other types), so
    // the action collapses a converted link's stale items to NULL.
    const containerEntries = isContainer
      ? containerItems
          .map((item) => ({
            id: item.id,
            label: item.label.trim(),
            url: item.url.trim() || null,
            scheduleStart: item.scheduled ? item.scheduleStart || null : null,
            scheduleEnd: item.scheduled ? item.scheduleEnd || null : null,
            slug: item.slug.trim() || null,
          }))
          .filter((entry) => entry.label)
      : [];
    formData.set("containerConfig", JSON.stringify(containerEntries));
    // FAQ: the list is ALWAYS submitted (empty for other types), so the
    // action collapses a converted link's stale items to NULL.
    const faqEntries = isFaq
      ? faqItems
          .map((item) => ({ q: item.q.trim(), a: item.a.trim() }))
          .filter((entry) => entry.q)
      : [];
    formData.set("faqConfig", JSON.stringify(faqEntries));
    // File preview toggle: ALWAYS submitted so unchecking persists false.
    formData.set("filePreview", filePreview ? "true" : "false");

    startTransition(async () => {
      const result = editing
        ? await savedAction.run(updateLink, formData)
        : await savedAction.run(createLink, formData);
      if (!result.success) {
        setActionError(result.error ?? null);
        return;
      }
      // #81 A/B test: chain after the link save so a brand-new row exists
      // before setAbTest reads it. Toggle OFF at save = leave any existing
      // test untouched (removal is explicit via the detail page's Remove).
      // Reads the UNCONTROLLED inputs directly — the editor's hidden
      // ab_enabled flag gates whether the fields are even present.
      if (editing && formData.get("ab_enabled") === "on") {
        const abData = new FormData();
        abData.set("id", String(editing.id));
        abData.set("urlB", String(formData.get("ab_urlB") ?? ""));
        abData.set("labelA", String(formData.get("ab_labelA") ?? ""));
        abData.set("labelB", String(formData.get("ab_labelB") ?? ""));
        abData.set("weightA", String(formData.get("ab_weightA") ?? "50"));
        // E.2 time box: empty string = unbounded side (server stores null).
        abData.set("startsAt", String(formData.get("ab_startsAt") ?? ""));
        abData.set("endsAt", String(formData.get("ab_endsAt") ?? ""));
        const abResult = await savedAction.run(setAbTest, abData);
        if (!abResult.success) {
          // The link itself saved; surface the A/B error without closing.
          setActionError(abResult.error ?? null);
          return;
        }
      }
      setActionError(null);
      // Saved — the draft has served its purpose.
      clearLinkDraft(pageId, editing?.id);
      onSaved?.({ created: !editing });
      router.refresh();
      onOpenChange(false);
    });
  };


  // Live favicon for auto mode: the cached copy exists only after save, so
  // for the preview we resolve the same upstream the server's favicon chain
  // falls back to (DuckDuckGo icons) directly from the typed URL's domain.
  const autoIconUrl = React.useMemo(() => {
    if (iconMode !== "auto" || editing?.iconUrl) return null;
    try {
      const host = new URL(prefixLinkUrl(type, urlValue)).hostname;
      return host.includes(".") ? `https://icons.duckduckgo.com/ip3/${host}.ico` : null;
    } catch {
      return null;
    }
  }, [iconMode, editing?.iconUrl, type, urlValue]);

  // Rich-preview live OG resolution: once the card style is rich and a
  // url is typed, debounce a session-gated previewOgData round-trip and
  // feed the resolved image + description into the synthetic preview row —
  // the exact fields the save-time fetch will store (same og-fetcher, same
  // local cache), so the preview shows the rich layout BEFORE saving
  // instead of silently rendering the compact fallback. Failure degrades
  // to null fields = compact preview, same as the public page.
  //
  // Derived-state pattern: the fetch result is stored WITH the url that
  // produced it, and `ogPreview` only exposes it while the CURRENT form
  // state still derives that same url — so every disabled path (dialog
  // closed, compact style, non-url type, cleared/invalid/non-http url)
  // degrades to null WITHOUT any setState-in-effect (no cascading renders).
  const [ogPreviewState, setOgPreviewState] = React.useState<{
    url: string;
    imageUrl: string;
    description: string;
  } | null>(null);
  const ogPreviewSeq = React.useRef(0);
  const richPreviewUrl = React.useMemo(() => {
    if (!open || cardStyle !== "rich" || !isUrlType || !urlValue.trim()) return null;
    const fullUrl = prefixLinkUrl(type, urlValue);
    try {
      const protocol = new URL(fullUrl).protocol;
      if (protocol !== "http:" && protocol !== "https:") return null;
    } catch {
      return null;
    }
    return fullUrl;
  }, [open, cardStyle, isUrlType, type, urlValue]);
  const ogPreview =
    ogPreviewState && ogPreviewState.url === richPreviewUrl ? ogPreviewState : null;
  React.useEffect(() => {
    if (!richPreviewUrl) return;
    const url = richPreviewUrl;
    const seq = ++ogPreviewSeq.current;
    const timer = setTimeout(() => {
      previewOgData(url)
        .then((og) => {
          if (ogPreviewSeq.current !== seq) return; // a newer keystroke won
          if (og.imageUrl || og.description) {
            setOgPreviewState({
              url,
              imageUrl: og.imageUrl ?? "",
              description: og.description ?? "",
            });
          } else {
            setOgPreviewState(null);
          }
        })
        .catch(() => {
          // keep whatever an earlier url resolved — derivation handles staleness
        });
    }, 600);
    return () => clearTimeout(timer);
  }, [richPreviewUrl]);

  // Synthetic row for the live card preview: the exact buildLinkCardHtml input
  // the public page would receive for this form state. Kept in sync with every
  // keystroke via the mirrors above.
  const previewLink = React.useMemo<LinkRow>(
    () => ({
      id: editing?.id ?? -1,
      pageId: pageId ?? 0,
      sectionId: null,
      orderIndex: 0,
      type,
      title: type === "divider" ? "—" : titleValue,
      url: prefixLinkUrl(type, urlValue),
      description: descValue || ogPreview?.description || null,
      icon: iconMode === "lucide" && lucidePick ? lucidePick : null,
      // Preview autofetch: cached favicon when editing a saved row, otherwise
      // the DuckDuckGo upstream resolved live from the typed URL (same
      // fallback source the server's favicon chain uses).
      iconUrl: editing?.iconUrl ?? autoIconUrl,
      autoIcon: iconMode === "auto",
      imageUrl: imageValue || ogPreview?.imageUrl || null,
      // A freshly-picked file has no URL yet — the preview falls back to the
      // letter avatar until save (same as the public page pre-upload).
      customIconUrl:
        iconMode === "custom" && !hasNewIconFile ? customIconUrl || null : null,
      iconMode,
      isActive: active,
      scheduleStart: editing?.scheduleStart ?? null,
      scheduleEnd: editing?.scheduleEnd ?? null,
      ctaScheduleStart: editing?.ctaScheduleStart ?? null,
      ctaScheduleEnd: editing?.ctaScheduleEnd ?? null,
      lockMode: lockMode || null,
      lockSecretHash: editing?.lockSecretHash ?? null,
      lockSecretEnc: editing?.lockSecretEnc ?? null,
      lockMinAge: lockMode === "age" && lockMinAge ? Number(lockMinAge) : null,
      lockTtlMin: lockTtlMin ? Number(lockTtlMin) : null,
      lockPrompt: lockPrompt.trim() || null,
      clicksCount: editing?.clicksCount ?? 0,
      cardStyle,
      popupText: popupText || null,
      ctaLabel: ctaLabelValue || null,
      ctaConfig: editing?.ctaConfig ?? null,
      // Container preview: live from the editor list (same encoding the
      // submit path uses), so the card preview tracks added/removed items.
      containerConfig:
        isContainer && containerItems.some((i) => i.label.trim())
          ? encodeContainerConfig(
              JSON.stringify(
                containerItems.map((item) => ({
                  id: item.id,
                  label: item.label.trim(),
                  url: item.url.trim() || null,
                  scheduleStart: item.scheduled ? item.scheduleStart || null : null,
                  scheduleEnd: item.scheduled ? item.scheduleEnd || null : null,
                  slug: item.slug.trim() || null,
                })),
              ),
            )
          : null,
      // FAQ preview: live from the editor list (same encoding as submit).
      faqConfig:
        isFaq && faqItems.some((i) => i.q.trim())
          ? encodeFaqConfig(
              JSON.stringify(
                faqItems.map((item) => ({ q: item.q.trim(), a: item.a.trim() })),
              ),
            )
          : null,
      filePreview: type === "file" ? filePreview : false,
      popupFooterSource: isPopupType && popupFooterEnabled ? popupFooterSource : null,
      popupFooterText:
        isPopupType && popupFooterEnabled && popupFooterSource === "custom"
          ? popupFooterText || null
          : null,
      redirectSlug: editing?.redirectSlug ?? null,
      abConfig: editing?.abConfig ?? null,
      vcardConfig: editing?.vcardConfig ?? null,
      createdAt: editing?.createdAt ?? "2026-01-01 00:00:00",
      isHighlighted: highlighted,
    }),
    [editing, pageId, type, titleValue, urlValue, descValue, iconMode, lucidePick,
      customIconUrl, hasNewIconFile, imageValue, active, cardStyle, popupText, highlighted,
      autoIconUrl, ctaLabelValue, popupFooterEnabled, popupFooterSource, popupFooterText,
      isPopupType, ogPreview, isContainer, containerItems, isFaq, faqItems, filePreview, lockMode, lockPrompt, lockMinAge, lockTtlMin],
  );

  // Peer fields that share a two-column row on wide panels (stack on mobile).
  const sectionField =
    sections.length > 0 ? (
      <SectionSelect
        value={sectionValue}
        onValueChange={(v) => setSectionValue(v ?? "none")}
        sections={sections}
      />
    ) : null;
  const cardStyleField = isUrlType ? (
    <FormField label={t("cardStyle")} hint={cardStyle === "rich" ? t("richHint") : t("iconHint")}>
      {/* Slim segmented control: mini glyphs stand in for the card
          layouts so the choice reads at a glance without three rows
          of description text. */}
      <div
        role="radiogroup"
        aria-label={t("cardStyle")}
        className="grid grid-cols-2 gap-2"
      >
        <button
          type="button"
          role="radio"
          aria-checked={cardStyle === "compact"}
          onClick={() => setCardStyle("compact")}
          className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors ${
            cardStyle === "compact"
              ? "border-violet bg-violet/5 text-foreground"
              : "border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground"
          }`}
        >
          {/* compact glyph: icon + text lines */}
          <span aria-hidden className="flex size-7 items-center justify-center rounded-md border border-current/20 bg-background/60">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
              <rect x="0" y="4" width="4" height="4" rx="1" fill="currentColor" opacity="0.7" />
              <rect x="5.5" y="4.9" width="7" height="1.4" rx="0.7" fill="currentColor" opacity="0.45" />
              <rect x="5.5" y="7.7" width="5" height="1.4" rx="0.7" fill="currentColor" opacity="0.3" />
            </svg>
          </span>
          <span className="font-medium">{t("compact")}</span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={cardStyle === "rich"}
          onClick={() => setCardStyle("rich")}
          className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors ${
            cardStyle === "rich"
              ? "border-violet bg-violet/5 text-foreground"
              : "border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground"
          }`}
        >
          {/* rich glyph: image block + text lines */}
          <span aria-hidden className="flex size-7 items-center justify-center rounded-md border border-current/20 bg-background/60">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
              <rect x="0" y="2" width="12.5" height="6" rx="1" fill="currentColor" opacity="0.25" />
              <circle cx="3" cy="4" r="1" fill="currentColor" opacity="0.7" />
              <path d="M1 7.4 L4.5 5 L7 7 L9.5 4.6 L12.5 8" stroke="currentColor" strokeWidth="1" fill="none" opacity="0.6" strokeLinecap="round" strokeLinejoin="round" />
              <rect x="0" y="9.6" width="9" height="1.4" rx="0.7" fill="currentColor" opacity="0.45" />
            </svg>
          </span>
          <span className="font-medium">{t("richPreview")}</span>
        </button>
      </div>
    </FormField>
  ) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        side="left"
        className={previewOpen ? "w-full md:w-[980px]" : "w-full md:w-[640px]"}
      >
        {/* Sheet header: the aurora logo mark carries over from the sidebar
            rail so the panel reads as the sidebar expanding into the editor. */}
        <DialogHeader className="relative shrink-0 flex-row items-center gap-3 border-b border-border px-5 py-4 pr-24">
          <Image
            src="/logo-mark.svg"
            alt=""
            aria-hidden
            width={28}
            height={28}
            unoptimized
            className="size-7 shrink-0"
          />
          <div className="min-w-0">
            <DialogTitle>{editing ? t("editLink") : t("addLink")}</DialogTitle>
            <DialogDescription className="text-xs">
              {editing ? t("updateDescription") : t("createDescription")}
            </DialogDescription>
          </div>
          {/* Preview pane toggle — the sheet expands to the right border. */}
          <button
            type="button"
            onClick={() => setPreviewOpen((o) => !o)}
            aria-pressed={previewOpen}
            aria-label={t("preview")}
            title={t("preview")}
            className={`hidden min-[980px]:absolute min-[980px]:right-12 min-[980px]:top-1/2 min-[980px]:-translate-y-1/2 min-[980px]:flex size-8 items-center justify-center rounded-lg border transition-colors ${
              previewOpen
                ? "border-violet/40 bg-violet/15 text-foreground"
                : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
            }`}
          >
            <EyeIcon className="size-4" />
          </button>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            // React 19 auto-resets UNCONTROLLED inputs after a <form action>
            // resolves — a failed save (server validation error) would wipe
            // every field the operator typed (#Rene report: text popup with
            // CTA label but no URL → error → all entries gone). Manual
            // submit + preventDefault opts out of that reset; native
            // constraint validation still runs BEFORE the submit event, so
            // required/maxLength bubbles and Enter-key submit keep working.
            e.preventDefault();
            handleSubmit(new FormData(e.currentTarget));
          }}
          className="flex min-h-0 flex-1"
        >
          {/* Form pane: FIXED width, always — the same 600px whether the
              preview is open or not; expanding only ADDS the preview pane
              to the right of it. */}
          <div className="flex w-full min-w-0 flex-col md:w-[600px] md:shrink-0">
            {editing ? <input type="hidden" name="id" value={editing.id} /> : null}
            {pageId ? <input type="hidden" name="pageId" value={pageId} /> : null}

            <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              {/* Draft-restored chip: the sheet reopened with persisted
                  entries; one click discards them back to defaults. */}
              {draftRestored ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-violet/40 bg-violet/5 px-3 py-2 text-sm">
                  <span className="text-foreground">{t("draftRestored")}</span>
                  <button
                    type="button"
                    onClick={discardDraft}
                    className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    {t("draftDiscard")}
                  </button>
                </div>
              ) : null}
              {/* Type first — it is a mode that re-lays-out the fields below
                  (URL label, popup fields, thumbnail visibility), so it leads. */}
              <FormField label={t("typeLabel")}>
                <div
                  role="radiogroup"
                  aria-label={t("typeLabel")}
                  className="flex flex-wrap gap-1.5"
                >
                  {LINK_TYPES.map((lt) => (
                    <button
                      key={lt.value}
                      type="button"
                      role="radio"
                      aria-checked={type === lt.value}
                      onClick={() => setType(lt.value)}
                      className={`inline-flex items-center rounded-full border px-3 py-1 text-sm font-medium transition-colors ${
                        type === lt.value
                          ? "border-violet-bright/60 bg-violet/15 text-foreground"
                          : "border-border bg-accent/50 text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {t(lt.label)}
                    </button>
                  ))}
                </div>
              </FormField>

              <FormField label={t("title_field")} htmlFor="title" required>
                <Input
                  id="title"
                  name="title"
                  value={titleValue}
                  onChange={(e) => setTitleValue(e.target.value)}
                  required={!isDivider}
                  maxLength={120}
                  placeholder={t("titlePlaceholder")}
                />
              </FormField>

              {isDivider ? (
                <p className="rounded-lg border border-dashed border-border/70 px-3 py-2.5 text-xs text-muted-foreground">
                  {t("dividerHint")}
                </p>
              ) : isVcard ? (
                <>
                  {/* Custom vCard: page card vs per-link custom (full
                      replace — blank fields stay blank; the page's avatar
                      and social links still ride on the downloaded card). */}
                  <FormField label={t("ltVcard")}>
                    <div
                      role="radiogroup"
                      aria-label={t("ltVcard")}
                      className="grid grid-cols-2 gap-2"
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={vcardMode === "page"}
                        onClick={() => setVcardMode("page")}
                        className={`rounded-lg border px-3 py-2 text-sm transition-colors ${
                          vcardMode === "page"
                            ? "border-violet bg-violet/5 text-foreground"
                            : "border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground"
                        }`}
                      >
                        <span className="font-medium">{t("vcardPageCard")}</span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={vcardMode === "custom"}
                        onClick={() => setVcardMode("custom")}
                        className={`rounded-lg border px-3 py-2 text-sm transition-colors ${
                          vcardMode === "custom"
                            ? "border-violet bg-violet/5 text-foreground"
                            : "border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground"
                        }`}
                      >
                        <span className="font-medium">{t("vcardCustomCard")}</span>
                      </button>
                    </div>
                    <input type="hidden" name="vcardMode" value={vcardMode} />
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      {vcardMode === "page" ? t("vcardPageCardHint") : t("vcardCustomHint")}
                    </p>
                  </FormField>
                  {vcardMode === "custom" && (
                    <>
                      {/* Card avatar — the face of the contact. Deliberately
                          at the TOP of the custom section, not buried in
                          Advanced; per-card photo overrides the page avatar
                          and is embedded (base64) in the downloaded .vcf. */}
                      <div>
                        <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                          {t("vcardPhotoLabel")}
                        </p>
                        <div className="flex items-center gap-3">
                          {vcardPhoto ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={vcardPhoto}
                              alt={t("vcardPhotoLabel")}
                              className="size-16 shrink-0 rounded-full border border-border object-cover"
                            />
                          ) : (
                            <div className="flex size-16 shrink-0 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground">
                              <UserRound className="size-6" />
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm font-medium shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground">
                              <Upload className="size-3.5" />
                              {t("vcardPhotoUpload")}
                              <input
                                type="file"
                                accept="image/*"
                                className="sr-only"
                                onChange={async (e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = "";
                                  if (!file) return;
                                  const fd = new FormData();
                                  fd.set("file", file);
                                  const res = await uploadLinkImage(fd);
                                  if (res.success && res.url) setVcardPhoto(res.url);
                                }}
                              />
                            </label>
                            {vcardPhoto ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 text-muted-foreground hover:text-destructive"
                                onClick={() => setVcardPhoto("")}
                              >
                                <X className="size-3.5" />
                                {t("vcardPhotoRemove")}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {t("vcardPhotoHint")}
                        </p>
                      </div>
                      <FormField label={t("vcardFieldOrg")} htmlFor="vcardOrganization">
                        <Input
                          id="vcardOrganization"
                          name="vcardOrganization"
                          value={vcardOrg}
                          onChange={(e) => setVcardOrg(e.target.value)}
                          maxLength={120}
                          placeholder={t("vcardFieldBlank")}
                        />
                      </FormField>
                      <FormField label={t("vcardFieldJob")} htmlFor="vcardJobTitle">
                        <Input
                          id="vcardJobTitle"
                          name="vcardJobTitle"
                          value={vcardJob}
                          onChange={(e) => setVcardJob(e.target.value)}
                          maxLength={120}
                          placeholder={t("vcardFieldBlank")}
                        />
                      </FormField>
                      <input
                        type="hidden"
                        name="vcardData"
                        value={JSON.stringify({
                          v: 4,
                          organization: vcardOrg.trim() || null,
                          jobTitle: vcardJob.trim() || null,
                          photoUrl: vcardPhoto.trim() || null,
                          layout: stripUids(vcardLayout),
                        })}
                      />
                      <div>
                        <p className="mb-2 text-xs font-medium text-muted-foreground">
                          {t("vcardLayoutTitle")}
                        </p>
                        <VcardLayoutEditor layout={vcardLayout} onChange={setVcardLayout} />
                      </div>
                    </>
                  )}
                </>
              ) : isPopupType || isContainer || isFaq ? null : (
              <FormField
                label={urlLabel}
                htmlFor="url"
                required={!isTextPopup}
                hint={type === "custom" ? t("customHint") : undefined}
              >
                <Input
                  id="url"
                  name="url"
                  value={urlValue}
                  onChange={(e) => setUrlValue(e.target.value)}
                  required={!isTextPopup}
                  maxLength={2048}
                  placeholder={urlPlaceholder}
                />
              </FormField>
              )}

              {/* #93 popup cards: ONE merged block — the body (with the #145
                  formatting toolbar) and, attached below a hairline, the
                  protected footer. The footer renders SEPARATELY from the
                  editable body, so it survives body edits (consent notices,
                  small print); the merged layout mirrors the live preview
                  (body / hairline / muted footer). Off by default. */}
              {isPopupType ? (
                <FormField label={t("popupTextLabel")} htmlFor="popupText" required={isTextPopup}>
                  <div className="overflow-hidden rounded-lg border border-border bg-background transition-colors focus-within:border-violet">
                    <MarkdownEditor
                      id="popupText"
                      name="popupText"
                      value={isTextPopup ? popupText : undefined}
                      defaultValue={isTextPopup ? undefined : editing?.popupText ?? ""}
                      onChange={isTextPopup ? (e) => setPopupText(e.target.value) : undefined}
                      rows={isTextPopup ? 8 : 6}
                      maxLength={5000}
                      placeholder={t("phPopupText")}
                      footer={isTextPopup}
                      textareaClassName="flex min-h-[120px] w-full border-0 bg-background px-3 py-2 text-sm shadow-none outline-none placeholder:text-muted-foreground focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <div className="border-t border-border bg-muted/40 px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <label className="flex items-center gap-2 text-sm text-muted-foreground">
                          <Switch checked={popupFooterEnabled} onCheckedChange={setPopupFooterEnabled} />
                          {t("popupFooterLabel")}
                        </label>
                        {popupFooterEnabled ? (
                          <div role="radiogroup" aria-label={t("popupFooterSourceLabel")} className="ml-auto flex gap-1.5">
                            <button
                              type="button"
                              role="radio"
                              aria-checked={popupFooterSource === "page"}
                              onClick={() => setPopupFooterSource("page")}
                              className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                                popupFooterSource === "page"
                                  ? "border-violet bg-violet/5 text-foreground"
                                  : "border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground"
                              }`}
                            >
                              {t("popupFooterSourcePage")}
                            </button>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={popupFooterSource === "custom"}
                              onClick={() => setPopupFooterSource("custom")}
                              className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                                popupFooterSource === "custom"
                                  ? "border-violet bg-violet/5 text-foreground"
                                  : "border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground"
                              }`}
                            >
                              {t("popupFooterSourceCustom")}
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {popupFooterEnabled ? (
                        popupFooterSource === "page" ? (
                          <p className="mt-2 text-xs text-muted-foreground">
                            {pageFooterText?.trim()
                              ? t("popupFooterPageHint")
                              : t("popupFooterPageEmpty")}
                          </p>
                        ) : (
                          <div className="mt-2">
                            {/* Same shared editor as the body (#145): the
                                toolbar offers exactly what the footer renderer
                                supports (markdown-lite), so nothing silently
                                renders as literal text. footer={false}: the
                                protected footer is deliberately quiet. */}
                            <MarkdownEditor
                              id="popupFooterText"
                              name="popupFooterText"
                              value={popupFooterText}
                              onChange={(e) => setPopupFooterText(e.target.value)}
                              rows={3}
                              maxLength={POPUP_FOOTER_TEXT_MAX}
                              placeholder={t("phPopupFooter")}
                              footer={false}
                              ariaLabel={t("popupFooterTextLabel")}
                              textareaClassName="flex min-h-[64px] w-full border-0 bg-transparent px-0 py-1 text-sm text-muted-foreground shadow-none outline-none placeholder:text-muted-foreground/70 focus-visible:ring-0"
                            />
                          </div>
                        )
                      ) : null}
                    </div>
                  </div>
                </FormField>
              ) : null}

              {/* CTA: target URL + button label as ONE unit — the button is
                  the only thing that uses the URL, so they live together. */}
              {isPopupType ? (
                <div className="flex flex-col gap-3 rounded-lg border border-border/60 p-3">
                  <FormField label={urlLabel} htmlFor="url" required={!isTextPopup}>
                    <Input
                      id="url"
                      name="url"
                      value={urlValue}
                      onChange={(e) => setUrlValue(e.target.value)}
                      required={!isTextPopup}
                      maxLength={2048}
                      placeholder={urlPlaceholder}
                    />
                  </FormField>
                  <FormField label={t("ctaLabel")} htmlFor="ctaLabel">
                    <Input
                      id="ctaLabel"
                      name="ctaLabel"
                      value={ctaLabelValue}
                      onChange={(e) => setCtaLabelValue(e.target.value)}
                      maxLength={80}
                      placeholder={isTextPopup ? t("phCtaLabel") : t("phCtaLabelLocation")}
                    />
                  </FormField>
                  {/* CTA time window: optional, nested inside the link's own
                      schedule. Only the button hides; text and card stay. */}
                  <div className="border-t border-border/60 pt-3">
                    <label className="flex items-center gap-2 text-sm">
                      <Switch checked={ctaScheduled} onCheckedChange={setCtaScheduled} />
                      {t("ctaSchedule")}
                    </label>
                    {ctaScheduled ? (
                      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="flex flex-col gap-1">
                          <span className="text-xs text-muted-foreground">{t("showFrom")}</span>
                          <Input
                            type="datetime-local"
                            name="ctaScheduleStart"
                            defaultValue={toDatetimeInput(
                              storedCtas[0]?.scheduleStart ?? editing?.ctaScheduleStart,
                            )}
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <span className="text-xs text-muted-foreground">{t("hideAfter")}</span>
                          <Input
                            type="datetime-local"
                            name="ctaScheduleEnd"
                            defaultValue={toDatetimeInput(
                              storedCtas[0]?.scheduleEnd ?? editing?.ctaScheduleEnd,
                            )}
                          />
                        </div>
                      </div>
                    ) : null}
                    <div className="mt-2 flex flex-col gap-1">
                      <span className="text-xs text-muted-foreground">{t("ctaSlug")}</span>
                      <Input
                        value={firstCtaSlug}
                        onChange={(e) => setFirstCtaSlug(e.target.value)}
                        maxLength={200}
                        placeholder="/go/my-button"
                      />
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">{t("ctaScheduleHint")}</p>
                  </div>
                  {/* Multi-CTA: extra buttons + row layout. Index 0 stays the
                      block above; everything here appears only after "+". */}
                  <div className="border-t border-border/60 pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">{t("ctaButtons")}</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={1 + extraCtas.length >= CTA_MAX_BUTTONS}
                        onClick={() =>
                          setExtraCtas((prev) => [
                            ...prev,
                            {
                              id: null,
                              label: "",
                              url: "",
                              row: prev.length ? Math.max(...prev.map((b) => b.row)) : firstCtaRow,
                              scheduled: false,
                              scheduleStart: "",
                              scheduleEnd: "",
                              slug: "",
                            },
                          ])
                        }
                      >
                        + {t("ctaAdd")}
                      </Button>
                    </div>
                    {extraCtas.length ? (
                      <>
                        <div className="mt-2 rounded-md border border-border/60 p-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-muted-foreground">
                              {t("ctaRow")} {firstCtaRow + 1} · {t("ctaPosition")} 1 · {ctaLabelValue || "1"}
                            </span>
                            <details className="relative" data-cta-menu>
                              <summary className="cursor-pointer list-none rounded px-1.5 py-0.5 text-base leading-none hover:bg-muted">
                                &#8942;
                              </summary>
                              <div className="absolute right-0 z-20 mt-1 flex w-44 flex-col rounded-md border bg-background p-1 text-sm shadow-md">
                                <button
                                  type="button"
                                  className="rounded px-2 py-1 text-left hover:bg-muted"
                                  onClick={() => setFirstCtaRow(Math.max(0, firstCtaRow - 1))}
                                >
                                  {t("ctaRow")} &#8722;
                                </button>
                                <button
                                  type="button"
                                  className="rounded px-2 py-1 text-left hover:bg-muted"
                                  onClick={() => setFirstCtaRow(firstCtaRow + 1)}
                                >
                                  {t("ctaRow")} +
                                </button>
                              </div>
                            </details>
                          </div>
                        </div>
                        <DndContext
                          sensors={ctaSensors}
                          collisionDetection={closestCenter}
                          onDragEnd={onCtaDragEnd}
                        >
                          <SortableContext
                            items={extraCtas.map((_, i) => `cta-${i}`)}
                            strategy={verticalListSortingStrategy}
                          >
                            <div className="mt-2 flex flex-col gap-2">
                              {extraCtas.map((btn, index) => (
                                <SortableCtaCard
                                  key={index}
                                  id={`cta-${index}`}
                                  btn={btn}
                                  position={
                                    extraCtas
                                      .slice(0, index)
                                      .filter((b) => b.row === btn.row).length +
                                    (firstCtaRow === btn.row ? 1 : 0) +
                                    1
                                  }
                                  canMoveLeft={extraCtas
                                    .slice(0, index)
                                    .some((b) => b.row === btn.row)}
                                  canMoveRight={extraCtas
                                    .slice(index + 1)
                                    .some((b) => b.row === btn.row)}
                                  onMoveLeft={() =>
                                    setExtraCtas((prev) => {
                                      const target = prev
                                        .map((b, i) => ({ b, i }))
                                        .filter(({ b, i }) => i < index && b.row === prev[index].row)
                                        .pop()?.i;
                                      if (target === undefined) return prev;
                                      const next = [...prev];
                                      [next[target], next[index]] = [next[index], next[target]];
                                      return next;
                                    })
                                  }
                                  onMoveRight={() =>
                                    setExtraCtas((prev) => {
                                      const target = prev.findIndex(
                                        (b, i) => i > index && b.row === prev[index].row,
                                      );
                                      if (target === -1) return prev;
                                      const next = [...prev];
                                      [next[target], next[index]] = [next[index], next[target]];
                                      return next;
                                    })
                                  }
                                  update={(patch) =>
                                    setExtraCtas((prev) => {
                                      const next = prev.map((b, i) =>
                                        i === index ? { ...b, ...patch } : b,
                                      );
                                      // Row changes re-sort into contiguous blocks: the
                                      // renderer groups buttons by row, the editor list
                                      // must show the same order.
                                      if (patch.row === undefined) return next;
                                      return next
                                        .map((b, i) => ({ b, i }))
                                        .sort((x, y) => x.b.row - y.b.row || x.i - y.i)
                                        .map(({ b }) => b);
                                    })
                                  }
                                  remove={() =>
                                    setExtraCtas((prev) => prev.filter((_, i) => i !== index))
                                  }
                                />
                              ))}
                            </div>
                          </SortableContext>
                        </DndContext>
                        <p className="mt-2 text-xs text-muted-foreground">{t("ctaLayoutHint")}</p>
                      </>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {/* Container: the buttons that live inside the card. One
                  full-width button per item; the list order is the position
                  (⋮ menu: up / down / delete). The description/thumbnail
                  block below still applies — the description shows muted
                  under the dialog title. */}
              {isContainer ? (
                <div className="flex flex-col gap-3 rounded-lg border border-border/60 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{t("containerItems")}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={containerItems.length >= CONTAINER_MAX_ITEMS}
                      onClick={() =>
                        setContainerItems((prev) => [
                          ...prev,
                          {
                            id: null,
                            label: "",
                            url: "",
                            scheduled: false,
                            scheduleStart: "",
                            scheduleEnd: "",
                            slug: "",
                          },
                        ])
                      }
                    >
                      + {t("ctaAdd")}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">{t("containerHint")}</p>
                  {containerItems.map((item, index) => (
                    <div
                      key={item.id ?? `new-${index}`}
                      className="flex flex-col gap-2 rounded-md border border-border/60 p-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">
                          {t("ctaPosition")} {index + 1}
                        </span>
                        <details className="relative" data-cta-menu>
                          <summary className="cursor-pointer list-none rounded px-1.5 py-0.5 text-base leading-none hover:bg-muted">
                            &#8942;
                          </summary>
                          <div className="absolute right-0 z-20 mt-1 flex w-44 flex-col rounded-md border bg-background p-1 text-sm shadow-md">
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-left hover:bg-muted disabled:opacity-40"
                              disabled={index === 0}
                              onClick={() =>
                                setContainerItems((prev) => {
                                  const next = [...prev];
                                  [next[index - 1], next[index]] = [next[index], next[index - 1]];
                                  return next;
                                })
                              }
                            >
                              {t("ctaMoveUp")}
                            </button>
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-left hover:bg-muted disabled:opacity-40"
                              disabled={index === containerItems.length - 1}
                              onClick={() =>
                                setContainerItems((prev) => {
                                  const next = [...prev];
                                  [next[index + 1], next[index]] = [next[index], next[index + 1]];
                                  return next;
                                })
                              }
                            >
                              {t("ctaMoveDown")}
                            </button>
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-left text-destructive hover:bg-muted"
                              onClick={() =>
                                setContainerItems((prev) => prev.filter((_, i) => i !== index))
                              }
                            >
                              {t("ctaRemove")}
                            </button>
                          </div>
                        </details>
                      </div>
                      <FormField label={t("ctaLabel")} htmlFor={`container-label-${index}`}>
                        <Input
                          id={`container-label-${index}`}
                          value={item.label}
                          onChange={(e) =>
                            setContainerItems((prev) =>
                              prev.map((it, i) =>
                                i === index ? { ...it, label: e.target.value } : it,
                              ),
                            )
                          }
                          maxLength={80}
                          placeholder={t("phCtaLabel")}
                        />
                      </FormField>
                      <FormField label={t("ltUrl")} htmlFor={`container-url-${index}`} required>
                        <Input
                          id={`container-url-${index}`}
                          value={item.url}
                          onChange={(e) =>
                            setContainerItems((prev) =>
                              prev.map((it, i) =>
                                i === index ? { ...it, url: e.target.value } : it,
                              ),
                            )
                          }
                          maxLength={2048}
                          placeholder={t("phUrl")}
                        />
                      </FormField>
                      <div className="border-t border-border/60 pt-2">
                        <label className="flex items-center gap-2 text-sm">
                          <Switch
                            checked={item.scheduled}
                            onCheckedChange={(v) =>
                              setContainerItems((prev) =>
                                prev.map((it, i) =>
                                  i === index ? { ...it, scheduled: v } : it,
                                ),
                              )
                            }
                          />
                          {t("ctaSchedule")}
                        </label>
                        {item.scheduled ? (
                          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div className="flex flex-col gap-1">
                              <span className="text-xs text-muted-foreground">{t("showFrom")}</span>
                              <Input
                                type="datetime-local"
                                value={item.scheduleStart}
                                onChange={(e) =>
                                  setContainerItems((prev) =>
                                    prev.map((it, i) =>
                                      i === index ? { ...it, scheduleStart: e.target.value } : it,
                                    ),
                                  )
                                }
                              />
                            </div>
                            <div className="flex flex-col gap-1">
                              <span className="text-xs text-muted-foreground">{t("hideAfter")}</span>
                              <Input
                                type="datetime-local"
                                value={item.scheduleEnd}
                                onChange={(e) =>
                                  setContainerItems((prev) =>
                                    prev.map((it, i) =>
                                      i === index ? { ...it, scheduleEnd: e.target.value } : it,
                                    ),
                                  )
                                }
                              />
                            </div>
                          </div>
                        ) : null}
                        <div className="mt-2 flex flex-col gap-1">
                          <span className="text-xs text-muted-foreground">{t("ctaSlug")}</span>
                          <Input
                            value={item.slug}
                            onChange={(e) =>
                              setContainerItems((prev) =>
                                prev.map((it, i) =>
                                  i === index ? { ...it, slug: e.target.value } : it,
                                ),
                              )
                            }
                            maxLength={200}
                            placeholder="/go/my-button"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* FAQ: the questions/answers that live inside the card. One
                  native <details> per item in the dialog; the list order is
                  the position (⋮ menu: up / down / delete). The description
                  block below still applies — it shows muted under the
                  dialog title. */}
              {isFaq ? (
                <div className="flex flex-col gap-3 rounded-lg border border-border/60 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{t("faqItems")}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={faqItems.length >= FAQ_MAX_ITEMS}
                      onClick={() =>
                        setFaqItems((prev) => [...prev, { q: "", a: "" }])
                      }
                    >
                      + {t("faqAdd")}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">{t("faqHint")}</p>
                  {faqItems.map((item, index) => (
                    <div
                      key={`faq-${index}`}
                      className="flex flex-col gap-2 rounded-md border border-border/60 p-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">
                          {t("ctaPosition")} {index + 1}
                        </span>
                        <details className="relative" data-cta-menu>
                          <summary className="cursor-pointer list-none rounded px-1.5 py-0.5 text-base leading-none hover:bg-muted">
                            &#8942;
                          </summary>
                          <div className="absolute right-0 z-20 mt-1 flex w-44 flex-col rounded-md border bg-background p-1 text-sm shadow-md">
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-left hover:bg-muted disabled:opacity-40"
                              disabled={index === 0}
                              onClick={() =>
                                setFaqItems((prev) => {
                                  const next = [...prev];
                                  [next[index - 1], next[index]] = [next[index], next[index - 1]];
                                  return next;
                                })
                              }
                            >
                              {t("ctaMoveUp")}
                            </button>
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-left hover:bg-muted disabled:opacity-40"
                              disabled={index === faqItems.length - 1}
                              onClick={() =>
                                setFaqItems((prev) => {
                                  const next = [...prev];
                                  [next[index + 1], next[index]] = [next[index], next[index + 1]];
                                  return next;
                                })
                              }
                            >
                              {t("ctaMoveDown")}
                            </button>
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-left text-destructive hover:bg-muted"
                              onClick={() =>
                                setFaqItems((prev) => prev.filter((_, i) => i !== index))
                              }
                            >
                              {t("ctaRemove")}
                            </button>
                          </div>
                        </details>
                      </div>
                      <FormField label={t("faqQuestion")} htmlFor={`faq-q-${index}`} required>
                        <Input
                          id={`faq-q-${index}`}
                          value={item.q}
                          maxLength={200}
                          onChange={(e) =>
                            setFaqItems((prev) =>
                              prev.map((it, i) =>
                                i === index ? { ...it, q: e.target.value } : it,
                              ),
                            )
                          }
                          placeholder={t("faqQuestion")}
                        />
                      </FormField>
                      <FormField label={t("faqAnswer")} htmlFor={`faq-a-${index}`}>
                        {/* markdown-lite editor, same as popup bodies: the
                            dialog renders answers through the same renderer,
                            so nothing the toolbar emits stays literal. */}
                        <div className="w-full overflow-hidden rounded-lg border border-border bg-background transition-colors focus-within:border-violet">
                          <MarkdownEditor
                            id={`faq-a-${index}`}
                            name={`faq-a-${index}`}
                            value={item.a}
                            onChange={(e) =>
                              setFaqItems((prev) =>
                                prev.map((it, i) =>
                                  i === index ? { ...it, a: e.target.value } : it,
                                ),
                              )
                            }
                            rows={4}
                            maxLength={2000}
                            placeholder={t("faqAnswer")}
                            textareaClassName="flex min-h-[80px] w-full border-0 bg-background px-3 py-2 text-sm shadow-none outline-none placeholder:text-muted-foreground focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-50"
                          />
                        </div>
                      </FormField>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* File links: upload a PDF for the inline preview and toggle
                  the preview. The upload only fills the URL field — the same
                  column as a pasted path, so switching the toggle off keeps
                  the file and falls back to plain download. */}
              {type === "file" ? (
                <div className="flex flex-col gap-3 rounded-lg border border-border/60 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{t("filePreview")}</span>
                    <label className="flex items-center gap-2 text-sm">
                      <Switch checked={filePreview} onCheckedChange={setFilePreview} />
                      {t("filePreviewToggle")}
                    </label>
                  </div>
                  <input
                    ref={pdfFileRef}
                    type="file"
                    accept=".pdf,application/pdf"
                    className="hidden"
                    onChange={async () => {
                      const file = pdfFileRef.current?.files?.[0];
                      if (!file) return;
                      const fd = new FormData();
                      fd.set("file", file);
                      setUploadingPdf(true);
                      try {
                        const res = await uploadLinkFile(fd);
                        if (res.success) {
                          setUrlValue(res.url);
                          setFilePreview(true);
                        } else {
                          setActionError(res.error ?? null);
                        }
                      } finally {
                        setUploadingPdf(false);
                        if (pdfFileRef.current) pdfFileRef.current.value = "";
                      }
                    }}
                  />
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={uploadingPdf}
                      onClick={() => pdfFileRef.current?.click()}
                    >
                      {uploadingPdf ? tCommon("saving") : t("uploadPdf")}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">{t("filePreviewHint")}</p>
                </div>
              ) : null}

              {/* Description + Thumbnail: both optional one-liners — natural
                  peers on a shared row (stacked on narrow screens). Hidden for
                  dividers (#87): they render nothing but the themed line. */}
              {!isDivider ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField label={t("description")} htmlFor="description">
                  <Input
                    id="description"
                    name="description"
                    value={descValue}
                    onChange={(e) => setDescValue(e.target.value)}
                    maxLength={300}
                    placeholder={t("descriptionPlaceholder")}
                  />
                </FormField>

                <FormField label={t("thumbnail")} htmlFor="imageUrl">
                  <div className="flex gap-2">
                    <Input
                      id="imageUrl"
                      name="imageUrl"
                      value={imageValue}
                      onChange={(e) => setImageValue(e.target.value)}
                      maxLength={2048}
                      placeholder="https://example.com/image.jpg"
                    />
                    <input
                      ref={imageFileRef}
                      type="file"
                      accept=".jpg,.jpeg,.png,.webp,.gif,.avif"
                      className="hidden"
                      onChange={async () => {
                        const file = imageFileRef.current?.files?.[0];
                        if (!file) return;
                        const fd = new FormData();
                        fd.set("file", file);
                        setUploadingImage(true);
                        try {
                          const res = await uploadLinkImage(fd);
                          if (res.success) setImageValue(res.url);
                          else setActionError(res.error ?? null);
                        } finally {
                          setUploadingImage(false);
                          if (imageFileRef.current) imageFileRef.current.value = "";
                        }
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={uploadingImage}
                      onClick={() => imageFileRef.current?.click()}
                    >
                      {uploadingImage ? tCommon("saving") : t("uploadImage")}
                    </Button>
                  </div>
                </FormField>
              </div>
              ) : null}

              {/* Card style + Section: single-select peers on one row. */}
              {cardStyleField && sectionField ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {cardStyleField}
                  {sectionField}
                </div>
              ) : (
                cardStyleField ?? sectionField
              )}

              {/* Advanced disclosure: slug, icon, UTM, A/B, schedule — the
                  settings a simple link never touches. Collapsed by default
                  when adding, open when editing. Hidden inputs inside still
                  submit when collapsed. */}
              <div className="rounded-xl border border-border">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((o) => !o)}
                  aria-expanded={advancedOpen}
                  className="flex w-full items-center justify-between gap-2 rounded-xl bg-accent/50 px-3.5 py-2.5 text-left text-sm font-medium transition-colors hover:bg-accent"
                >
                  {t("advanced")}
                  <ChevronDownIcon
                    aria-hidden
                    className={`size-4 shrink-0 text-muted-foreground transition-transform ${advancedOpen ? "rotate-180" : ""}`}
                  />
                </button>
                {advancedOpen ? (
                  <div className="flex flex-col gap-4 border-t border-border px-3.5 py-3.5">
                    {/* #96 custom /go/ redirect slug — every non-divider link
                        type can carry one (popups route their CTA through /go/
                        too). Remounts with the dialog session so state resets. */}
                    {!isDivider ? (
                      <SlugField
                        key={sessionKey}
                        editing={editing}
                        initialSlug={draftRestored && slugValue ? slugValue : undefined}
                        onSlugChange={setSlugValue}
                      />
                    ) : null}

                    {/* Link-Lock gate: optional password / code / age check in
                        front of every /go redirect. Hidden inputs inside still
                        submit when collapsed. */}
                    {!isDivider ? (
                    <FormField
                      label={t("lockSection")}
                      hint={t("lockHint")}
                    >
                      <Select
                        value={lockMode || "off"}
                        onValueChange={(v) => setLockMode(v === "off" || v == null ? "" : v)}
                      >
                        <SelectTrigger className="w-full" aria-label={t("lockSection")}>
                          <SelectValue>
                            {(v: string | null) => {
                              const map: Record<string, string> = {
                                off: t("lockOff"),
                                password: t("lockPassword"),
                                code: t("lockCode"),
                                age: t("lockAge"),
                              };
                              return map[v ?? "off"] ?? t("lockOff");
                            }}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="off">{t("lockOff")}</SelectItem>
                          <SelectItem value="password">{t("lockPassword")}</SelectItem>
                          <SelectItem value="code">{t("lockCode")}</SelectItem>
                          <SelectItem value="age">{t("lockAge")}</SelectItem>
                        </SelectContent>
                      </Select>
                      {lockMode ? (
                        <Select
                          value={lockTtlSelectValue || "default"}
                          onValueChange={(v) => {
                            const val = v == null || v === "default" ? "" : v;
                            setLockTtlPick(val === "custom" ? "custom" : null);
                            setLockTtlMin(val === "custom" ? "" : val);
                          }}
                        >
                          <SelectTrigger className="mt-2 w-full" aria-label={t("lockTtlLabel")}>
                            <SelectValue>
                              {(v: string | null) => {
                                const key = v ?? "default";
                                const map: Record<string, string> = {
                                  default: t("lockTtlDefault"),
                                  "0": t("lockTtlNone"),
                                  "5256000": t("lockTtlAlways"),
                                  "5": t("lockTtl5m"),
                                  "30": t("lockTtl30m"),
                                  "60": t("lockTtl1h"),
                                  "360": t("lockTtl6h"),
                                  "1440": t("lockTtl1d"),
                                  "10080": t("lockTtl7d"),
                                  "43200": t("lockTtl30d"),
                                  custom: t("lockTtlCustom"),
                                };
                                return map[key] ?? t("lockTtlDefault");
                              }}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="default">{t("lockTtlDefault")}</SelectItem>
                            <SelectItem value="0">{t("lockTtlNone")}</SelectItem>
                            <SelectItem value="5256000">{t("lockTtlAlways")}</SelectItem>
                            <SelectItem value="5">{t("lockTtl5m")}</SelectItem>
                            <SelectItem value="30">{t("lockTtl30m")}</SelectItem>
                            <SelectItem value="60">{t("lockTtl1h")}</SelectItem>
                            <SelectItem value="360">{t("lockTtl6h")}</SelectItem>
                            <SelectItem value="1440">{t("lockTtl1d")}</SelectItem>
                            <SelectItem value="10080">{t("lockTtl7d")}</SelectItem>
                            <SelectItem value="43200">{t("lockTtl30d")}</SelectItem>
                            <SelectItem value="custom">{t("lockTtlCustom")}</SelectItem>
                          </SelectContent>
                        </Select>
                      ) : null}
                      {lockMode && lockTtlIsCustom ? (
                        <div className="mt-2 flex items-center gap-1.5">
                          <Input
                            type="number"
                            min={1}
                            value={ttlDisplay}
                            onChange={(e) => setTtlFromUnit(e.target.value)}
                            placeholder={t("lockTtlCustomHint")}
                            aria-label={t("lockTtlCustomHint")}
                            className="w-full"
                          />
                          <Select
                            value={lockTtlUnit}
                            onValueChange={(v) => {
                              const prev = TTL_UNITS.find((u) => u.id === lockTtlUnit)!;
                              const next = TTL_UNITS.find((u) => u.id === v)!;
                              setLockTtlUnit(next.id);
                              // Convert the typed value into the new unit.
                              if (lockTtlMin !== "" && Number.isFinite(Number(lockTtlMin))) {
                                const minutes = Number(lockTtlMin) * prev.factor;
                                setLockTtlMin(String(Math.round((minutes / next.factor) * 100) / 100));
                              }
                            }}
                          >
                            <SelectTrigger className="shrink-0" aria-label={t("lockTtlUnitLabel")}>
                              <SelectValue>
                                {(v: string | null) => {
                                  const map: Record<string, string> = {
                                    min: t("lockUnitMin"),
                                    h: t("lockUnitH"),
                                    d: t("lockUnitD"),
                                    mo: t("lockUnitMo"),
                                    y: t("lockUnitY"),
                                  };
                                  return map[v ?? "min"] ?? t("lockUnitMin");
                                }}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              {TTL_UNITS.map((u) => (
                                <SelectItem key={u.id} value={u.id}>
                                  {u.id === "min" ? t("lockUnitMin") : u.id === "h" ? t("lockUnitH") : u.id === "d" ? t("lockUnitD") : u.id === "mo" ? t("lockUnitMo") : t("lockUnitY")}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      ) : null}
                      {lockMode === "password" || lockMode === "code" ? (
                        <div className="mt-2 flex items-center gap-1.5">
                          <Input
                            type={lockShown ? "text" : "password"}
                            value={lockSecret}
                            onChange={(e) => setLockSecret(e.target.value)}
                            placeholder={t("lockSecretNew")}
                            autoComplete="new-password"
                            inputMode={lockMode === "code" ? "numeric" : undefined}
                            aria-label={t("lockSecretLabel")}
                            className="flex-1"
                          />
                          <button
                            type="button"
                            aria-label={lockShown ? "Hide" : "Show"}
                            title={lockShown ? "Hide" : "Show"}
                            className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:text-foreground"
                            onClick={() => setLockShown((v) => !v)}
                          >
                            {lockShown ? <EyeOffIcon aria-hidden className="size-4" /> : <EyeIcon aria-hidden className="size-4" />}
                          </button>
                        </div>
                      ) : null}
                      {lockMode === "age" ? (
                        <Input
                          type="number"
                          min={1}
                          max={99}
                          value={lockMinAge}
                          onChange={(e) => setLockMinAge(e.target.value)}
                          placeholder={t("lockMinAgePlaceholder")}
                          aria-label={t("lockMinAgeLabel")}
                          className="mt-2"
                        />
                      ) : null}
                      {lockMode ? (
                        <Input
                          type="text"
                          value={lockPrompt}
                          onChange={(e) => setLockPrompt(e.target.value)}
                          placeholder={t("lockPromptPlaceholder")}
                          maxLength={300}
                          className="mt-2"
                          aria-label={t("lockPromptLabel")}
                        />
                      ) : null}
                    </FormField>
                    ) : null}

                    {/* Icon system (#91): auto favicon / lucide pick / upload.
                        One-line segmented control with a live preview chip — the
                        chip shows WHAT is selected (favicon sparkle, picked icon,
                        uploaded image) so the mode names don't carry the meaning
                        alone. Hidden for dividers (#87): they have no icon. */}
                    {!isDivider ? (
                    <FormField
                      label={t("iconSection")}
                      hint={iconMode === "auto" ? t("iconAutoHint") : undefined}
                    >
                      <div className="flex items-stretch gap-2">
                        {/* Preview chip: 32px square showing the current icon */}
                        <span
                          aria-hidden
                          className={`flex size-10 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                            iconMode === "auto"
                              ? "border-border bg-muted/40 text-muted-foreground"
                              : "border-violet/40 bg-violet/5 text-foreground"
                          }`}
                        >
                          {iconMode === "lucide" && lucidePick && isLucideIconName(lucidePick) ? (
                            <LucideIcon name={lucidePick} size={18} />
                          ) : iconMode === "custom" && (customIconUrl && !hasNewIconFile) ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={customIconUrl} alt="" className="size-5 rounded object-cover" />
                          ) : iconMode === "custom" && iconFileName ? (
                            <ImagePlus size={18} className="text-muted-foreground" />
                          ) : (
                            <Sparkles size={18} className="text-muted-foreground" />
                          )}
                        </span>

                        {/* Segmented Auto / Pick / Upload */}
                        <div
                          role="radiogroup"
                          aria-label={t("iconSection")}
                          className="grid flex-1 grid-cols-3 gap-1 rounded-lg border border-border bg-muted/30 p-1"
                        >
                          {(["auto", "lucide", "custom"] as const).map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              role="radio"
                              aria-checked={iconMode === mode}
                              onClick={() => setIconMode(mode)}
                              className={`rounded-md px-2 py-1.5 text-sm font-medium transition-colors ${
                                iconMode === mode
                                  ? "bg-background text-foreground shadow-sm"
                                  : "text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              {mode === "auto" ? t("iconModeAuto") : mode === "lucide" ? t("iconModeLucide") : t("iconModeCustom")}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Mode payloads */}
                      {iconMode === "lucide" ? (
                        <div className="mt-2">
                          <IconPicker value={lucidePick} onChange={setLucidePick} />
                        </div>
                      ) : null}
                      {iconMode === "custom" ? (
                        <div className="mt-2 flex items-center gap-3">
                          {customIconUrl && !hasNewIconFile ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={customIconUrl} alt="" className="size-8 rounded-md border border-border object-cover" />
                          ) : null}
                          <Input
                            ref={iconFileRef}
                            type="file"
                            name="iconFile"
                            accept=".png,.jpg,.jpeg,.webp,.gif,.ico,.svg"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              setIconFileName(f?.name ?? "");
                              setHasNewIconFile(!!f);
                            }}
                            className="flex-1 text-xs"
                          />
                        </div>
                      ) : null}
                      {iconMode === "custom" && iconFileName ? (
                        <p className="mt-1 text-xs text-muted-foreground">{t("iconUploadSelected", { name: iconFileName })}</p>
                      ) : null}
                    </FormField>
                    ) : null}

                    {/* UTM + schedule expand inline under their switches. */}
                    {isUrlType ? (
                      <label className="flex items-center gap-2 text-sm">
                        <Switch checked={showUTM} onCheckedChange={setShowUTM} />{t("utmParameters")}</label>
                    ) : null}
                    {utmVisible ? (
                      <div className="flex flex-col gap-2 rounded-md border border-border p-3">
                        <UTMField label={t("utmSource")} name="utm_source" placeholder="instagram" defaultValue={utmDefaults.source} />
                        <UTMField label={t("utmMedium")} name="utm_medium" placeholder="social" defaultValue={utmDefaults.medium} />
                        <UTMField label={t("utmCampaign")} name="utm_campaign" placeholder="spring_sale" defaultValue={utmDefaults.campaign} />
                        <UTMField label={t("utmTerm")} name="utm_term" placeholder="running_shoes" defaultValue={utmDefaults.term} />
                        <UTMField label={t("utmContent")} name="utm_content" placeholder="banner_ad_1" defaultValue={utmDefaults.content} />
                      </div>
                    ) : null}

                    {/* #81 A/B test editor — URL links only, editing only
                        (setAbTest needs a saved row). Lives with the other
                        expandable builders in Advanced. */}
                    {isUrlType && editing ? (
                      <AbTestEditor storedConfig={editing.abConfig ?? null} urlA={editing.url} />
                    ) : null}

                    <label className="flex items-center gap-2 text-sm">
                      <Switch checked={scheduled} onCheckedChange={setScheduled} />{t("schedule")}</label>
                    {scheduled ? (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="flex flex-col gap-1">
                          <span className="text-xs text-muted-foreground">{t("showFrom")}</span>
                          <Input
                            type="datetime-local"
                            name="scheduleStart"
                            defaultValue={
                              editing?.scheduleStart
                                ? editing.scheduleStart.replace(" ", "T").slice(0, 16)
                                : ""
                            }
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <span className="text-xs text-muted-foreground">{t("hideAfter")}</span>
                          <Input
                            type="datetime-local"
                            name="scheduleEnd"
                            defaultValue={
                              editing?.scheduleEnd
                                ? editing.scheduleEnd.replace(" ", "T").slice(0, 16)
                                : ""
                            }
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {actionError ? (
                <p role="alert" className="text-sm text-destructive">{actionError}</p>
              ) : null}
            </div>

            {/* Sticky footer: always-visible actions + the two booleans people
                actually flip while adding a link. */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border bg-muted/50 px-5 py-3">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Switch checked={highlighted} onCheckedChange={setHighlighted} />{t("featured")}</label>
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Switch checked={active} onCheckedChange={setActive} />{t("active")}</label>
                </div>
                {highlighted ? (
                  <p className="text-xs text-muted-foreground">{t("featuredHint")}</p>
                ) : null}
              </div>
              <div className="ms-auto flex gap-2">
                <Button variant="outline" type="button" onClick={() => onOpenChange(false)}>
                  {tCommon("cancel")}
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? tCommon("saving") : tCommon("save")}
                </Button>
              </div>
            </div>
          </div>

          {/* Preview pane — added to the RIGHT border of the form pane (the
              sheet widens; the form never reflows). 1:1: the same
              buildLinkCardHtml the public page runs, with the page's real
              resolved theme tokens. Inert (no navigation). */}
          {previewOpen ? (
            <div className="hidden min-h-0 min-w-[280px] flex-1 flex-col items-center gap-3 overflow-y-auto border-l border-border bg-violet/10 px-5 py-5 min-[980px]:flex [&>*]:shrink-0">
              <span className="text-[11px] font-semibold text-muted-foreground">
                {t("preview")}
              </span>
              {isDivider ? null : (
                <CardPreview
                  link={previewLink}
                  theme={pageTheme}
                  pageSlug={pageSlug}
                  pageFooterText={pageFooterText}
                  className={isVcard && vcardMode === "custom" ? "w-full max-w-[340px]" : undefined}
                />
              )}
              {isVcard && vcardMode === "custom" ? (
                <>
                  {/* Like the text popup: the button tile above, the opened
                      card below — what visitors see after the click. */}
                  <span className="text-[11px] font-semibold text-muted-foreground">
                    {t("vcardPreviewLabel")}
                  </span>
                  <VcardLayoutPreview
                    layout={vcardLayout}
                    title={titleValue}
                    organization={vcardOrg}
                    jobTitle={vcardJob}
                    birthday={storedVCard?.birthday ?? ""}
                    note={storedVCard?.note ?? ""}
                    avatarUrl={vcardPhoto || null}
                  />
                </>
              ) : null}
              {isTextPopup ? (
                <>
                  <span className="text-[11px] font-semibold text-muted-foreground">
                    {t("popupTextLabel")}
                  </span>
                  <PopupBodyPreview
                    content={popupText}
                    theme={pageTheme}
                    footer={resolvePopupFooter(previewLink, pageFooterText)}
                  />
                </>
              ) : null}
            </div>
          ) : null}
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Single UTM input field with inline label (uncontrolled). */
function UTMField({
  label,
  name,
  placeholder,
  defaultValue,
}: {
  label: string;
  name: string;
  placeholder: string;
  defaultValue: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-28 shrink-0 text-xs text-muted-foreground">{label}</span>
      <Input
        type="text"
        name={name}
        defaultValue={defaultValue}
        placeholder={placeholder}
        className="h-8 text-sm"
      />
    </div>
  );
}
