import { notFound } from "next/navigation";
import Link from "next/link";
import {
  getForm,
  getFormFields,
  getSubmissionCount,
} from "@/server/queries/forms";
import { getSectionsByPage } from "@/server/queries";
import { FormBuilder } from "./form-builder";

export const dynamic = "force-dynamic";

export default async function FormBuilderPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const formId = Number(id);
  if (!Number.isInteger(formId) || formId <= 0) notFound();

  const form = await getForm(formId);
  if (!form) notFound();

  const [fields, sections, submissionCount] = await Promise.all([
    getFormFields(formId),
    getSectionsByPage(form.pageId),
    getSubmissionCount(formId),
  ]);

  const parsedFields = fields.map((f) => ({
    id: f.id,
    type: f.type,
    label: f.label,
    placeholder: f.placeholder,
    helpText: f.helpText,
    required: !!f.required,
    subscribeOptin: !!f.subscribeOptin,
    options: f.options ? (JSON.parse(f.options) as string[]) : null,
    maxLength: f.maxLength,
    fileConfig: f.fileConfig
      ? (JSON.parse(f.fileConfig) as { accept: string[]; maxSizeMb: number })
      : null,
  }));

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <Link
        href="/forms"
        className="mb-4 inline-block text-sm text-muted-foreground underline underline-offset-2"
        prefetch={false}
      >
        ← /forms
      </Link>
      <FormBuilder
        form={{
          id: form.id,
          title: form.title,
          description: form.description,
          submitLabel: form.submitLabel,
          successMessage: form.successMessage,
          sectionId: form.sectionId,
          autoPruneDays: form.autoPruneDays,
          placement: form.placement,
          displayMode: form.displayMode,
        }}
        fields={parsedFields.map((f) => ({ ...f, subscribeOptin: !!f.subscribeOptin }))}
        sections={sections.map((s) => ({ id: s.id, title: s.title }))}
        submissionCount={submissionCount}
      />
    </div>
  );
}
