"use client";

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";

import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";

/**
 * Password field with a show/hide (click-toggle) reveal button inside the
 * right edge of the input. Drop-in replacement for
 * `<Input type="password">` — every prop (autoComplete, minLength, value,
 * onChange, ref, …) passes straight through to the underlying input.
 *
 * Labels: pass `labels` (from `useTranslations("common")` → showPassword /
 * hidePassword) wherever the page has NextIntlClientProvider (admin layout).
 * The (public) layout is English-only by design and has NO provider, so the
 * component must render without intl context — omit `labels` there and the
 * English defaults apply.
 *
 * Sizing: `className` applies to the outer wrapper (shadcn root convention),
 * so the reveal button always hugs the input's right edge at any width —
 * pass `className="w-56"` to constrain, nothing for full-width layouts.
 * The inner input fills the wrapper (`w-full pr-9`) so every field looks
 * identical across login, setup, settings, accounts and invite.
 *
 * The reveal is view-only sugar: the DOM value never changes and the field
 * starts hidden on every mount (no persisted state), so autocomplete and
 * form autofill behave exactly like a plain password input. Screen readers
 * get the label + aria-pressed on the toggle; the button is a real <button>
 * so keyboard users can reach it with Tab.
 */
function PasswordInput({
  labels,
  className,
  ...props
}: Omit<React.ComponentProps<"input">, "type"> & {
  labels?: { show: string; hide: string };
}) {
  const [revealed, setRevealed] = React.useState(false);
  const label = revealed
    ? (labels?.hide ?? "Hide password")
    : (labels?.show ?? "Show password");

  return (
    <div className={cn("relative w-full", className)}>
      <Input
        type={revealed ? "text" : "password"}
        className="w-full pr-9"
        {...props}
      />
      <button
        type="button"
        aria-label={label}
        aria-pressed={revealed}
        onClick={() => setRevealed((v) => !v)}
        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
      >
        {revealed ? (
          <EyeOff className="size-4" aria-hidden="true" />
        ) : (
          <Eye className="size-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

export { PasswordInput };
