import * as React from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getLink, getPageById } from "@/server/queries";
import { isSlugServedOnHost } from "@/server/domains";
import { pickRequestHost } from "@/lib/host-routing";
import {
  parseCalendarLinkConfig,
  buildGoogleCalendarUrl,
  buildOutlookUrl,
} from "@/lib/calendar-ics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

/**
 * Server-rendered calendar page (v1.7 calendar links, click behavior "page").
 * Zero client JavaScript: a static summary of the event plus three links —
 * the generated .ics download (same artifact the direct-download click
 * behavior serves) and the Google Calendar / Outlook deep links, built
 * server-side with the event's FIXED timezone. English-only like every
 * public surface.
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const link = /^\d+$/.test(id) ? await getLink(Number(id)) : null;
  if (!link || link.type !== "calendar") return { title: "Event" };
  return { title: link.title };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "14:00" from a wall time; "14:00–15:00" when an end is set. */
function timeRange(start: string, end: string | null): string {
  const t = (w: string) => w.slice(11, 16);
  return end ? `${t(start)}–${t(end)}` : t(start);
}

export default async function CalendarPage({ params }: PageProps) {
  const { id } = await params;
  const link = /^\d+$/.test(id) ? await getLink(Number(id)) : null;
  const config = link && link.type === "calendar" ? parseCalendarLinkConfig(link.calendarConfig) : null;
  if (!link || !config) notFound();

  const page = await getPageById(link.pageId);
  if (!page) notFound();

  // Same host-lock as the public page and /api/vcard: on an exclusive
  // custom domain, only that domain's own page's artifacts resolve.
  const h = await headers();
  const requestHost = pickRequestHost(
    h.get("x-forwarded-host"),
    h.get("host"),
    process.env.LINKBREEZE_TRUST_X_FORWARDED_HOST === "true",
  );
  if (!(await isSlugServedOnHost(requestHost, page.slug))) notFound();

  const icsHref = `/api/calendar/${encodeURIComponent(page.slug)}?link=${link.id}`;
  const deepLinks = [
    buildGoogleCalendarUrl({
      title: link.title,
      start: config.start,
      end: config.end,
      timezone: config.timezone,
      description: link.description,
      location: config.location,
    }),
    buildOutlookUrl({
      title: link.title,
      start: config.start,
      end: config.end,
      timezone: config.timezone,
      description: link.description,
      location: config.location,
    }),
  ];
  const [googleUrl, outlookUrl] = deepLinks;

  const [datePart] = config.start.split("T");
  const [y, mo, d] = datePart.split("-");
  const dateLabel = `${MONTHS[Number(mo) - 1]} ${Number(d)}, ${y}`;

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#0a0820",
        color: "#eaeaea",
        fontFamily: "system-ui, sans-serif",
        padding: "24px",
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "420px",
          background: "rgba(255,255,255,0.06)",
          border: "1px solid rgba(167,139,250,0.16)",
          borderRadius: "16px",
          padding: "28px",
          textAlign: "center",
        }}
      >
        <p style={{ margin: "0 0 4px", fontSize: "13px", letterSpacing: "0.08em", color: "#a78bfa", fontWeight: 700 }}>
          {dateLabel}
        </p>
        <h1 style={{ margin: "0 0 8px", fontSize: "22px", lineHeight: "1.3" }}>{link.title}</h1>
        <p style={{ margin: "0 0 4px", fontSize: "15px", color: "rgba(234,234,234,0.75)" }}>
          {timeRange(config.start, config.end)} ({config.timezone})
        </p>
        {config.location ? (
          <p style={{ margin: "0 0 4px", fontSize: "14px", color: "rgba(234,234,234,0.75)" }}>
            {config.location}
          </p>
        ) : null}
        {link.description ? (
          <p style={{ margin: "12px 0 0", fontSize: "14px", color: "rgba(234,234,234,0.75)", whiteSpace: "pre-line" }}>
            {link.description}
          </p>
        ) : null}

        <div style={{ marginTop: "24px", display: "flex", flexDirection: "column", gap: "10px" }}>
          <a
            href={icsHref}
            style={{
              display: "block",
              padding: "12px 16px",
              borderRadius: "12px",
              background: "#533fd6",
              color: "#ffffff",
              textDecoration: "none",
              fontWeight: 600,
              fontSize: "15px",
            }}
          >
            Add to calendar (.ics)
          </a>
          {googleUrl ? (
            <a
              href={googleUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              style={{
                display: "block",
                padding: "12px 16px",
                borderRadius: "12px",
                border: "1px solid rgba(167,139,250,0.35)",
                color: "#eaeaea",
                textDecoration: "none",
                fontWeight: 600,
                fontSize: "15px",
              }}
            >
              Google Calendar
            </a>
          ) : null}
          {outlookUrl ? (
            <a
              href={outlookUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              style={{
                display: "block",
                padding: "12px 16px",
                borderRadius: "12px",
                border: "1px solid rgba(167,139,250,0.35)",
                color: "#eaeaea",
                textDecoration: "none",
                fontWeight: 600,
                fontSize: "15px",
              }}
            >
              Outlook
            </a>
          ) : null}
        </div>
      </div>
    </main>
  );
}
