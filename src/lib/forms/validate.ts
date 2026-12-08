/**
 * Pure intake-form validation (#125). No React, no DB: takes the form's field
 * definitions and the raw visitor input (FormData entries minus files — files
 * are validated separately at upload time) and returns either the typed
 * answers or per-field error messages.
 *
 * The dialect matches the field types the builder offers: text, textarea,
 * email, phone, url, number, date, dropdown, radio, checkboxes, file, consent.
 * Everything is server-side: the public page is zero client JavaScript, so
 * this module is the ONLY validation that actually runs.
 */

export const FORM_FIELD_TYPES = [
  "text",
  "textarea",
  "email",
  "phone",
  "url",
  "number",
  "date",
  "dropdown",
  "radio",
  "checkboxes",
  "file",
  "consent",
] as const;

export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

/** Builder-facing field definition (JSON-safe, straight from the DB row). */
export interface FormFieldDef {
  id: number | string;
  type: FormFieldType;
  label: string;
  required: boolean;
  /** dropdown/radio/checkboxes only: the allowed choice strings. */
  options?: string[];
  /** text/textarea/email/... character cap. */
  maxLength?: number | null;
  /** file only: allowed extensions (lowercase, dotless) + size cap. */
  fileConfig?: { accept: string[]; maxSizeMb: number } | null;
  /** #125 email only: filled email addresses also join the subscriber list. */
  subscribeOptin?: boolean;
}

/** Visitor answers: field id -> single value or array (checkboxes). */
export type FormInput = Record<string, unknown>;

export interface SubmissionValidation {
  /** Typed answers ready for JSON storage (empty optional fields become null). */
  values: Record<string, string | string[] | null>;
  /** field id -> human-readable error. Empty when valid. */
  errors: Record<string, string>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Lenient international phone: digits, spaces, dashes, parens, leading +. */
const PHONE_RE = /^\+?[\d\s\-()]{5,20}$/;

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  const single = asString(value);
  return single ? [single] : [];
}

/** Validate one file against a field's file config. Pure: caller supplies the metadata. */
export function validateFile(
  fileConfig: NonNullable<FormFieldDef["fileConfig"]>,
  filename: string,
  sizeBytes: number
): string | null {
  const ext = filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "";
  if (!ext || !fileConfig.accept.includes(ext)) {
    return `Allowed file types: ${fileConfig.accept.map((a) => `.${a}`).join(", ")}.`;
  }
  const maxBytes = fileConfig.maxSizeMb * 1024 * 1024;
  if (sizeBytes > maxBytes) {
    return `File exceeds the ${fileConfig.maxSizeMb} MB limit.`;
  }
  return null;
}

/** Validate the full visitor input against the form's field definitions. */
export function validateSubmission(
  fields: FormFieldDef[],
  input: FormInput
): SubmissionValidation {
  const values: Record<string, string | string[] | null> = {};
  const errors: Record<string, string> = {};

  for (const field of fields) {
    const raw = input[String(field.id)];

    // Checkboxes arrive as arrays; consent as "on" style strings.
    if (field.type === "checkboxes") {
      const picked = asStringArray(raw);
      if (picked.length === 0) {
        if (field.required) errors[String(field.id)] = `${field.label} is required.`;
        else values[String(field.id)] = null;
        continue;
      }
      const allowed = field.options ?? [];
      const invalid = picked.filter((p) => !allowed.includes(p));
      if (invalid.length > 0) {
        errors[String(field.id)] = `Invalid selection for ${field.label}.`;
        continue;
      }
      values[String(field.id)] = picked;
      continue;
    }

    // Files arrive as already-validated stored upload paths (string array
    // written by the upload path in the action). Preserve them as-is;
    // required file fields just need at least one stored path.
    if (field.type === "file") {
      const paths = asStringArray(raw);
      values[String(field.id)] = paths;
      if (field.required && paths.length === 0) {
        errors[String(field.id)] = `${field.label} is required.`;
      }
      continue;
    }

    const value = asString(raw);
    if (value === "") {
      if (field.required) errors[String(field.id)] = `${field.label} is required.`;
      else values[String(field.id)] = null;
      continue;
    }

    switch (field.type) {
      case "email":
        if (!EMAIL_RE.test(value)) errors[String(field.id)] = `Enter a valid email address.`;
        else values[String(field.id)] = value;
        break;
      case "phone":
        if (!PHONE_RE.test(value)) errors[String(field.id)] = `Enter a valid phone number.`;
        else values[String(field.id)] = value;
        break;
      case "url":
        if (!/^https?:\/\/\S+$/.test(value)) {
          errors[String(field.id)] = `Enter a valid URL starting with http(s)://.`;
        } else values[String(field.id)] = value;
        break;
      case "number": {
        const n = Number(value);
        if (!Number.isFinite(n)) errors[String(field.id)] = `Enter a valid number.`;
        else values[String(field.id)] = value;
        break;
      }
      case "date":
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
          errors[String(field.id)] = `Enter a valid date.`;
        } else values[String(field.id)] = value;
        break;
      case "dropdown":
      case "radio": {
        const allowed = field.options ?? [];
        if (!allowed.includes(value)) {
          errors[String(field.id)] = `Invalid selection for ${field.label}.`;
        } else values[String(field.id)] = value;
        break;
      }
      case "consent":
        // Any non-empty value counts as consented ("on" from the checkbox).
        values[String(field.id)] = value;
        break;
      default: {
        // text / textarea
        if (field.maxLength != null && value.length > field.maxLength) {
          errors[String(field.id)] = `${field.label} must be at most ${field.maxLength} characters.`;
        } else values[String(field.id)] = value;
      }
    }
  }

  return { values, errors };
}

/** Clamp + normalize the builder's per-field file config. Pure. */
export function normalizeFileConfig(
  raw: unknown
): { accept: string[]; maxSizeMb: number } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const cfg = raw as { accept?: unknown; maxSizeMb?: unknown };
  const accept = Array.isArray(cfg.accept)
    ? cfg.accept
        .map((a) => String(a).trim().toLowerCase().replace(/^\./, ""))
        .filter((a) => /^[a-z0-9]{1,10}$/.test(a))
        .slice(0, 20)
    : [];
  const maxSizeMb = Number(cfg.maxSizeMb);
  if (accept.length === 0 || !Number.isFinite(maxSizeMb) || maxSizeMb <= 0 || maxSizeMb > 25) {
    return null;
  }
  return { accept, maxSizeMb: Math.round(maxSizeMb * 10) / 10 };
}
