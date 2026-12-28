"use server";

/**
 * Async messaging inbox (#10) — the public message-form submit action plus
 * the instance-admin inbox actions (reply by email through the #130 SMTP
 * transport, mark read, delete, toggle the element).
 *
 * Every action here answers a PLAIN server-component <form action={...}>
 * (the public page and the admin inbox render with no client JavaScript),
 * so feedback is redirect-based: the public submit bounces back to the page
 * with ?fs=message (success) or ?ferr=… (failure) — the same one-banner
 * contract as the intake-forms submit action — and the admin actions bounce
 * back to /inbox with ?sent=<id> / ?rerr=….
 *
 * Action-side feedback strings are hardcoded English (same precedent as the
 * intake-forms and notification-test actions); the surrounding admin chrome
 * is translated.
 */

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { inboxMessages, pages } from "@/db/schema";
import { demoGuard } from "@/lib/demo-guard";
import {
  MESSAGE_FORM_ENABLED_KEY,
  MESSAGE_FORM_LIMITS,
  buildReplyEmail,
} from "@/lib/inbox-message";
import {
  deliverViaSmtp,
  isValidEmailRecipient,
  smtpSettingsFromKv,
} from "@/lib/notifications/email";
import { clientIp } from "@/lib/rate-limit-ip";
import { rateLimit } from "@/lib/rate-limit";
import { requireInstanceAdmin } from "@/server/access";
import { getSetting, getSettings, updateSetting } from "@/server/queries";

/** Now in the same UTC text format the migrations' datetime('now') writes. */
function utcNowText(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

const submitSchema = z.object({
  name: z.string().max(MESSAGE_FORM_LIMITS.name),
  email: z.string().max(MESSAGE_FORM_LIMITS.email),
  body: z.string().min(1).max(MESSAGE_FORM_LIMITS.body),
});

/**
 * Public message form submit (#10). Follows the intake-forms no-JS
 * contract: resolve the owning page first so feedback redirects always
 * have a target, honeypot + time-trap + per-IP rate limits, never throws
 * to the visitor.
 */
export async function submitMessageAction(formData: FormData): Promise<void> {
  // Resolve the owning page first so redirects always have a target even
  // when the pageId is junk.
  const pageId = Number(formData.get("pageId"));
  const page =
    Number.isInteger(pageId) && pageId > 0
      ? (
          await db
            .select({ id: pages.id, slug: pages.slug })
            .from(pages)
            .where(eq(pages.id, pageId))
            .limit(1)
        )[0]
      : null;
  if (!page) redirect("/");
  const backBase = `/${page.slug}`;
  const successUrl = `${backBase}?fs=message`;

  // Demo mode blocks every mutation; say so on the page's error banner.
  if (demoGuard()) {
    redirect(
      `${backBase}?ferr=${encodeURIComponent("This demo does not accept messages.")}`,
    );
  }

  // Honeypot: hidden "website" field. Anything typed here is a bot — pretend
  // success and walk away without storing anything.
  const honeypot = formData.get("website");
  if (typeof honeypot === "string" && honeypot.trim() !== "") {
    redirect(successUrl);
  }
  // Time-trap: submissions faster than 2s after render are bots.
  const startedAt = Number(formData.get("ts"));
  if (!Number.isFinite(startedAt) || Date.now() - startedAt < 2000) {
    redirect(successUrl);
  }

  // The element only renders when the form is enabled, but a stale tab can
  // still post after the owner turns it off — re-check server-side.
  const enabled = await getSetting(MESSAGE_FORM_ENABLED_KEY);
  if (enabled !== "true") {
    redirect(`${backBase}?ferr=${encodeURIComponent("Messages are turned off.")}`);
  }

  // Rate limits: 5/minute and 20/hour per IP (clientIp() is THE identity).
  const h = await headers();
  const ip = clientIp(h);
  if (
    !rateLimit(`message:s:${ip}`, 5, 60_000).ok ||
    !rateLimit(`message:h:${ip}`, 20, 3_600_000).ok
  ) {
    redirect(`${backBase}?ferr=${encodeURIComponent("Too many messages, try again later.")}`);
  }

  const parsed = submitSchema.safeParse({
    name: String(formData.get("name") ?? "").trim(),
    email: String(formData.get("email") ?? "").trim(),
    body: String(formData.get("message") ?? "").trim(),
  });
  if (!parsed.success || !isValidEmailRecipient(parsed.data.email)) {
    redirect(
      `${backBase}?ferr=${encodeURIComponent("Check the form: a valid email and a message are required.")}`,
    );
  }

  await db.insert(inboxMessages).values({
    pageId: page.id,
    name: parsed.data.name === "" ? null : parsed.data.name,
    email: parsed.data.email,
    body: parsed.data.body,
  });
  redirect(successUrl);
}

/**
 * Reply to an inbox message by email through the #130 SMTP transport.
 * Single attempt, same posture as the notification email delivery: an
 * unconfigured transport or a failed send surfaces as an error banner, a
 * successful send records replied_at + reply_body (and marks the message
 * read).
 */
export async function replyToMessageAction(formData: FormData): Promise<void> {
  if (demoGuard()) {
    redirect(`/inbox?rerr=${encodeURIComponent("This demo does not send replies.")}`);
  }
  const denied = await requireInstanceAdmin();
  if (denied) redirect(`/inbox?rerr=${encodeURIComponent("Not allowed.")}`);

  const messageId = Number(formData.get("messageId"));
  const replyText = String(formData.get("reply") ?? "").trim();
  if (
    !Number.isInteger(messageId) ||
    messageId <= 0 ||
    replyText === "" ||
    replyText.length > MESSAGE_FORM_LIMITS.reply
  ) {
    redirect(
      `/inbox?rerr=${encodeURIComponent("Write a reply first (max 4000 characters).")}`,
    );
  }

  const rows = await db
    .select({ message: inboxMessages, pageTitle: pages.title })
    .from(inboxMessages)
    .innerJoin(pages, eq(inboxMessages.pageId, pages.id))
    .where(eq(inboxMessages.id, messageId))
    .limit(1);
  const row = rows[0];
  if (!row) {
    redirect(`/inbox?rerr=${encodeURIComponent("Message not found.")}`);
  }

  const settings = await getSettings();
  const smtp = smtpSettingsFromKv(settings);
  if (!smtp) {
    redirect(
      `/inbox?rerr=${encodeURIComponent(
        "SMTP is not configured — set up Email (SMTP) on the Webhooks page first.",
      )}`,
    );
  }

  const email = buildReplyEmail(
    {
      name: row.message.name,
      email: row.message.email,
      body: row.message.body,
      pageTitle: row.pageTitle,
    },
    replyText,
  );
  const result = await deliverViaSmtp(smtp, email);
  if (!result.ok) {
    redirect(
      `/inbox?rerr=${encodeURIComponent(`Reply failed: ${result.error ?? "unknown error"}`)}`,
    );
  }

  await db
    .update(inboxMessages)
    .set({
      repliedAt: utcNowText(),
      replyBody: replyText,
      readAt: row.message.readAt ?? utcNowText(),
    })
    .where(eq(inboxMessages.id, messageId));
  revalidatePath("/inbox");
  redirect(`/inbox?sent=${messageId}`);
}

/** Mark a message read (instance-admin). */
export async function markMessageReadAction(formData: FormData): Promise<void> {
  if (demoGuard()) {
    redirect(`/inbox?rerr=${encodeURIComponent("This demo does not accept changes.")}`);
  }
  const denied = await requireInstanceAdmin();
  if (denied) redirect(`/inbox?rerr=${encodeURIComponent("Not allowed.")}`);

  const messageId = Number(formData.get("messageId"));
  if (Number.isInteger(messageId) && messageId > 0) {
    const rows = await db
      .select({ readAt: inboxMessages.readAt })
      .from(inboxMessages)
      .where(eq(inboxMessages.id, messageId))
      .limit(1);
    if (rows[0] && rows[0].readAt === null) {
      await db
        .update(inboxMessages)
        .set({ readAt: utcNowText() })
        .where(eq(inboxMessages.id, messageId));
    }
  }
  revalidatePath("/inbox");
  redirect("/inbox");
}

/** Delete an inbox message (instance-admin). */
export async function deleteMessageAction(formData: FormData): Promise<void> {
  if (demoGuard()) {
    redirect(`/inbox?rerr=${encodeURIComponent("This demo does not accept changes.")}`);
  }
  const denied = await requireInstanceAdmin();
  if (denied) redirect(`/inbox?rerr=${encodeURIComponent("Not allowed.")}`);

  const messageId = Number(formData.get("messageId"));
  if (Number.isInteger(messageId) && messageId > 0) {
    await db.delete(inboxMessages).where(eq(inboxMessages.id, messageId));
  }
  revalidatePath("/inbox");
  redirect("/inbox");
}

/** Toggle the public message form element (instance-admin, settings KV). */
export async function setMessageFormEnabledAction(formData: FormData): Promise<void> {
  if (demoGuard()) {
    redirect(`/inbox?rerr=${encodeURIComponent("This demo does not accept changes.")}`);
  }
  const denied = await requireInstanceAdmin();
  if (denied) redirect(`/inbox?rerr=${encodeURIComponent("Not allowed.")}`);

  const on = formData.get("messageFormEnabled") === "on";
  await updateSetting(MESSAGE_FORM_ENABLED_KEY, on ? "true" : "false");
  revalidatePath("/inbox");
  redirect("/inbox");
}
