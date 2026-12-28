import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { inboxMessages, pages } from "@/db/schema";
import { getSession } from "@/lib/auth";
import { MESSAGE_FORM_ENABLED_KEY } from "@/lib/inbox-message";
import { getCapabilitiesForUser, getSetting } from "@/server/queries";
import {
  deleteMessageAction,
  markMessageReadAction,
  replyToMessageAction,
  setMessageFormEnabledAction,
} from "@/server/actions/messages";

export const dynamic = "force-dynamic";

/**
 * Inbox admin page (#10, async messaging inbox): every visitor message from
 * the public message form, newest first. Instance-admin gated — the reply
 * action sends email through the #130 SMTP transport and needs the SMTP
 * credentials surface on the Webhooks page.
 *
 * Server-rendered with no client JavaScript: each message folds open via
 * <details>, and reply / mark-read / delete are plain server-action forms
 * whose feedback comes back through ?sent=/?rerr= (the intake-forms
 * progressive-enhancement contract, admin side).
 */
export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string; rerr?: string }>;
}) {
  const { sent, rerr } = await searchParams;
  const session = await getSession();
  if (!session) redirect("/login");

  const { caps } = await getCapabilitiesForUser(session.userId);
  if (!caps.manageInstance) redirect("/dashboard");

  const t = await getTranslations("inbox");
  const [messages, messageFormEnabled] = await Promise.all([
    db
      .select({
        message: inboxMessages,
        pageTitle: pages.title,
        pageSlug: pages.slug,
      })
      .from(inboxMessages)
      .innerJoin(pages, eq(inboxMessages.pageId, pages.id))
      .orderBy(desc(inboxMessages.createdAt), desc(inboxMessages.id))
      .limit(200),
    getSetting(MESSAGE_FORM_ENABLED_KEY),
  ]);
  const formOn = messageFormEnabled === "true";
  const unreadCount = messages.filter((m) => m.message.readAt === null).length;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t("title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>

      {/* Message form toggle — the element on public pages (settings KV). */}
      <section className="rounded-lg border border-border bg-card p-4">
        <form action={setMessageFormEnabledAction} className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              name="messageFormEnabled"
              defaultChecked={formOn}
              className="size-4"
            />
            {t("enableForm")}
          </label>
          <p className="text-sm text-muted-foreground">{t("enableHint")}</p>
          <div>
            <button
              type="submit"
              className="rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-accent hover:text-accent-foreground"
            >
              {t("save")}
            </button>
          </div>
        </form>
      </section>

      {sent ? (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-sm text-emerald-600 dark:text-emerald-400">
          {t("replySent")}
        </p>
      ) : null}
      {rerr ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {String(rerr)}
        </p>
      ) : null}

      <section className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold tracking-tight">{t("messages")}</h2>
          {unreadCount > 0 ? (
            <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
              {t("unreadCount", { count: unreadCount })}
            </span>
          ) : null}
        </div>

        {messages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-8 text-center">
            <p className="text-sm font-medium">{t("empty")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t("emptyHint")}</p>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {messages.map(({ message, pageTitle, pageSlug }) => {
              const isUnread = message.readAt === null;
              const hasReplied = message.repliedAt !== null;
              const summary =
                message.body.length > 120
                  ? `${message.body.slice(0, 120)}…`
                  : message.body;
              return (
                <li key={message.id}>
                  <details
                    open={isUnread}
                    className="rounded-lg border border-border bg-card"
                  >
                    <summary className="flex cursor-pointer flex-col gap-1 p-4 text-sm">
                      <span className="flex flex-wrap items-center gap-2">
                        {isUnread ? (
                          <span
                            aria-label={t("unread")}
                            className="inline-block size-2 rounded-full bg-accent"
                          />
                        ) : null}
                        <span className="font-medium">
                          {message.name?.trim() || message.email}
                        </span>
                        {message.name?.trim() ? (
                          <span className="text-muted-foreground">
                            {message.email}
                          </span>
                        ) : null}
                        {hasReplied ? (
                          <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                            {t("replied")}
                          </span>
                        ) : null}
                        <span className="ml-auto text-xs text-muted-foreground">
                          {message.createdAt}
                        </span>
                      </span>
                      <span className="text-muted-foreground">{summary}</span>
                      <span className="text-xs text-muted-foreground">
                        {t("onPage", { page: pageTitle || pageSlug })}
                      </span>
                    </summary>

                    <div className="flex flex-col gap-4 border-t border-border p-4">
                      <blockquote className="whitespace-pre-wrap rounded-md bg-muted/50 p-3 text-sm">
                        {message.body}
                      </blockquote>

                      {hasReplied && message.replyBody ? (
                        <div className="flex flex-col gap-1">
                          <p className="text-sm font-medium">{t("replyLabel")}</p>
                          <blockquote className="whitespace-pre-wrap rounded-md border border-border p-3 text-sm text-muted-foreground">
                            {message.replyBody}
                          </blockquote>
                        </div>
                      ) : (
                        <form action={replyToMessageAction} className="flex flex-col gap-2">
                          <input type="hidden" name="messageId" value={message.id} />
                          <label className="text-sm font-medium" htmlFor={`reply-${message.id}`}>
                            {t("replyLabel")}
                          </label>
                          <textarea
                            id={`reply-${message.id}`}
                            name="reply"
                            required
                            rows={4}
                            maxLength={4000}
                            placeholder={t("replyPlaceholder")}
                            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent"
                          />
                          <div>
                            <button
                              type="submit"
                              className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
                            >
                              {t("send")}
                            </button>
                          </div>
                        </form>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        {isUnread ? (
                          <form action={markMessageReadAction}>
                            <input type="hidden" name="messageId" value={message.id} />
                            <button
                              type="submit"
                              className="rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-accent hover:text-accent-foreground"
                            >
                              {t("markRead")}
                            </button>
                          </form>
                        ) : null}
                        <form action={deleteMessageAction}>
                          <input type="hidden" name="messageId" value={message.id} />
                          <button
                            type="submit"
                            className="rounded-md border border-destructive/40 px-3 py-1.5 text-sm font-medium text-destructive hover:bg-destructive/10"
                          >
                            {t("delete")}
                          </button>
                        </form>
                      </div>
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
