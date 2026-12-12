import { submitFormAction } from "@/server/actions/forms";
import { renderTimestamp } from "@/lib/forms/render-timestamp";
import type { FormRow, FormFieldRow } from "@/server/queries/forms";

/**
 * Themed intake-form block on the public page (#125).
 *
 * PURE server component: renders a native <form> bound to the submitFormAction
 * server action — works with JavaScript fully disabled (React server actions
 * degrade to a plain POST), and the zero-client-JS promise of the public page
 * stays intact. All validation is server-side; honeypot + render-timestamp
 * traps ride along as hidden inputs.
 *
 * Colors come from theme tokens (same contract as EmailCapture); pixel-mode
 * classes apply the 8-bit treatment.
 */

const inputStyle: React.CSSProperties = {
  color: "var(--lb-text)",
  borderRadius: "var(--lb-card-radius)",
  borderColor: "var(--lb-card-border)",
  borderWidth: "var(--lb-border-width)",
};

const fieldBoxClass =
  "lb-pixel-input w-full border bg-white/5 px-4 py-2.5 text-sm outline-none backdrop-blur-sm transition-colors focus:border-[var(--lb-accent)]";

function inputTypeFor(type: string): string | undefined {
  switch (type) {
    case "email":
      return "email";
    case "phone":
      return "tel";
    case "url":
      return "url";
    case "number":
      return "number";
    case "date":
      return "date";
    default:
      return undefined; // text/textarea render their own elements
  }
}

export function FormBlock({
  form,
  fields,
  success,
  /** Inside the #93-style popup dialog: the header already shows the title. */
  hideTitle,
}: {
  form: FormRow;
  fields: FormFieldRow[];
  /** The ?fs=<id> success flag matched this form. */
  success?: boolean;
  hideTitle?: boolean;
}) {
  const ts = renderTimestamp();

  if (success) {
    return (
      <div
        className="lb-pixel-input-wrap lb-pixel-clip lb-pixel-shadow lb-gel-btn border px-4 py-4 text-sm"
        style={{
          borderRadius: "var(--lb-card-radius)",
          borderColor: "var(--lb-card-border)",
          borderWidth: "var(--lb-border-width)",
          background: "color-mix(in srgb, var(--lb-accent) 10%, transparent)",
        }}
        role="status"
      >
        <p className="text-center" style={{ color: "var(--lb-accent)" }}>
          {form.successMessage || "Thanks! Your submission was received."}
        </p>
      </div>
    );
  }

  return (
    <form action={submitFormAction} className="flex flex-col gap-3">
      <input type="hidden" name="formId" value={form.id} />
      <input type="hidden" name="ts" value={ts} />
      {/* Honeypot: visually removed from the flow, irresistible to bots. */}
      <div style={{ position: "absolute", left: "-9999px" }} aria-hidden="true">
        <label>
          Website
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      {form.title && !hideTitle ? (
        <h3 className="text-base font-semibold" style={{ color: "var(--lb-text)" }}>
          {form.title}
        </h3>
      ) : null}
      {form.description ? (
        <p className="text-sm" style={{ color: "var(--lb-text-muted)" }}>
          {form.description}
        </p>
      ) : null}
      {fields.map((field) => {
        const name = field.type === "file" ? `f_${field.id}` : String(field.id);
        const fileConfig = field.fileConfig
          ? (JSON.parse(field.fileConfig) as { accept: string[]; maxSizeMb: number })
          : null;
        const options = field.options ? (JSON.parse(field.options) as string[]) : [];
        const required = !!field.required;

        return (
          <div key={field.id} className="flex flex-col gap-1.5">
            {field.type !== "consent" ? (
              <label className="text-sm font-medium" style={{ color: "var(--lb-text)" }}>
                {field.label}
                {required ? <span style={{ color: "var(--lb-accent)" }}> *</span> : null}
              </label>
            ) : null}

            {field.type === "textarea" ? (
              <textarea
                name={name}
                rows={4}
                required={required}
                maxLength={field.maxLength ?? undefined}
                placeholder={field.placeholder ?? undefined}
                className={fieldBoxClass}
                style={inputStyle}
              />
            ) : field.type === "dropdown" ? (
              <select
                name={name}
                required={required}
                defaultValue=""
                className={fieldBoxClass}
                style={inputStyle}
              >
                <option value="" disabled>
                  {field.placeholder ?? "Select an option"}
                </option>
                {options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : field.type === "radio" ? (
              <div>
                {options.map((option) => (
                  <label
                    key={option}
                    className="mr-5 inline-flex items-center gap-2 text-sm"
                    style={{ color: "var(--lb-text)" }}
                  >
                    <input
                      type="radio"
                      name={name}
                      value={option}
                      required={required}
                      className="size-3.5 shrink-0"
                      style={{ accentColor: "var(--lb-accent)" }}
                    />
                    {option}
                  </label>
                ))}
              </div>
            ) : field.type === "checkboxes" ? (
              <div>
                {options.map((option) => (
                  <label
                    key={option}
                    className="mr-5 inline-flex items-center gap-2 text-sm"
                    style={{ color: "var(--lb-text)" }}
                  >
                    <input
                      type="checkbox"
                      name={name}
                      value={option}
                      className="size-3.5 shrink-0"
                      style={{ accentColor: "var(--lb-accent)" }}
                    />
                    {option}
                  </label>
                ))}
              </div>
            ) : field.type === "file" ? (
              <>
                <input
                  type="file"
                  name={name}
                  required={required}
                  accept={fileConfig ? fileConfig.accept.map((a) => `.${a}`).join(",") : undefined}
                  className="text-sm file:mr-3 file:rounded-md file:border-0 file:px-3 file:py-1.5 file:text-sm"
                  style={{ color: "var(--lb-text-muted)" }}
                />
                {fileConfig ? (
                  <p className="text-[11px]" style={{ color: "var(--lb-text-muted)" }}>
                    {fileConfig.accept.map((a) => `.${a}`).join(", ")} up to {fileConfig.maxSizeMb} MB
                  </p>
                ) : null}
              </>
            ) : field.type === "consent" ? (
              <label
                className="flex items-start gap-2 text-xs"
                style={{ color: "var(--lb-text-muted)" }}
              >
                <input
                  type="checkbox"
                  name={name}
                  value="on"
                  required={required}
                  className="mt-0.5 size-3.5 shrink-0"
                  style={{ accentColor: "var(--lb-accent)" }}
                />
                <span>
                  {field.label}
                  {required ? <span style={{ color: "var(--lb-accent)" }}> *</span> : null}
                </span>
              </label>
            ) : (
              <input
                type={inputTypeFor(field.type)}
                name={name}
                required={required}
                maxLength={field.maxLength ?? undefined}
                placeholder={field.placeholder ?? undefined}
                className={fieldBoxClass}
                style={inputStyle}
              />
            )}

            {field.helpText ? (
              <p className="text-[11px]" style={{ color: "var(--lb-text-muted)" }}>
                {field.helpText}
              </p>
            ) : null}
          </div>
        );
      })}

      <button
        type="submit"
        className="lb-pixel-clip lb-pixel-shadow lb-gel-btn mt-1 px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-90"
        style={{
          background: "var(--lb-accent)",
          color: "var(--lb-btn-text, #ffffff)",
          border: "var(--lb-border-width) solid var(--lb-card-border)",
          borderRadius: "var(--lb-card-radius)",
        }}
      >
        {form.submitLabel || "Submit"}
      </button>
    </form>
  );
}
