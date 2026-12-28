/**
 * Inbox message helpers (#10) — PURE module: no @/db, no server-only APIs.
 * The public message form's settings key + field budgets and the reply email
 * builder live here so the actions and tests share one definition.
 */
import type { EmailMessage } from "@/lib/notifications/email";

/** Settings KV key turning the public message form element on. */
export const MESSAGE_FORM_ENABLED_KEY = "messageFormEnabled";

/** Field budgets for the inbox surfaces (enforced in the saving actions). */
export const MESSAGE_FORM_LIMITS = {
  name: 200,
  email: 320,
  body: 4000,
  reply: 4000,
} as const;

export interface InboxMessageForReply {
  name: string | null;
  email: string;
  body: string;
  pageTitle: string | null;
}

/**
 * Build the plain-text reply email for an inbox message: the reply text on
 * top, the visitor's original message quoted below (mailbox style). English
 * by design — outbound content follows the public-pages English precedent
 * (same as the #13 event emails).
 */
export function buildReplyEmail(
  message: InboxMessageForReply,
  replyText: string,
): EmailMessage {
  const pageLabel = (message.pageTitle ?? "").trim() || "your page";
  const quoted = message.body
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const who = (message.name ?? "").trim() || message.email;
  return {
    to: message.email,
    subject: `Re: your message on ${pageLabel}`,
    text: `${replyText.trim()}\n\n---\n${who} wrote on ${pageLabel}:\n${quoted}\n`,
  };
}
