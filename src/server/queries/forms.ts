import "server-only";

import { db } from "@/db";
import { blocks, formFields, formSubmissions, forms } from "@/db/schema";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

export type FormRow = typeof forms.$inferSelect;
export type FormFieldRow = typeof formFields.$inferSelect;
export type FormSubmissionRow = typeof formSubmissions.$inferSelect;

// ─── Form placement blocks (block system foundation, 0061) ──────────────────
// Blocks own the FLOW POSITION of a form (section, order, zone); the forms
// tables stay canonical for the form engine (fields, submissions, content).
// Every builder write below dual-writes the forms columns AND its placement
// block, so block views and the forms table can never drift. The block↔form
// association is content_json.formId — block ids are synthetic (above the
// links id range since the backfill).

const FORM_BLOCK_TYPES = ["intake_form", "subscribe_form"];

function formBlockFilter(formId: number) {
  return and(
    inArray(blocks.type, [...FORM_BLOCK_TYPES]),
    sql`json_extract(${blocks.contentJson}, '$.formId') = ${formId}`,
  );
}

function formBlockValues(form: FormRow): typeof blocks.$inferInsert {
  return {
    pageId: form.pageId,
    type: form.kind === "subscribe" ? "subscribe_form" : "intake_form",
    contentJson: JSON.stringify({ formId: form.id, kind: form.kind }),
    sectionId: form.sectionId ?? null,
    orderIndex: form.orderIndex,
    zone: form.placement === "footer" ? "footer" : "flow",
    isActive: true,
  };
}

// ─── Builder reads ───────────────────────────────────────────────────────────

export async function getFormsForPage(pageId: number): Promise<FormRow[]> {
  return db
    .select()
    .from(forms)
    .where(eq(forms.pageId, pageId))
    .orderBy(asc(forms.orderIndex), asc(forms.id));
}

export async function getForm(id: number): Promise<FormRow | null> {
  const rows = await db.select().from(forms).where(eq(forms.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function getFormFields(formId: number): Promise<FormFieldRow[]> {
  return db
    .select()
    .from(formFields)
    .where(eq(formFields.formId, formId))
    .orderBy(asc(formFields.orderIndex), asc(formFields.id));
}

/** Forms + their fields in one call (public page render path). */
export async function getFormsForPageWithFields(
  pageId: number,
): Promise<Array<{ form: FormRow; fields: FormFieldRow[] }>> {
  const pageForms = await getFormsForPage(pageId);
  if (pageForms.length === 0) return [];
  const ids = pageForms.map((f) => f.id);
  const allFields = await db
    .select()
    .from(formFields)
    .where(inArray(formFields.formId, ids))
    .orderBy(asc(formFields.orderIndex), asc(formFields.id));
  return pageForms.map((form) => ({
    form,
    fields: allFields.filter((f) => f.formId === form.id),
  }));
}

/** Next order_index for a form appended to a page/section slot. */
export async function nextFormOrderIndex(
  pageId: number,
  sectionId: number | null,
): Promise<number> {
  const rows = await db
    .select({ max: sql<number>`COALESCE(MAX(${forms.orderIndex}), -1)` })
    .from(forms)
    .where(
      sectionId === null
        ? and(eq(forms.pageId, pageId), sql`${forms.sectionId} IS NULL`)
        : and(eq(forms.pageId, pageId), eq(forms.sectionId, sectionId)),
    );
  return (rows[0]?.max ?? -1) + 1;
}

// ─── Builder writes ──────────────────────────────────────────────────────────

export interface CreateFormInput {
  pageId: number;
  title: string;
  description?: string | null;
  submitLabel?: string | null;
  successMessage?: string | null;
  sectionId?: number | null;
  orderIndex?: number;
  /** 'flow' (default) = between cards; 'footer' = footer zone. */
  placement?: "flow" | "footer";
  /** Footer rendering: 'popup' (default) | 'inline'. */
  displayMode?: "popup" | "inline";
}

export async function createForm(input: CreateFormInput): Promise<FormRow> {
  const orderIndex =
    input.orderIndex ?? (await nextFormOrderIndex(input.pageId, input.sectionId ?? null));
  const rows = await db
    .insert(forms)
    .values({
      pageId: input.pageId,
      title: input.title,
      description: input.description ?? null,
      submitLabel: input.submitLabel ?? null,
      successMessage: input.successMessage ?? null,
      sectionId: input.sectionId ?? null,
      orderIndex,
      placement: input.placement ?? "flow",
      displayMode: input.displayMode ?? "popup",
    })
    .returning();
  const created = rows[0];
  if (created) await db.insert(blocks).values(formBlockValues(created));
  return created;
}

export async function updateForm(
  id: number,
  patch: Partial<
    Pick<
      FormRow,
      | "title"
      | "description"
      | "submitLabel"
      | "successMessage"
      | "autoPruneDays"
      | "placement"
      | "displayMode"
      | "updatedAt"
    >
  >,
): Promise<void> {
  await db
    .update(forms)
    .set({ ...patch, updatedAt: sql`datetime('now')` })
    .where(eq(forms.id, id));
  // Placement moves the form between flow and footer: mirror the zone on the
  // placement block (title/description live on the forms row, not the block).
  if (patch.placement !== undefined) {
    await db
      .update(blocks)
      .set({ zone: patch.placement === "footer" ? "footer" : "flow" })
      .where(formBlockFilter(id));
  }
}

export async function updateFormPosition(
  id: number,
  sectionId: number | null,
  orderIndex: number,
): Promise<void> {
  await db.update(forms).set({ sectionId, orderIndex }).where(eq(forms.id, id));
  await db
    .update(blocks)
    .set({ sectionId, orderIndex })
    .where(formBlockFilter(id));
}

export async function deleteForm(id: number): Promise<void> {
  await db.delete(blocks).where(formBlockFilter(id));
  await db.delete(forms).where(eq(forms.id, id));
}

/**
 * #125 unread badge: submissions newer than the operator's last submissions-
 * page visit (settings KV `form_viewed_<id>`). No visit recorded yet = every
 * submission counts as unread.
 */
export async function getUnreadSubmissionCount(
  formId: number,
  viewedIso: string | null,
): Promise<number> {
  const rows = viewedIso
    ? await db
        .select({ id: formSubmissions.id })
        .from(formSubmissions)
        .where(
          and(
            eq(formSubmissions.formId, formId),
            sql`${formSubmissions.createdAt} > ${viewedIso}`,
          ),
        )
    : await db
        .select({ id: formSubmissions.id })
        .from(formSubmissions)
        .where(eq(formSubmissions.formId, formId));
  return rows.length;
}

/**
 * #125 duplicate: copies the form (title + " (copy)", same placement/mode,
 * same section, next free slot) and its whole field list. Returns the new row.
 */
export async function duplicateForm(id: number): Promise<FormRow | null> {
  const source = await getForm(id);
  if (!source) return null;
  const fields = await getFormFields(id);

  const orderIndex = await nextFormOrderIndex(source.pageId, source.sectionId);
  const rows = await db
    .insert(forms)
    .values({
      pageId: source.pageId,
      title: `${source.title} (copy)`.slice(0, 120),
      description: source.description,
      submitLabel: source.submitLabel,
      successMessage: source.successMessage,
      sectionId: source.sectionId,
      orderIndex,
      placement: source.placement,
      displayMode: source.displayMode,
      kind: source.kind,
      autoPruneDays: source.autoPruneDays,
    })
    .returning();
  const copy = rows[0];
  if (!copy) return null;
  await db.insert(blocks).values(formBlockValues(copy));

  if (fields.length > 0) {
    setFormFields(
      copy.id,
      fields.map((f) => ({
        type: f.type,
        label: f.label,
        placeholder: f.placeholder,
        helpText: f.helpText,
        required: !!f.required,
        options: f.options ? (JSON.parse(f.options) as string[]) : null,
        maxLength: f.maxLength,
        fileConfig: f.fileConfig
          ? (JSON.parse(f.fileConfig) as { accept: string[]; maxSizeMb: number })
          : null,
        subscribeOptin: !!f.subscribeOptin,
      })),
    );
  }
  return copy;
}

export interface FieldInsert {
  type: string;
  label: string;
  placeholder?: string | null;
  helpText?: string | null;
  required?: boolean;
  options?: string[] | null;
  maxLength?: number | null;
  fileConfig?: { accept: string[]; maxSizeMb: number } | null;
  /** #125 email fields only: submission upserts into the subscribers table. */
  subscribeOptin?: boolean;
}

/**
 * Replace the form's whole field list in ONE transaction (the builder edits
 * the list as a unit). order_index = array position.
 */
export async function setFormFields(formId: number, fields: FieldInsert[]): Promise<void> {
  // better-sqlite3 driver: the transaction callback must be SYNC (.run()),
  // an async callback makes drizzle throw "cannot return a promise".
  db.transaction((tx) => {
    tx.delete(formFields).where(eq(formFields.formId, formId)).run();
    if (fields.length > 0) {
      tx.insert(formFields)
        .values(
          fields.map((f, i) => ({
            formId,
            type: f.type,
            label: f.label,
            placeholder: f.placeholder ?? null,
            helpText: f.helpText ?? null,
            required: f.required ?? false,
            options: f.options ? JSON.stringify(f.options) : null,
            maxLength: f.maxLength ?? null,
            fileConfig: f.fileConfig ? JSON.stringify(f.fileConfig) : null,
            subscribeOptin: f.type === "email" ? (f.subscribeOptin ?? false) : false,
            orderIndex: i,
          })),
        )
        .run();
    }
  });
}

// ─── Submissions ─────────────────────────────────────────────────────────────

export async function insertSubmission(
  formId: number,
  data: Record<string, string | string[] | null>,
  visitorHash: string | null,
): Promise<number> {
  const rows = await db
    .insert(formSubmissions)
    .values({ formId, data: JSON.stringify(data), visitorHash })
    .returning({ id: formSubmissions.id });
  return rows[0].id;
}

export async function getSubmissionCount(formId: number): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(formSubmissions)
    .where(eq(formSubmissions.formId, formId));
  return Number(rows[0]?.count ?? 0);
}

export async function getSubmissions(
  formId: number,
  limit = 50,
  offset = 0,
): Promise<FormSubmissionRow[]> {
  return db
    .select()
    .from(formSubmissions)
    .where(eq(formSubmissions.formId, formId))
    .orderBy(sql`${formSubmissions.id} DESC`)
    .limit(limit)
    .offset(offset);
}

/** Full set for CSV export (unpaginated). */
export async function getAllSubmissions(formId: number): Promise<FormSubmissionRow[]> {
  return db
    .select()
    .from(formSubmissions)
    .where(eq(formSubmissions.formId, formId))
    .orderBy(sql`${formSubmissions.id} DESC`);
}

export async function getSubmission(
  id: number,
): Promise<FormSubmissionRow | null> {
  const rows = await db
    .select()
    .from(formSubmissions)
    .where(eq(formSubmissions.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function deleteSubmission(id: number): Promise<void> {
  await db.delete(formSubmissions).where(eq(formSubmissions.id, id));
}

export async function deleteAllSubmissions(formId: number): Promise<number> {
  const removed = await db
    .delete(formSubmissions)
    .where(eq(formSubmissions.formId, formId))
    .returning({ id: formSubmissions.id });
  return removed.length;
}

/**
 * Auto-prune: delete submissions of forms whose auto_prune_days is set and
 * whose rows are older than the window. Returns the removed submission ids so
 * the caller can clean their upload directories off disk. Cheap no-op when
 * every form keeps the default (NULL).
 */
export async function pruneExpiredSubmissions(): Promise<
  Array<Pick<FormSubmissionRow, "id" | "data">>
> {
  const expired = await db
    .select({ id: formSubmissions.id, data: formSubmissions.data })
    .from(formSubmissions)
    .innerJoin(forms, eq(formSubmissions.formId, forms.id))
    .where(
      and(
        sql`${forms.autoPruneDays} IS NOT NULL`,
        sql`${formSubmissions.createdAt} < datetime('now', '-' || ${forms.autoPruneDays} || ' days')`,
      ),
    );
  if (expired.length === 0) return [];
  const ids = expired.map((r) => r.id);
  await db.delete(formSubmissions).where(inArray(formSubmissions.id, ids));
  return expired;
}
