"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Trash2, FileDown } from "lucide-react";

import { deleteSubmissionsAction } from "@/server/actions/forms";

type Submission = {
  id: number;
  data: string;
  visitorHash: string | null;
  createdAt: string;
};

export function SubmissionsTable({
  formId,
  formTitle,
  fields,
  submissions,
  total,
}: {
  formId: number;
  formTitle: string;
  fields: Array<{ id: number; label: string; type: string }>;
  submissions: Submission[];
  total: number;
}) {
  const t = useTranslations("forms");
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const parseData = (raw: string): Record<string, unknown> => {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  };

  const onDeleteOne = (submissionId: number) => {
    const formData = new FormData();
    formData.set("formId", String(formId));
    formData.set("submissionId", String(submissionId));
    startTransition(async () => {
      await deleteSubmissionsAction(formData);
      router.refresh();
    });
  };

  const onClearAll = () => {
    if (!window.confirm(t("clearAllConfirm"))) return;
    const formData = new FormData();
    formData.set("formId", String(formId));
    formData.set("all", "1");
    startTransition(async () => {
      await deleteSubmissionsAction(formData);
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="min-w-0 truncate text-xl font-semibold">
          {formTitle} — {t("submissions")} ({total}
          {total > 500 ? ` · ${t("showingFirst")} 500` : ""})
        </h1>
        <div className="flex shrink-0 items-center gap-1">
          <a
            href={`/forms/${formId}/export`}
            download
            className="flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm"
          >
            <FileDown className="size-4" />
            {t("export")}
          </a>
          {submissions.length > 0 ? (
            <button
              type="button"
              onClick={onClearAll}
              disabled={pending}
              className="flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm text-destructive disabled:opacity-50"
            >
              <Trash2 className="size-4" />
              {t("clearAll")}
            </button>
          ) : null}
        </div>
      </div>

      {submissions.length === 0 ? (
        <div className="rounded-xl border border-dashed py-10 text-center text-sm text-muted-foreground">
          {t("noSubmissions")}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="px-3 py-2 text-xs font-medium">{t("submittedAt")}</th>
                {fields.map((f) => (
                  <th key={f.id} className="px-3 py-2 text-xs font-medium">
                    {f.label}
                  </th>
                ))}
                <th className="w-10 px-3 py-2" aria-label={t("delete")} />
              </tr>
            </thead>
            <tbody>
              {submissions.map((s) => {
                const data = parseData(s.data);
                return (
                  <tr key={s.id} className="border-b last:border-b-0 align-top">
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                      {new Date(s.createdAt).toLocaleString()}
                    </td>
                    {fields.map((f) => {
                      const value = data[String(f.id)];
                      const files =
                        f.type === "file" && Array.isArray(value)
                          ? (value as string[])
                          : null;
                      return (
                        <td key={f.id} className="px-3 py-2">
                          {files && files.length > 0 ? (
                            <ul className="flex flex-col gap-0.5">
                              {files.map((p) => (
                                <li key={p}>
                                  <a
                                    href={`/api/forms/files/${formId}/${p}`}
                                    className="text-xs underline underline-offset-2"
                                    download
                                  >
                                    {p.split("/").pop()}
                                  </a>
                                </li>
                              ))}
                            </ul>
                          ) : files ? (
                            <span className="text-xs text-muted-foreground">—</span>
                          ) : (
                            <span className="line-clamp-3 text-xs">
                              {value == null || value === "" ? "—" : String(value)}
                            </span>
                          )}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => onDeleteOne(s.id)}
                        disabled={pending}
                        className="rounded-md p-1.5 text-muted-foreground hover:text-destructive disabled:opacity-50"
                        title={t("delete")}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
