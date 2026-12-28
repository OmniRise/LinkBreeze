/**
 * Outbound email transport (#130) — the email provider for the shared
 * notification layer (#13).
 *
 * PURE module in the formatters/runner sense: no @/db, no queries barrel.
 * The SMTP server config comes from the settings KV (smtpHost/smtpPort/
 * smtpUser/smtpPass/smtpFrom, instance-admin editable on the Webhooks page)
 * and is PARSED here; delivery goes through an injectable transport factory
 * so tests run without a network.
 *
 * Design notes:
 * - No third-party email API: standard SMTP only (nodemailer is a plain
 *   SMTP/MIME client). The instance owner brings their own server.
 * - Private-network targets are LEGITIMATE here (a localhost Mailpit or a
 *   LAN Postfix relay is the normal self-hosted setup), so unlike public
 *   webhook fetches there is no private-IP block; the boundary is the
 *   instance-admin gate on the settings/actions, same posture as webhook
 *   URL entry.
 * - TLS follows nodemailer defaults: implicit TLS on 465, STARTTLS when the
 *   server advertises it, certificate validation always on. A self-signed
 *   relay cert surfaces as a delivery error, never silently skipped.
 */

import nodemailer, { type Transporter } from "nodemailer";
import {
  eventSummary,
  eventTitle,
  type NotificationEvent,
} from "./events";

/** Settings KV keys holding the SMTP transport config. */
export const SMTP_SETTING_KEYS = [
  "smtpHost",
  "smtpPort",
  "smtpUser",
  "smtpPass",
  "smtpFrom",
] as const;

export interface SmtpSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
}

/** The email body built from a canonical #13 event. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Structural slice of a nodemailer transporter (keeps tests mockable). */
export type SmtpTransportLike = Pick<Transporter, "sendMail" | "close">;

export type SmtpTransportFactory = (settings: SmtpSettings) => SmtpTransportLike;

/** Production transport: bounded timeouts, implicit TLS on 465, STARTTLS
 * opportunistic otherwise, auth only when a username is configured. */
export const defaultSmtpTransportFactory: SmtpTransportFactory = (settings) => {
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.port === 465,
    auth: settings.user
      ? { user: settings.user, pass: settings.pass }
      : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
};

/** Error text for attempt records (same trim as the webhook runner). */
function errorText(err: unknown): string {
  if (err instanceof Error) return err.message.slice(0, 500);
  return String(err).slice(0, 500);
}

/**
 * Parse the settings KV into transport settings. null = SMTP is not
 * configured (host or from missing, or an explicitly invalid port) —
 * delivery then reports "SMTP is not configured" instead of throwing.
 * An empty port falls back to 587 (submission); a PRESENT but invalid port
 * (non-numeric, 0, >65535) is a misconfiguration and returns null.
 */
export function smtpSettingsFromKv(kv: Record<string, string>): SmtpSettings | null {
  const host = (kv.smtpHost ?? "").trim();
  const from = (kv.smtpFrom ?? "").trim();
  if (!host || !isValidEmailRecipient(from)) return null;
  const rawPort = (kv.smtpPort ?? "").trim();
  let port = 587;
  if (rawPort !== "") {
    const parsed = Number(rawPort);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) return null;
    port = parsed;
  }
  return {
    host,
    port,
    user: (kv.smtpUser ?? "").trim(),
    pass: kv.smtpPass ?? "",
    from,
  };
}

/**
 * Pragmatic recipient validation for the notification config's `url`
 * column (which stores the recipient for provider=email). Same validation
 * boundary pattern as isValidWebhookUrl: enforced at the saving action.
 */
export function isValidEmailRecipient(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const value = raw.trim();
  if (value.length === 0 || value.length > 320) return false;
  // Exactly one @, non-empty local part, domain with a dot and no spaces.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/** Build the plain-text email for a #13 event: subject = headline. */
export function buildEmailMessage(
  event: NotificationEvent,
  to: string,
): EmailMessage {
  return {
    to,
    subject: eventTitle(event),
    text: `${eventTitle(event)}\n\n${eventSummary(event)}`,
  };
}

/**
 * One SMTP delivery attempt (no retry loop here — the webhook runner owns
 * retry policy for POST providers; email keeps single-attempt semantics so
 * a down relay does not amplify into repeated sends).
 */
export async function deliverViaSmtp(
  settings: SmtpSettings,
  message: EmailMessage,
  factory: SmtpTransportFactory = defaultSmtpTransportFactory,
): Promise<{ ok: boolean; error: string | null }> {
  let transport: SmtpTransportLike | null = null;
  try {
    transport = factory(settings);
    await transport.sendMail({
      from: settings.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
    });
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  } finally {
    transport?.close();
  }
}
