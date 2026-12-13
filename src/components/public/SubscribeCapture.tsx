import { submitFormAction } from "@/server/actions/forms";
import { renderTimestamp } from "@/lib/forms/render-timestamp";
import type { FormRow, FormFieldRow } from "@/server/queries/forms";

/**
 * Email capture V2 — the footer subscribe form rendered with the legacy
 * EmailCapture look (owner decision: "no need to ship a new form shape where
 * we already have one"). The row itself is a normal builder-editable intake
 * form (forms.kind='subscribe'); this component only changes the PRESENTATION:
 * inline single email input + consent line, submitting through the standard
 * submitFormAction engine path, so honeypot, time-trap, rate limits,
 * validation, the subscribers upsert and the #13 webhook emit all apply
 * exactly like any other form submission.
 *
 * PURE server component — native <form action> POST, works with JavaScript
 * disabled (same no-JS contract as FormBlock). Success rides the shared
 * `?fs=<id>` searchParam. Public pages are English-only by precedent
 * (EmailCapture hardcodes its strings), so no locale keys here.
 */

const DEFAULT_CONSENT_TEXT =
  "I agree to receive emails and understand I can unsubscribe at any time.";

export function SubscribeCapture({
  form,
  fields,
  success,
}: {
  form: FormRow;
  fields: FormFieldRow[];
  /** The ?fs=<id> success flag matched this form. */
  success?: boolean;
}) {
  const ts = renderTimestamp();
  const emailField =
    fields.find((f) => f.type === "email") ?? fields[0] ?? null;
  const consentLine = form.description || DEFAULT_CONSENT_TEXT;

  if (success) {
    return (
      <p
        className="text-center text-sm"
        style={{ color: "var(--lb-accent)" }}
        role="status"
      >
        {form.successMessage || "Thanks! You're on the list."}
      </p>
    );
  }

  if (!emailField) {
    // Degenerate row (fields cleared in the builder): render nothing rather
    // than a dead form — the page.emailCapture fallback logic in page.tsx
    // handles the missing-row case, this only guards an emptied row.
    return null;
  }

  return (
    <form action={submitFormAction} className="flex flex-col gap-2">
      <input type="hidden" name="formId" value={form.id} />
      <input type="hidden" name="ts" value={ts} />
      {/* Honeypot: visually removed from the flow, irresistible to bots. */}
      <div style={{ position: "absolute", left: "-9999px" }} aria-hidden="true">
        <label>
          Website
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="lb-pixel-input-wrap relative flex-1">
          <input
            type="email"
            name={String(emailField.id)}
            required
            maxLength={emailField.maxLength ?? 320}
            placeholder={emailField.placeholder ?? "your@email.com"}
            aria-label={emailField.label}
            className="lb-pixel-input lb-pixel-clip w-full border bg-white/5 px-4 py-2.5 text-sm outline-none backdrop-blur-sm transition-colors focus:border-[var(--lb-accent)]"
            style={{
              color: "var(--lb-text)",
              borderRadius: "var(--lb-card-radius)",
              borderColor: "var(--lb-card-border)",
              borderWidth: "var(--lb-border-width)",
            }}
          />
        </div>
        <button
          type="submit"
          className="lb-pixel-clip lb-pixel-shadow lb-gel-btn px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-90"
          style={{
            background: "var(--lb-accent)",
            color: "var(--lb-btn-text)",
            border: "var(--lb-border-width) solid var(--lb-card-border)",
            borderRadius: "var(--lb-card-radius)",
          }}
        >
          {form.submitLabel || "Subscribe"}
        </button>
      </div>
      {/* Consent checkbox — restored from legacy EmailCapture (v1 parity):
          the visitor must explicitly opt in; checked state + the consent
          line are stored as evidence. The action refuses the subscriber add
          without this field (server-side gate mirrors native `required`). */}
      <label
        className="flex items-start gap-2 text-xs"
        style={{ color: "var(--lb-text-muted)" }}
      >
        <input
          type="checkbox"
          name="consent"
          required
          className="mt-0.5 size-3.5 shrink-0"
          style={{ accentColor: "var(--lb-accent)" }}
        />
        <span>{consentLine}</span>
      </label>
    </form>
  );
}
