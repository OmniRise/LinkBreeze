"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { History, RotateCcw, Trash2 } from "lucide-react";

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
import { SuccessToast } from "@/components/ui/success-toast";
import { useSavedAction } from "@/hooks/use-saved-action";
import {
  deletePageSnapshotAction,
  restorePageSnapshotAction,
  savePageSnapshot,
} from "@/server/actions/page-snapshots";

/** Metadata-only snapshot row (never the payload — that stays on the
 *  server; the sheet ships ids, reason, label and time). */
export interface VersionSummary {
  id: number;
  reason: string;
  label: string | null;
  createdAt: string;
}

/**
 * Version history sheet (page versioning, v2 arc): the page's snapshot
 * list with one-click save / restore / delete. Restore runs through a
 * confirm (the server snapshots the CURRENT state first, so the restore
 * itself is undoable from this same list — the confirm copy says so).
 * Sheet conventions: right-anchored full-height panel via the dialog's
 * left-docked side, scrolling list, one banner region for errors.
 */
export function VersionHistorySheet({
  open,
  onOpenChange,
  pageId,
  snapshots,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pageId: number;
  snapshots: VersionSummary[];
}) {
  const t = useTranslations("linksPage");
  const savedAction = useSavedAction();
  const [label, setLabel] = React.useState("");
  const [savePending, setSavePending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<
    { kind: "restore" | "delete"; snapshot: VersionSummary } | null
  >(null);

  const handleSave = async () => {
    setSavePending(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("pageId", String(pageId));
      if (label.trim()) fd.set("label", label.trim());
      const result = await savedAction.run(savePageSnapshot, fd);
      if (result.success) {
        setLabel("");
        setToast(t("versionsToastSaved"));
      } else {
        setError(result.error ?? t("versionsFailed"));
      }
    } finally {
      setSavePending(false);
    }
  };

  const runConfirmed = () => {
    if (!confirm) return;
    const { kind, snapshot } = confirm;
    const fd = new FormData();
    fd.set("pageId", String(pageId));
    fd.set("id", String(snapshot.id));
    const action = kind === "restore" ? restorePageSnapshotAction : deletePageSnapshotAction;
    setConfirm(null);
    void savedAction.run(action, fd).then((result) => {
      if (result.success) {
        setToast(kind === "restore" ? t("versionsToastRestored") : t("versionsToastDeleted"));
      } else {
        setError(result.error ?? t("versionsFailed"));
      }
    });
  };

  const reasonKey = (reason: string): string => {
    if (reason === "pre_restore") return t("versionsReasonPreRestore");
    if (reason === "auto") return t("versionsReasonAuto");
    return t("versionsReasonManual");
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent side="left" className="w-full md:w-[440px]">
          <DialogHeader className="shrink-0 flex-row items-center gap-3 border-b border-border px-5 py-4 pr-16">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-violet/15">
              <History aria-hidden className="size-4.5 text-violet" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="font-heading text-base font-semibold tracking-tight">
                {t("versionsTitle")}
              </DialogTitle>
              <DialogDescription className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                {t("versionsDescription")}
              </DialogDescription>
            </div>
          </DialogHeader>

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
            {/* Save-now bar: capture the page as it is right now. */}
            <div className="flex shrink-0 items-center gap-2">
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t("versionsLabelPlaceholder")}
                maxLength={120}
                aria-label={t("versionsLabelPlaceholder")}
                className="h-9 flex-1"
              />
              <Button
                type="button"
                size="sm"
                className="h-9 shrink-0"
                onClick={handleSave}
                disabled={savePending || savedAction.pending}
              >
                {savePending || savedAction.pending ? t("versionsSaving") : t("versionsSaveNow")}
              </Button>
            </div>

            {error ? (
              <p role="alert" className="shrink-0 text-xs text-destructive">
                {error}
              </p>
            ) : null}

            {snapshots.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center">
                <div className="flex size-12 items-center justify-center rounded-full bg-violet/15">
                  <History aria-hidden className="size-5 text-violet" />
                </div>
                <p className="text-sm font-medium text-foreground">{t("versionsEmptyTitle")}</p>
                <p className="mt-0.5 max-w-[260px] text-sm text-muted-foreground">
                  {t("versionsEmptyHint")}
                </p>
              </div>
            ) : (
              <ul className="flex flex-col gap-2" aria-label={t("versionsTitle")}>
                {snapshots.map((s) => (
                  <li
                    key={s.id}
                    className="flex items-center gap-2 rounded-lg border border-border bg-card/50 px-3 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {s.label || new Date(s.createdAt).toLocaleString()}
                        </span>
                        <span className="rounded-full border border-border bg-accent/50 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                          {reasonKey(s.reason)}
                        </span>
                      </div>
                      {s.label ? (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {new Date(s.createdAt).toLocaleString()}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={t("versionsRestoreAria")}
                        onClick={() => setConfirm({ kind: "restore", snapshot: s })}
                        className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <RotateCcw aria-hidden className="size-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={t("versionsDeleteAria")}
                        onClick={() => setConfirm({ kind: "delete", snapshot: s })}
                        className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
                      >
                        <Trash2 aria-hidden className="size-4" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Shared confirm for restore / delete. */}
      <Dialog
        open={confirm !== null}
        onOpenChange={(v) => {
          if (!v) setConfirm(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {confirm?.kind === "restore"
                ? t("versionsConfirmRestoreTitle")
                : t("versionsConfirmDeleteTitle")}
            </DialogTitle>
            <DialogDescription>
              {confirm?.kind === "restore"
                ? t("versionsConfirmRestoreBody")
                : t("versionsConfirmDeleteBody")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => setConfirm(null)}>
              {t("versionsCancel")}
            </Button>
            <Button
              variant={confirm?.kind === "restore" ? "default" : "destructive"}
              onClick={runConfirmed}
              disabled={savedAction.pending}
            >
              {confirm?.kind === "restore" ? t("versionsConfirmRestore") : t("versionsConfirmDelete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {toast ? <SuccessToast message={toast} onDismiss={() => setToast(null)} /> : null}
    </>
  );
}
