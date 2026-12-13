"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { z } from "zod";

import { getSession } from "@/lib/auth";
import { demoGuard } from "@/lib/demo-guard";
import { getVisitorHash } from "@/lib/visitor";
import { rateLimit } from "@/lib/rate-limit";
import {
  normalizeFileConfig,
  validateSubmission,
  FORM_FIELD_TYPES,
  type FormFieldDef,
} from "@/lib/forms/validate";
import { removeSubmissionFiles, saveSubmissionFiles } from "@/lib/forms/files";
import { recordAudit } from "@/server/audit";
import {
  createForm as createFormRow,
  deleteAllSubmissions,
  deleteForm as deleteFormRow,
  deleteSubmission,
  getAllSubmissions,
  getForm,
  getFormFields,
  getSubmission,
  getSubmissionCount,
  insertSubmission,
  pruneExpiredSubmissions,
  duplicateForm,
  setFormFields,
  updateForm,
  updateFormPosition,
} from "@/server/queries/forms";
import { getPageById, getCapabilitiesForUser, addSubscriber } from "@/server/queries";
import { canEditPage } from "@/lib/ownership";
import {
  type ActionResult,
  forbiddenError,
  unauthorizedError,
  notFoundError,
  validationError,
} from "@/lib/errors";

// ─── Page-ownership gate (links.ts pattern, form-bound) ─────────────────────

async function assertFormPageAccess(
  session: { userId: number; role?: string },
  opts: { pageId?: number; formId?: number },
): Promise<ActionResult | null> {
  let pageId = opts.pageId;
  if (pageId == null && opts.formId != null) {
    const form = await getForm(opts.formId);
    if (!form) return notFoundError("Form not found");
    pageId = form.pageId;
  }
  if (pageId == null) {
    const { getDefaultPage } = await import("@/server/queries");
    pageId = (await getDefaultPage()).id;
  }
  const page = await getPageById(pageId);
  if (!page) return notFoundError("Page not found");
  const { caps } = await getCapabilitiesForUser(session.userId);
  if (!canEditPage(caps, session, page)) {
    return forbiddenError("You do not have access to this page");
  }
  return null;
}

async function requireSession() {
  const session = await getSession();
  if (!session) return { session: null, error: unauthorizedError() };
  return { session, error: null };
}

// ─── Builder zod schemas ─────────────────────────────────────────────────────

const FORM_TYPES = FORM_FIELD_TYPES;

const fieldSchema = z.object({
  type: z.enum(FORM_TYPES),
  label: z.string().min(1).max(200),
  placeholder: z.string().max(200).nullish(),
  helpText: z.string().max(300).nullish(),
  required: z.boolean().default(false),
  options: z.array(z.string().min(1).max(200)).max(50).nullish(),
  maxLength: z.number().int().min(1).max(5000).nullish(),
  /** #125 email fields only: filled emails also join the subscriber list. */
  subscribeOptin: z.boolean().optional(),
  fileConfig: z
    .object({
      accept: z.array(z.string().min(1).max(10)).min(1).max(20),
      maxSizeMb: z.number().min(0.1).max(25),
    })
    .nullish(),
});

const fieldsPayloadSchema = z.object({
  formId: z.number().int().positive(),
  fields: z.array(fieldSchema).max(30),
});

const formMetaSchema = z.object({
  formId: z.number().int().positive().optional(),
  pageId: z.number().int().positive().optional(),
  title: z.string().min(1).max(120),
  description: z.string().max(500).nullish(),
  submitLabel: z.string().max(60).nullish(),
  successMessage: z.string().max(500).nullish(),
  sectionId: z.number().int().positive().nullish(),
  autoPruneDays: z.number().int().min(1).max(3650).nullish(),
  /** #125: 'flow' = between cards (bar + popup); 'footer' = footer zone. */
  placement: z.enum(["flow", "footer"]).default("flow"),
  /** Footer rendering choice; ignored while placement = 'flow'. */
  displayMode: z.enum(["popup", "inline"]).default("popup"),
});

/** Parse + normalize a builder field into its DB insert shape (pure). */
function normalizeField(
  parsed: z.infer<typeof fieldSchema>,
): Parameters<typeof setFormFields>[1][number] {
  const fileConfig =
    parsed.type === "file" ? normalizeFileConfig(parsed.fileConfig) : null;
  return {
    type: parsed.type,
    label: parsed.label,
    placeholder: parsed.placeholder ?? null,
    helpText: parsed.helpText ?? null,
    required: parsed.required,
    options:
      parsed.type === "dropdown" || parsed.type === "radio" || parsed.type === "checkboxes"
        ? (parsed.options ?? [])
        : null,
    maxLength:
      parsed.type === "text" || parsed.type === "textarea" ? (parsed.maxLength ?? null) : null,
    fileConfig: parsed.type === "file" ? fileConfig : null,
    subscribeOptin: parsed.type === "email" ? (parsed.subscribeOptin ?? false) : undefined,
  };
}

// ─── Builder actions ─────────────────────────────────────────────────────────

export async function createFormAction(
  formData: FormData,
): Promise<ActionResult<{ id: number }>> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const { session, error } = await requireSession();
  if (error) return error;

  const parsed = formMetaSchema.safeParse({
    pageId: Number(formData.get("pageId")) || undefined,
    title: formData.get("title"),
    description: formData.get("description") || null,
    submitLabel: formData.get("submitLabel") || null,
    successMessage: formData.get("successMessage") || null,
    sectionId: formData.get("sectionId") ? Number(formData.get("sectionId")) : null,
    placement: formData.get("placement") === "footer" ? "footer" : "flow",
    displayMode: formData.get("displayMode") === "inline" ? "inline" : "popup",
  });
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? "Invalid form");
  }
  const gate = await assertFormPageAccess(session, { pageId: parsed.data.pageId });
  if (gate) return gate as ActionResult<{ id: number }>;

  const created = await createFormRow({
    pageId: parsed.data.pageId!,
    title: parsed.data.title,
    description: parsed.data.description ?? null,
    submitLabel: parsed.data.submitLabel ?? null,
    successMessage: parsed.data.successMessage ?? null,
    sectionId: parsed.data.sectionId ?? null,
    placement: parsed.data.placement,
    displayMode: parsed.data.displayMode,
  });
  await recordAudit("form.created", `form:${created.id}`, {
    pageId: created.pageId,
    title: created.title,
  });
  revalidatePath("/forms");
  revalidatePath("/links");
  return { success: true, id: created.id } as ActionResult<{ id: number }>;
}

export async function updateFormAction(
  formData: FormData,
): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const { session, error } = await requireSession();
  if (error) return error;

  const parsed = formMetaSchema.safeParse({
    formId: Number(formData.get("formId")) || undefined,
    title: formData.get("title"),
    description: formData.get("description") || null,
    submitLabel: formData.get("submitLabel") || null,
    successMessage: formData.get("successMessage") || null,
    autoPruneDays: formData.get("autoPruneDays")
      ? Number(formData.get("autoPruneDays"))
      : null,
    placement: formData.get("placement") === "footer" ? "footer" : "flow",
    displayMode: formData.get("displayMode") === "inline" ? "inline" : "popup",
  });
  if (!parsed.success || !parsed.data.formId) {
    return validationError("Invalid form");
  }
  const gate = await assertFormPageAccess(session, { formId: parsed.data.formId });
  if (gate) return gate;

  await updateForm(parsed.data.formId, {
    title: parsed.data.title,
    description: parsed.data.description ?? null,
    submitLabel: parsed.data.submitLabel ?? null,
    successMessage: parsed.data.successMessage ?? null,
    autoPruneDays: parsed.data.autoPruneDays ?? null,
    placement: parsed.data.placement,
    displayMode: parsed.data.displayMode,
  });
  await recordAudit("form.updated", `form:${parsed.data.formId}`, {
    title: parsed.data.title,
  });
  revalidatePath("/forms");
  revalidatePath("/links");
  return { success: true };
}

/**
 * Replace a form's whole field list (the builder edits the list as a unit).
 * The payload arrives as a JSON string in the "fields" input.
 */
export async function setFormFieldsAction(
  formData: FormData,
): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const { session, error } = await requireSession();
  if (error) return error;

  let rawFields: unknown;
  try {
    rawFields = JSON.parse(String(formData.get("fields") ?? "[]"));
  } catch {
    return validationError("Invalid fields payload");
  }
  const parsed = fieldsPayloadSchema.safeParse({
    formId: Number(formData.get("formId")),
    fields: rawFields,
  });
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? "Invalid fields");
  }

  const gate = await assertFormPageAccess(session, { formId: parsed.data.formId });
  if (gate) return gate;

  // File fields must carry a usable file config; fileConfig normalization
  // returns null for junk, so reject instead of silently stripping.
  for (const f of parsed.data.fields) {
    if (f.type === "file" && !normalizeFileConfig(f.fileConfig)) {
      return validationError(`${f.label}: file fields need an accept list and a size limit.`);
    }
  }

  await setFormFields(
    parsed.data.formId,
    parsed.data.fields.map(normalizeField),
  );
  await recordAudit("form.fields_updated", `form:${parsed.data.formId}`, {
    count: parsed.data.fields.length,
  });
  revalidatePath("/forms");
  revalidatePath("/links");
  return { success: true };
}

/**
 * Reposition a form in the page flow (links-admin drag). Called per drop:
 * the moved form takes the drop-target's orderIndex (the public merge sorts
 * links before forms on ties, so the form lands right after that link).
 */
export async function setFormPositionAction(
  formData: FormData,
): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const { session, error } = await requireSession();
  if (error) return error;

  const formId = Number(formData.get("formId"));
  if (!Number.isInteger(formId) || formId <= 0) return validationError("Invalid form");
  const rawSection = formData.get("sectionId");
  const sectionId = rawSection === null || rawSection === "" ? null : Number(rawSection);
  if (sectionId !== null && (!Number.isInteger(sectionId) || sectionId <= 0)) {
    return validationError("Invalid section");
  }
  const orderIndex = Number(formData.get("orderIndex"));
  if (!Number.isInteger(orderIndex) || orderIndex < 0) {
    return validationError("Invalid position");
  }

  const gate = await assertFormPageAccess(session, { formId });
  if (gate) return gate;

  await updateFormPosition(formId, sectionId, orderIndex);
  revalidatePath("/links");
  revalidatePath("/forms");
  return { success: true };
}

/**
 * #125 duplicate: deep-copies a form (meta + field list) into the next free
 * flow slot. Returns the new form id for navigation/refresh.
 */
export async function duplicateFormAction(
  formData: FormData,
): Promise<ActionResult<{ id: number }>> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const { session, error } = await requireSession();
  if (error) return error;

  const formId = Number(formData.get("formId"));
  if (!Number.isInteger(formId) || formId <= 0) return validationError("Invalid form");
  const gate = await assertFormPageAccess(session, { formId });
  if (gate) return gate as ActionResult<{ id: number }>;

  const copy = await duplicateForm(formId);
  if (!copy) return notFoundError("Form not found");
  await recordAudit("form.created", `form:${copy.id}`, {
    duplicatedFrom: formId,
    title: copy.title,
  });
  revalidatePath("/forms");
  revalidatePath("/links");
  return { success: true, id: copy.id } as ActionResult<{ id: number }>;
}

export async function deleteFormAction(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const { session, error } = await requireSession();
  if (error) return error;

  const formId = Number(formData.get("formId"));
  if (!Number.isInteger(formId) || formId <= 0) return validationError("Invalid form");
  const gate = await assertFormPageAccess(session, { formId });
  if (gate) return gate;

  // Disk cleanup for every submission's uploaded files before the rows go.
  const submissions = await getAllSubmissions(formId);
  for (const s of submissions) {
    await removeSubmissionFiles(s.data);
  }
  await deleteFormRow(formId);
  await recordAudit("form.deleted", `form:${formId}`);
  revalidatePath("/forms");
  revalidatePath("/links");
  return { success: true };
}

export async function deleteSubmissionsAction(
  formData: FormData,
): Promise<ActionResult<{ removed: number }>> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const { session, error } = await requireSession();
  if (error) return error;

  const formId = Number(formData.get("formId"));
  if (!Number.isInteger(formId) || formId <= 0) return validationError("Invalid form");
  const gate = await assertFormPageAccess(session, { formId });
  if (gate) return gate as ActionResult<{ removed: number }>;

  const all = String(formData.get("all")) === "1";
  let removed = 0;
  if (all) {
    const submissions = await getAllSubmissions(formId);
    for (const s of submissions) {
      await removeSubmissionFiles(s.data);
    }
    removed = await deleteAllSubmissions(formId);
  } else {
    const id = Number(formData.get("submissionId"));
    if (!Number.isInteger(id) || id <= 0) return validationError("Invalid submission");
    const row = await getSubmission(id);
    if (!row || row.formId !== formId) return notFoundError("Submission not found");
    await removeSubmissionFiles(row.data);
    await deleteSubmission(id);
    removed = 1;
  }
  await recordAudit(
    all ? "form.submissions_cleared" : "form.submission_deleted",
    `form:${formId}`,
    { removed },
  );
  revalidatePath("/forms");
  return { success: true, removed } as ActionResult<{ removed: number }>;
}

// ─── Public submission action (no-JS POST path) ──────────────────────────────

/**
 * The ONLY public write path for intake forms. Called from the rendered
 * <form action={...}> on the public page — must work with JavaScript
 * disabled. Honeypot + time-trap pretend success for bots; real traffic is
 * rate-limited, fully server-validated, stored, and emits the reserved
 * form_submission notification event.
 */
export async function submitFormAction(formData: FormData): Promise<void> {
  const formId = Number(formData.get("formId"));
  // Resolve the owning page first so redirects always have a target even
  // when the formId is junk.
  const form = Number.isInteger(formId) && formId > 0 ? await getForm(formId) : null;
  if (!form) {
    redirect("/");
  }
  const page = await getPageById(form.pageId);
  const backBase = `/${page?.slug ?? ""}`;
  const successUrl = `${backBase}?fs=${form.id}`;

  // Honeypot: hidden "website" field. Anything typed here is a bot — pretend
  // success and walk away without storing or notifying.
  const honeypot = formData.get("website");
  if (typeof honeypot === "string" && honeypot.trim() !== "") {
    redirect(successUrl);
  }
  // Time-trap: submissions faster than 2s after render are bots.
  const startedAt = Number(formData.get("ts"));
  if (!Number.isFinite(startedAt) || Date.now() - startedAt < 2000) {
    redirect(successUrl);
  }

  // Rate limits: 5/minute and 20/hour per IP.
  const h = await headers();
  const ip =
    (h.get("x-forwarded-for")?.split(",")[0] || "").trim() ||
    (h.get("x-real-ip") || "").toString() ||
    "0.0.0.0";
  const userAgent = h.get("user-agent") ?? "";
  if (!rateLimit(`form:s:${ip}`, 5, 60_000).ok) {
    redirect(`${backBase}?ferr=${encodeURIComponent("Too many submissions, try again later.")}`);
  }
  if (!rateLimit(`form:h:${ip}`, 20, 3_600_000).ok) {
    redirect(`${backBase}?ferr=${encodeURIComponent("Too many submissions, try again later.")}`);
  }

  const fields = await getFormFields(form.id);
  const defs: FormFieldDef[] = fields.map((f) => ({
    id: f.id,
    type: f.type as FormFieldDef["type"],
    label: f.label,
    required: !!f.required,
    options: f.options ? (JSON.parse(f.options) as string[]) : undefined,
    maxLength: f.maxLength,
    fileConfig: f.fileConfig ? (JSON.parse(f.fileConfig) as NonNullable<FormFieldDef["fileConfig"]>) : undefined,
    subscribeOptin:
      f.type === "email" && f.subscribeOptin ? true : undefined,
  }));

  // Scalar answers straight from the FormData (objects can't exist there).
  const input: Record<string, unknown> = {};
  for (const def of defs) {
    if (def.type === "file") continue;
    const values = formData.getAll(String(def.id)).filter((v) => typeof v === "string");
    input[String(def.id)] = values.length > 1 ? values : (values[0] ?? "");
  }

  // File uploads: validate against the field config, persist, inject paths.
  for (const def of defs) {
    if (def.type !== "file" || !def.fileConfig) continue;
    // Duck-type file entries: FormData parts with a filename arrive as
    // File/Blob-like objects, but cross-realm instanceof checks are unreliable
    // inside the server-action runtime — anything with arrayBuffer() counts.
    const files = formData
      .getAll(`f_${def.id}`)
      .filter(
        (v): v is File =>
          typeof v === "object" &&
          v !== null &&
          typeof (v as File).arrayBuffer === "function",
      );
    const saved = await saveSubmissionFiles(def, files);
    if ("error" in saved) {
      redirect(
        `${backBase}?ferr=${encodeURIComponent(`\`${def.label}\`: ${saved.error}`)}`,
      );
    }
    if (saved.paths.length > 0) input[String(def.id)] = saved.paths;
    else if (def.required) input[String(def.id)] = "";
  }

  const { values, errors } = validateSubmission(defs, input);
  if (Object.keys(errors).length > 0) {
    redirect(
      `${backBase}?ferr=${encodeURIComponent(
        Object.values(errors).slice(0, 3).join(" "),
      )}`,
    );
  }

  const visitorHash = getVisitorHash(ip, userAgent);

  // #125 email opt-in: filled opt-in email fields join the subscriber list.
  // Duplicates are swallowed — the list dedupes exactly like public subscribe.
  // The form is recorded as the signup's source ("Title (#id)") and the form
  // description (the consent line) rides along as consent evidence.
  // v1 parity: subscribe-kind forms must carry the consent checkbox — a
  // spoofed or checkbox-less POST still records the submission but is NOT
  // added to the subscriber list (explicit opt-in is the point of capture).
  const consentGiven = form.kind === "subscribe" ? formData.get("consent") === "on" : true;
  for (const def of defs) {
    if (def.type !== "email" || !def.subscribeOptin) continue;
    const email = values[String(def.id)];
    if (typeof email !== "string" || !email) continue;
    if (!consentGiven) continue;
    try {
      await addSubscriber(
        email,
        form.description ?? undefined,
        `${form.title} (#${form.id})`,
      );
    } catch {
      // unique constraint → already subscribed
    }
  }

  const submissionId = await insertSubmission(form.id, values, visitorHash);

  // Notify: immediate per-submission + milestone, both resolved per config
  // inside the emit pipeline (form_notify_each / form_submissions_threshold).
  const { emitNotification } = await import("@/server/notifications/emit");
  const total = await getSubmissionCount(form.id);
  const summaryLines = defs
    .map((def) => {
      const v = values[String(def.id)];
      if (v == null || v === "") return null;
      const text = Array.isArray(v) ? v.join(", ") : v.replace(/\s+/g, " ").slice(0, 120);
      return `${def.label}: ${text}`;
    })
    .filter(Boolean)
    .slice(0, 8);
  const summary = `${form.title} - new submission on "${page?.title ?? form.pageId}":\n${summaryLines.join("\n")}`.slice(
    0,
    480,
  );
  void emitNotification({
    type: "form_submission",
    pageId: form.pageId,
    pageTitle: page?.title ?? "",
    slug: page?.slug ?? null,
    metric: "form_submissions",
    level: 0,
    total,
    message: summary,
    submissionId,
    dedupeKey: "",
  }).catch(() => {
    // emitNotification never throws; belt-and-braces for the request path.
  });

  // Auto-prune piggyback: fire-and-forget cleanup of expired submissions.
  void pruneExpiredSubmissions()
    .then((expired) =>
      Promise.allSettled(expired.map((row) => removeSubmissionFiles(row.data))),
    )
    .catch(() => {});

  redirect(successUrl);
}
