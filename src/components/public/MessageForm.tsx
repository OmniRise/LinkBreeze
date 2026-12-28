import { submitMessageAction } from "@/server/actions/messages";
import { MESSAGE_FORM_LIMITS } from "@/lib/inbox-message";

/**
 * Public message form element (#10) — async messaging inbox intake.
 *
 * PURE server component (no "use client"): the form posts straight to the
 * server action, so it works with JavaScript disabled — the intake-forms
 * progressive-enhancement contract, not EmailCapture's client wrapper.
 * Success/failure feedback arrives via the page's ?fs=/?ferr= banner and
 * the `success` swap below.
 *
 * Colors come from theme tokens (CSS custom properties), mirroring the
 * EmailCapture/SubscribeCapture markup.
 */
export function MessageForm({
  success,
  pageId,
  ts,
}: {
  success: boolean;
  pageId: number;
  ts: number;
}) {
  if (success) {
    return (
      <div
        className="lb-message-form mx-auto w-full max-w-xl text-center"
        data-lb-message-form
      >
        <p className="text-sm" style={{ color: "var(--lb-accent)" }}>
          Message sent — thanks for reaching out.
        </p>
      </div>
    );
  }

  return (
    <div
      className="lb-message-form mx-auto w-full max-w-xl"
      data-lb-message-form
    >
      <form action={submitMessageAction} className="flex flex-col gap-2">
        <input type="hidden" name="pageId" value={pageId} />
        <input type="hidden" name="ts" value={ts} />
        {/* Honeypot: visually removed + off tab order; humans never fill it. */}
        <div aria-hidden="true" className="absolute -left-[9999px] size-px overflow-hidden">
          <label>
            Website
            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              className="w-full"
            />
          </label>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="lb-pixel-input-wrap flex-1">
            <input
              type="text"
              name="name"
              maxLength={MESSAGE_FORM_LIMITS.name}
              placeholder="Your name (optional)"
              aria-label="Your name (optional)"
              className="lb-pixel-input lb-pixel-clip w-full border bg-white/5 px-4 py-2.5 text-sm outline-none backdrop-blur-sm transition-colors focus:border-[var(--lb-accent)]"
              style={{
                color: "var(--lb-text)",
                borderRadius: "var(--lb-card-radius)",
                borderColor: "var(--lb-card-border)",
                borderWidth: "var(--lb-border-width)",
              }}
            />
          </div>
          <div className="lb-pixel-input-wrap flex-1">
            <input
              type="email"
              name="email"
              required
              maxLength={MESSAGE_FORM_LIMITS.email}
              placeholder="your@email.com"
              aria-label="Email address"
              className="lb-pixel-input lb-pixel-clip w-full border bg-white/5 px-4 py-2.5 text-sm outline-none backdrop-blur-sm transition-colors focus:border-[var(--lb-accent)]"
              style={{
                color: "var(--lb-text)",
                borderRadius: "var(--lb-card-radius)",
                borderColor: "var(--lb-card-border)",
                borderWidth: "var(--lb-border-width)",
              }}
            />
          </div>
        </div>
        <div className="lb-pixel-input-wrap">
          <textarea
            name="message"
            required
            rows={4}
            maxLength={MESSAGE_FORM_LIMITS.body}
            placeholder="Write your message…"
            aria-label="Your message"
            className="lb-pixel-input lb-pixel-clip w-full resize-y border bg-white/5 px-4 py-2.5 text-sm outline-none backdrop-blur-sm transition-colors focus:border-[var(--lb-accent)]"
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
          className="lb-pixel-clip lb-pixel-shadow lb-gel-btn self-end px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
          style={{
            background: "var(--lb-accent)",
            color: "var(--lb-btn-text)",
            border: "var(--lb-border-width) solid var(--lb-card-border)",
            borderRadius: "var(--lb-card-radius)",
          }}
        >
          Send message
        </button>
      </form>
    </div>
  );
}
