import { notFound } from "next/navigation";
import Link from "next/link";
import { updateSetting } from "@/server/queries";
import {
  getAllSubmissions,
  getForm,
  getFormFields,
} from "@/server/queries/forms";
import { SubmissionsTable } from "./submissions-table";

export const dynamic = "force-dynamic";

export default async function FormSubmissionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const formId = Number(id);
  if (!Number.isInteger(formId) || formId <= 0) notFound();

  const form = await getForm(formId);
  if (!form) notFound();

  const [fields, submissions] = await Promise.all([
    getFormFields(formId),
    getAllSubmissions(formId),
  ]);

  // Mark the inbox as visited (drives the unread badge on /forms).
  await updateSetting(`form_viewed_${formId}`, new Date().toISOString());

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8">
      <Link
        href={`/forms/${formId}`}
        className="mb-4 inline-block text-sm text-muted-foreground underline underline-offset-2"
        prefetch={false}
      >
        ← {form.title}
      </Link>
      <SubmissionsTable
        formId={formId}
        formTitle={form.title}
        fields={fields.map((f) => ({ id: f.id, label: f.label, type: f.type }))}
        submissions={submissions.slice(0, 500).map((s) => ({
          id: s.id,
          data: s.data,
          visitorHash: s.visitorHash,
          createdAt: s.createdAt,
        }))}
        total={submissions.length}
      />
    </div>
  );
}
