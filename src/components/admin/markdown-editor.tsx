"use client";

/**
 * Shared markdown editor for the admin: a toolbar of dialect-honest buttons
 * above a textarea with a live formatting mirror (markdown-mirror.tsx): the
 * field shows bold/italic/code/link styling as it will render, with the
 * markdown punctuation dimmed — only when the MarkdownLite subset (**bold**,
 * *italic*, `code`, [link](url), # h1, ## h2, - list, 1. list, ---) actually
 * consumes it. Used by the link dialog (#93 popup text cards) and the privacy
 * policy field.
 *
 * The textarea's own glyphs are hidden with -webkit-text-fill-color (NOT
 * color) so the class-declared color stays honest for the mirror to copy as
 * its base ink, and ::placeholder keeps painting (lb-md-source rule in
 * globals.css). Hiding via color made the mirror copy its own transparency
 * back as ink — every plain segment turned invisible.
 *
 * Editing keeps the browser's native undo stack: every button applies through
 * execCommand('insertText') against a computed selection region, falling back
 * to a direct value write + synthetic input event where execCommand is
 * unavailable. Tooltips are the vendored WarmTooltip (shared label glides
 * across the toolbar); colors ride admin theme tokens and all motion
 * collapses under prefers-reduced-motion.
 */

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  type LucideIcon
} from "lucide-react";

import { insertLink, toggleLinePrefix, toggleWrap, type MarkdownEdit } from "@/lib/markdown-toolbar";
import { MarkdownMirror } from "@/components/admin/markdown-mirror";
import { WarmTooltip, WarmTooltipGroup } from "@/components/ui/warm-tooltip";

type ToolbarLabelKey = "toolbarLabel" | "bold" | "italic" | "code" | "link" | "h1" | "h2" | "ul" | "ol" | "hr";

interface ActionDef {
  key: string;
  icon: LucideIcon;
  labelKey: Exclude<ToolbarLabelKey, "toolbarLabel">;
  shortcut?: "b" | "i" | "k";
  marker?: string;
  lineKind?: "h1" | "h2" | "ul" | "ol" | "hr";
  group: "inline" | "block";
}

const ACTIONS: ActionDef[] = [
  { key: "bold", icon: Bold, labelKey: "bold", shortcut: "b", marker: "**", group: "inline" },
  { key: "italic", icon: Italic, labelKey: "italic", shortcut: "i", marker: "*", group: "inline" },
  { key: "code", icon: Code, labelKey: "code", marker: "`", group: "inline" },
  { key: "link", icon: Link2, labelKey: "link", shortcut: "k", group: "inline" },
  { key: "h1", icon: Heading1, labelKey: "h1", lineKind: "h1", group: "block" },
  { key: "h2", icon: Heading2, labelKey: "h2", lineKind: "h2", group: "block" },
  { key: "ul", icon: List, labelKey: "ul", lineKind: "ul", group: "block" },
  { key: "ol", icon: ListOrdered, labelKey: "ol", lineKind: "ol", group: "block" },
  { key: "hr", icon: Minus, labelKey: "hr", lineKind: "hr", group: "block" }
];

const HINT_TOKENS = "**b** · *i* · `code` · [link](url) · # h · - list · 1. list · ---";

export interface MarkdownEditorProps {
  id: string;
  name: string;
  /** Controlled value. Omit when used uncontrolled (defaultValue below). */
  value?: string;
  defaultValue?: string;
  onChange?: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  rows?: number;
  maxLength?: number;
  placeholder?: string;
  ariaLabel?: string;
  spellCheck?: boolean;
  /** Extra classes for the textarea itself. */
  textareaClassName?: string;
  /** Shows the markdown hint + char counter footer (default true). */
  footer?: boolean;
  disabled?: boolean;
}

function applyEdit(el: HTMLTextAreaElement, edit: MarkdownEdit) {
  el.focus();
  el.setSelectionRange(edit.replaceStart, edit.replaceEnd);
  let ok = false;
  try {
    ok = document.execCommand("insertText", false, edit.replacement);
  } catch {
    ok = false;
  }
  if (!ok) {
    // Fallback: direct value write + synthetic input so React onChange fires.
    const max = el.maxLength > 0 ? el.maxLength : Infinity;
    const head = el.value.slice(0, edit.replaceStart);
    const tail = el.value.slice(edit.replaceEnd);
    let replacement = edit.replacement;
    if (head.length + replacement.length + tail.length > max) {
      replacement = replacement.slice(0, Math.max(0, max - head.length - tail.length));
    }
    el.value = head + replacement + tail;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  // Restore the computed selection after React settles the DOM.
  requestAnimationFrame(() => el.setSelectionRange(edit.selStart, edit.selEnd));
}

export function MarkdownEditor({
  id,
  name,
  value,
  defaultValue,
  onChange,
  rows = 6,
  maxLength,
  placeholder,
  ariaLabel,
  spellCheck,
  textareaClassName,
  footer = true,
  disabled
}: MarkdownEditorProps) {
  const t = useTranslations("markdownToolbar");
  const ref = React.useRef<HTMLTextAreaElement | null>(null);
  // Lazy initializer: tooltips only render in client portals, so no SSR
  // mismatch is possible; no effect needed.
  const [isMac] = React.useState(
    () => typeof window !== "undefined" && window.navigator.platform.toLowerCase().includes("mac")
  );
  const [len, setLen] = React.useState((value ?? defaultValue ?? "").length);
  // What the formatting mirror renders. Controlled usage renders straight
  // from `value` — the parent's truth, even when a change is rejected or set
  // programmatically; uncontrolled usage tracks input events, which typing,
  // native undo and execCommand all fire. (A form.reset() fires no input
  // event — the same staleness the char counter always had.)
  const [inputText, setInputText] = React.useState(defaultValue ?? "");
  const mirrorText = value !== undefined ? value : inputText;

  const syncLen = () => {
    if (ref.current) setLen(ref.current.value.length);
  };

  const run = (edit: MarkdownEdit) => {
    const el = ref.current;
    if (!el || disabled) return;
    applyEdit(el, edit);
    syncLen();
  };

  const runAction = (action: ActionDef) => {
    const el = ref.current;
    if (!el || disabled) return;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const text = el.value;
    if (action.lineKind) {
      run(toggleLinePrefix(text, start, end, action.lineKind));
    } else if (action.key === "link") {
      run(insertLink(text, start, end));
    } else {
      run(toggleWrap(text, start, end, action.marker ?? "**", action.key));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    if (!(e.metaKey || e.ctrlKey)) return;
    const action = ACTIONS.find((a) => a.shortcut === e.key.toLowerCase());
    if (!action) return;
    e.preventDefault();
    runAction(action);
  };

  const mod = isMac ? "⌘" : "Ctrl+";
  const buttonBase =
    "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50";

  const renderButton = (action: ActionDef) => {
    const Icon = action.icon;
    const label = t(action.labelKey);
    const button = (
      <button
        key={action.key}
        type="button"
        aria-label={label}
        disabled={disabled}
        className={`${buttonBase}${action.key === "bold" ? " font-bold" : action.key === "italic" ? " italic" : ""}`}
        onClick={() => runAction(action)}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    );
    return (
      <WarmTooltip
        key={`tip-${action.key}`}
        content={label}
        shortcut={action.shortcut ? `${mod}${action.shortcut.toUpperCase()}` : undefined}
        side="top"
        size="sm"
        gap={6}
        surfaceColor="var(--popover)"
        inkColor="var(--popover-foreground)"
      >
        {button}
      </WarmTooltip>
    );
  };

  const inline = ACTIONS.filter((a) => a.group === "inline");
  const block = ACTIONS.filter((a) => a.group === "block");

  return (
    <div className="w-full">
      <WarmTooltipGroup delay={250} warmWindow={250} travel={200}>
        <div
          role="toolbar"
          aria-label={t("toolbarLabel")}
          className="mb-1.5 flex w-fit flex-wrap items-center gap-0.5 rounded-md border border-border bg-muted/40 p-1"
        >
          {inline.map(renderButton)}
          <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
          {block.map(renderButton)}
        </div>
      </WarmTooltipGroup>
      <div className="relative">
        <textarea
          ref={ref}
          id={id}
          name={name}
          value={value}
          defaultValue={defaultValue}
          onChange={(e) => {
            setLen(e.target.value.length);
            if (value === undefined) setInputText(e.target.value);
            onChange?.(e);
          }}
          onKeyDown={onKeyDown}
          rows={rows}
          maxLength={maxLength}
          placeholder={placeholder}
          aria-label={ariaLabel}
          spellCheck={spellCheck}
          disabled={disabled}
          style={{ WebkitTextFillColor: "transparent", caretColor: "currentColor" }}
          className={
            textareaClassName
              ? `lb-md-source ${textareaClassName}`
              : "lb-md-source flex min-h-[120px] w-full rounded-md border border-border bg-background px-3 py-2 text-sm shadow-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50"
          }
        />
        <MarkdownMirror text={mirrorText} textareaRef={ref} disabled={disabled} />
      </div>
      {footer ? (
        <div className="mt-1.5 flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
          <span className="truncate font-mono">{HINT_TOKENS}</span>
          {maxLength ? <span className="shrink-0 tabular-nums">{len}/{maxLength}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
