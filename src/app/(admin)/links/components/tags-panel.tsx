"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Tag, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_LINK,
  normalizeTags,
} from "@/lib/link-tags";

/**
 * Free-form tag editor inside the link dialog (v1.7 wave 1).
 *
 * Tags are typed inline (Enter or comma commits); a tag is created on first
 * use and is instance-wide across all pages — there is NO managed tag list,
 * no colors, and no tag admin surface. The canonical list rides the dialog's
 * FormData through a single hidden `tags` input (JSON array): the server
 * action treats it as TRI-STATE (present = replace the link's tag set, empty
 * array = clear all), so the input stays MOUNTED for every non-divider link.
 */
export function TagsPanel({ initialTags }: { initialTags: string[] }) {
  const t = useTranslations("linksPage");
  const [tags, setTags] = React.useState<string[]>(() =>
    normalizeTags(initialTags),
  );
  const [draft, setDraft] = React.useState("");
  const [capNote, setCapNote] = React.useState(false);

  const commitDraft = (raw: string) => {
    const candidates = raw.split(",");
    const merged = normalizeTags([...tags, ...candidates]);
    if (merged.length < tags.length + candidates.filter((c) => c.trim()).length) {
      // Something was dropped: a duplicate or the per-link cap. Only the cap
      // is worth telling the operator about (a duplicate is self-evident).
      setCapNote(merged.length >= MAX_TAGS_PER_LINK && raw.trim().length > 0);
    } else {
      setCapNote(false);
    }
    setTags(merged);
    setDraft("");
  };

  const removeTag = (tag: string) => {
    setTags((prev) => prev.filter((t2) => t2 !== tag));
    setCapNote(false);
  };

  return (
    <div className="rounded-xl border border-border">
      <div className="flex items-center justify-between gap-2 rounded-t-xl bg-accent/50 px-3.5 py-2.5">
        <span className="flex items-center gap-2 text-sm font-medium">
          <Tag aria-hidden className="size-4 text-muted-foreground" />
          {t("tagsTitle")}
        </span>
      </div>
      <div className="flex flex-col gap-2.5 border-t border-border px-3.5 py-3.5">
        <p className="text-xs text-muted-foreground">{t("tagsHint")}</p>
        {tags.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-accent/50 py-1 pl-2.5 pr-1.5 text-xs font-medium"
              >
                {tag}
                <button
                  type="button"
                  onClick={() => removeTag(tag)}
                  aria-label={t("tagsRemoveAria", { tag })}
                  className="flex size-4 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <X aria-hidden className="size-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter and comma commit the draft; Enter must NOT bubble into
            // the dialog form's native submit.
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              commitDraft(draft);
            }
          }}
          onBlur={() => {
            if (draft.trim()) commitDraft(draft);
          }}
          maxLength={MAX_TAG_LENGTH + 120}
          placeholder={t("tagsPlaceholder")}
          aria-label={t("tagsTitle")}
        />
        {capNote ? (
          <p role="alert" className="text-xs text-amber-600">
            {t("tagsCapReached", { count: MAX_TAGS_PER_LINK })}
          </p>
        ) : null}
        {/* Tri-state carrier: always present while the panel is mounted —
            present = write the (possibly empty) tag set on save. */}
        <input type="hidden" name="tags" value={JSON.stringify(tags)} />
      </div>
    </div>
  );
}
