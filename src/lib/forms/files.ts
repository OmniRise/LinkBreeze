import "server-only";

import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";

import { UPLOADS_DIR, ensureUploadsDir } from "@/lib/uploads";
import { validateFile, type FormFieldDef } from "@/lib/forms/validate";

/**
 * File handling for intake-form submissions (#125). Files live under
 * UPLOADS_DIR/form-submissions/<token>/ — the same persistent volume as the
 * DB, in a directory scoped to one submission so cleanup is one rm per dir.
 * Paths stored in the submission JSON are RELATIVE to UPLOADS_DIR and always
 * re-validated to stay inside it before any disk operation.
 */

const MAX_FILES_PER_FIELD = 3;

function resolveInsideUploads(relative: string): string | null {
  const full = path.resolve(UPLOADS_DIR, relative);
  if (!full.startsWith(UPLOADS_DIR + path.sep)) return null;
  return full;
}

export interface SavedUpload {
  /** Relative path (from UPLOADS_DIR) stored in the submission JSON. */
  storedPath: string;
}

/**
 * Validate + persist the uploaded files of one field. Returns the stored
 * relative paths, or the first validation error message.
 */
export async function saveSubmissionFiles(
  field: FormFieldDef,
  files: File[],
): Promise<{ paths: string[] } | { error: string }> {
  const list = files.filter((f) => typeof f === "object" && f.size > 0).slice(0, MAX_FILES_PER_FIELD);
  if (list.length === 0) return { paths: [] };

  const token = randomUUID();
  const dir = path.join(UPLOADS_DIR, "form-submissions", token);
  await ensureUploadsDir();
  await fs.mkdir(dir, { recursive: true });

  const paths: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    const err = validateFile(field.fileConfig!, file.name, file.size);
    if (err) {
      // Roll back whatever this batch already wrote.
      await fs.rm(dir, { recursive: true, force: true });
      return { error: err };
    }
    const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "bin";
    const stored = path.join("form-submissions", token, `${field.id}-${i}.${ext}`);
    const full = resolveInsideUploads(stored);
    if (!full) return { error: "Invalid upload path." };
    await fs.writeFile(full, Buffer.from(await file.arrayBuffer()));
    paths.push(stored);
  }
  return { paths };
}

/** Best-effort disk cleanup for one submission's JSON payload. Never throws. */
export async function removeSubmissionFiles(dataJson: string): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(dataJson);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null) return;
  const removals: Promise<void>[] = [];
  for (const value of Object.values(parsed as Record<string, unknown>)) {
    const candidates = Array.isArray(value) ? value : [value];
    for (const candidate of candidates) {
      if (typeof candidate !== "string" || !candidate.startsWith("form-submissions/")) continue;
      const full = resolveInsideUploads(candidate);
      if (full) removals.push(fs.rm(full, { recursive: true, force: true }));
    }
  }
  await Promise.allSettled(removals);
}
