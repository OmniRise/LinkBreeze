"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  createShortLinkAction,
  deleteShortLinkAction,
} from "@/server/actions/short-links";
import type { ShortLinkRow } from "@/server/queries/short-links";

/**
 * Shortener admin surface (roadmap "Next"): create/list/delete short
 * links with channel labels, aggregate clicks, and per-link QR codes.
 * Client component — the form is the only stateful piece; the list rides
 * router.refresh() like every other admin surface.
 */
export function ShortLinkManager({
  links,
  channels,
  activeChannel,
}: {
  links: ShortLinkRow[];
  channels: string[];
  activeChannel: string;
}) {
  const t = useTranslations("shortenerPage");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [created, setCreated] = React.useState<{ slug: string } | null>(null);
  const [deletingId, setDeletingId] = React.useState<number | null>(null);

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData(e.currentTarget);
      const result = await createShortLinkAction(fd);
      if (result.success) {
        setCreated({ slug: result.slug });
        (e.target as HTMLFormElement).reset();
        router.refresh();
      } else {
        setError(result.error ?? t("errorToast"));
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: number) => {
    setDeletingId(id);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("id", String(id));
      const result = await deleteShortLinkAction(fd);
      if (result.success) router.refresh();
      else setError(result.error ?? t("errorToast"));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">{t("title")}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">{t("description")}</p>
        </div>
      </div>

      <form
        onSubmit={submit}
        className="grid gap-3 rounded-xl border border-border p-4 sm:grid-cols-2"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("slugLabel")}</span>
          <input
            name="slug"
            required
            maxLength={64}
            placeholder={t("slugPlaceholder")}
            className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-violet focus-visible:ring-2 focus-visible:ring-violet/20"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("urlLabel")}</span>
          <input
            name="url"
            required
            type="url"
            placeholder="https://example.com/landing"
            className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-violet focus-visible:ring-2 focus-visible:ring-violet/20"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("titleLabel")}</span>
          <input
            name="title"
            maxLength={120}
            className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-violet focus-visible:ring-2 focus-visible:ring-violet/20"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("channelLabel")}</span>
          <input
            name="channel"
            maxLength={60}
            list="channel-options"
            placeholder={t("channelPlaceholder")}
            className="h-9 rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-violet focus-visible:ring-2 focus-visible:ring-violet/20"
          />
          <datalist id="channel-options">
            {channels.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
        <div className="flex items-center gap-3 sm:col-span-2">
          <Button type="submit" disabled={busy}>
            {busy ? tCommon("saving") : t("create")}
          </Button>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {created ? (
            <p className="text-xs text-muted-foreground">
              {t("createdHint", { slug: created.slug })}
            </p>
          ) : null}
        </div>
      </form>

      {channels.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => router.push("/shortener")}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
              activeChannel === ""
                ? "border-violet-bright/60 bg-violet/15 text-foreground"
                : "border-border bg-accent/50 text-muted-foreground hover:text-foreground"
            }`}
          >
            {t("allChannels")}
          </button>
          {channels.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => router.push(`/shortener?channel=${encodeURIComponent(c)}`)}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                activeChannel === c
                  ? "border-violet-bright/60 bg-violet/15 text-foreground"
                  : "border-border bg-accent/50 text-muted-foreground hover:text-foreground"
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      ) : null}

      {links.length === 0 ? (
        <p className="rounded-xl border border-border px-4 py-8 text-center text-sm text-muted-foreground">
          {t("empty")}
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border">
          {links.map((link) => (
            <div
              key={link.id}
              className="flex flex-col gap-2 border-b border-border/60 p-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
                    /s/{link.slug}
                  </code>
                  {link.channel ? (
                    <span className="rounded-full bg-violet/15 px-2 py-0.5 text-[10px] font-medium text-foreground">
                      {link.channel}
                    </span>
                  ) : null}
                  {link.title ? (
                    <span className="text-xs text-muted-foreground">{link.title}</span>
                  ) : null}
                </div>
                <p className="mt-1 truncate text-xs text-muted-foreground">{link.url}</p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="text-xs tabular-nums text-muted-foreground">
                  {link.clicksCount} {t("clicks")}
                </span>
                <a
                  href={`/api/qr?data=short&slug=${encodeURIComponent(link.slug)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-violet hover:underline"
                >
                  {t("qr")}
                </a>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  disabled={deletingId === link.id}
                  onClick={() => void remove(link.id)}
                >
                  {tCommon("delete")}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
