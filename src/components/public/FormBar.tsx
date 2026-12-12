"use client";

import * as React from "react";
import { ChevronDown, ClipboardList, X } from "lucide-react";

import { FormBlock } from "@/components/public/FormBlock";
import type { FormRow, FormFieldRow } from "@/server/queries/forms";

/**
 * #125 forms as bars: a compact, accent-tinted bar in the link flow (or the
 * footer zone) that opens the form in the shared popup dialog (#93 markup —
 * .lb-popup-dialog, themed via --lb-* tokens and the skin classes).
 *
 * Small client island (same pattern as EmailCapture): the open/close needs
 * JS, but the form INSIDE stays a native no-JS POST form. autoOpen re-opens
 * the dialog after a successful submission redirect (?fs=<id>), so the
 * success panel is what the visitor sees.
 */
export function FormBar({
  form,
  fields,
  autoOpen,
}: {
  form: FormRow;
  fields: FormFieldRow[];
  /** The ?fs=<id> success flag matched this form. */
  autoOpen?: boolean;
}) {
  const dialogRef = React.useRef<HTMLDialogElement>(null);

  React.useEffect(() => {
    if (autoOpen && dialogRef.current && !dialogRef.current.open) {
      dialogRef.current.showModal();
    }
  }, [autoOpen]);

  return (
    <>
      <button
        type="button"
        className="lb-form-bar lb-pixel-clip lb-pixel-shadow lb-gel-btn"
        onClick={() => dialogRef.current?.showModal()}
      >
        <span className="lb-form-bar-glyph">
          <ClipboardList className="size-4 shrink-0" />
        </span>
        <span className="lb-form-bar-title">{form.title}</span>
        <span className="lb-form-bar-chip">FORM</span>
        <span className="lb-form-bar-chevron">
          <ChevronDown className="size-4 shrink-0" />
        </span>
      </button>

      <dialog ref={dialogRef} className="lb-popup-dialog lb-form-dialog">
        <div className="lb-popup-panel">
          <h3 className="lb-popup-title">{form.title}</h3>
          <button
            type="button"
            className="lb-popup-close"
            aria-label="Close"
            onClick={() => dialogRef.current?.close()}
          >
            <X className="size-4" />
          </button>
          <div className="lb-popup-content">
            <FormBlock form={form} fields={fields} success={autoOpen} hideTitle />
          </div>
        </div>
      </dialog>
    </>
  );
}
