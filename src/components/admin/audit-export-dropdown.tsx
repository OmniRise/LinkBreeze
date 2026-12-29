"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Download, FileJson, FileSpreadsheet } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Audit log export dropdown — same interaction pattern as the language
 * dropdown (portal panel anchored to the trigger, outside-pointer dismiss,
 * keyboard navigable) but it is pure navigation: each row is a plain <a>
 * download link carrying the CURRENT filter query, so the server renders
 * everything and no client state is involved.
 */
export function AuditExportDropdown({
  query,
  labelCsv,
  labelJson,
  labelTrigger,
  className,
}: {
  /** Serialized filter query string (no leading "?"), "" when unfiltered. */
  query: string;
  labelCsv: string;
  labelJson: string;
  labelTrigger: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [highlighted, setHighlighted] = React.useState(0);
  const [anchor, setAnchor] = React.useState<{ top: number; left: number; width: number } | null>(
    null,
  );

  const rootRef = React.useRef<HTMLDivElement>(null);
  const panelRef = React.useRef<HTMLUListElement>(null);

  const items = React.useMemo(
    () => [
      { key: "csv", label: labelCsv, icon: FileSpreadsheet },
      { key: "json", label: labelJson, icon: FileJson },
    ],
    [labelCsv, labelJson],
  );

  const href = (format: string) => {
    const q = new URLSearchParams(query);
    q.set("format", format);
    return `/api/audit/export?${q.toString()}`;
  };

  // Dismiss on outside pointer-down (panel is portaled to document.body).
  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const openPanel = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (rect) setAnchor({ top: rect.bottom, left: rect.right, width: rect.width });
    setHighlighted(0);
    setOpen(true);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open && (event.key === "Enter" || event.key === " " || event.key === "ArrowDown")) {
      event.preventDefault();
      openPanel();
      return;
    }
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlighted((h) => Math.min(items.length - 1, h + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted((h) => Math.max(0, h - 1));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      window.location.href = href(items[highlighted].key);
      setOpen(false);
    }
  };

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPanel())}
        onKeyDown={onKeyDown}
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent"
      >
        <Download className="size-4" aria-hidden />
        {labelTrigger}
      </button>

      {open &&
        anchor &&
        createPortal(
          <ul
            ref={panelRef}
            role="listbox"
            aria-label={labelTrigger}
            style={{ top: anchor.top + 4, left: Math.max(8, anchor.left - 160) }}
            className="fixed z-50 w-48 overflow-hidden rounded-md border border-border bg-background py-1 shadow-md"
          >
            {items.map((item, i) => {
              const Icon = item.icon;
              return (
                <li key={item.key} role="option" aria-selected={highlighted === i}>
                  <a
                    id={`audit-export-${item.key}`}
                    href={href(item.key)}
                    onClick={() => setOpen(false)}
                    onMouseEnter={() => setHighlighted(i)}
                    className={cn(
                      "flex items-center gap-2 px-3 py-2 text-sm",
                      highlighted === i
                        ? "bg-accent text-accent-foreground"
                        : "text-foreground",
                    )}
                  >
                    <Icon className="size-4 text-muted-foreground" aria-hidden />
                    {item.label}
                  </a>
                </li>
              );
            })}
          </ul>,
          document.body,
        )}
    </div>
  );
}
