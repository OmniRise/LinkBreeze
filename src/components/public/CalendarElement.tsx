import type { LinkRow } from "@/server/queries";
import type { ThemeInput } from "@/lib/theme-tokens";
import { revealAnimationStyle } from "@/lib/theme-tokens";
import { parseCalendarLinkConfig } from "@/lib/calendar-ics";
import { LinkCard } from "@/components/public/LinkCard";
import { resolveCalendarHref } from "@/components/public/build-link-card";

interface CalendarElementProps {
  link: LinkRow;
  theme: ThemeInput;
  /** Stagger delay for this element, resolved by the page's flow. */
  baseDelayMs?: number;
  pageSlug?: string | null;
  /** Resolved theme animation type — drives the icon-style reveal. */
  animationType?: string;
}

/** English month abbreviations keyed by wall-time month (public pages are English-only). */
const MONTH_ABBR = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/**
 * Calendar element (v1.7): server-generated add-to-calendar action.
 * Zero client JavaScript — both display styles are pure server markup.
 *
 * Owner display toggle (stored in the link's calendar_config):
 *   - "card": the regular themed link card (same builder, skins, hover and
 *     reveal treatment as every other card; the href resolves to the
 *     owner-chosen .ics download or the calendar page).
 *   - "icon": a compact calendar-icon style — a themed tile showing the
 *     event's day-of-month with the title beneath it.
 *
 * A missing/malformed config falls back to the plain themed card, never a
 * crash — the same defensive parse the .ics route applies.
 */
export function CalendarElement({
  link,
  theme,
  baseDelayMs = 0,
  pageSlug,
  animationType,
}: CalendarElementProps) {
  const config = parseCalendarLinkConfig(link.calendarConfig);
  if (!config || config.display !== "icon") {
    // Themed card: the exact LinkCard path every other card uses (delay and
    // theme arrive through the element render context).
    return (
      <LinkCard
        link={link}
        index={0}
        baseDelayMs={baseDelayMs}
        theme={theme}
        pageSlug={pageSlug}
      />
    );
  }

  // Icon style: themed calendar tile (event start day-of-month) + title.
  const [, month, dayRaw] = config.start.split("-");
  const monthAbbr = MONTH_ABBR[Number(month) - 1] ?? "";
  const day = dayRaw.slice(0, 2);
  const href = resolveCalendarHref(link, pageSlug);
  const hoverEffect = theme.hoverEffect || theme.animationType || "lift";
  const reveal = revealAnimationStyle(animationType, baseDelayMs);

  return (
    <a
      href={href}
      aria-label={link.title}
      className="lb-link-card"
      data-hover={hoverEffect}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "8px",
        width: "fit-content",
        margin: "0 auto calc(var(--lb-spacing))",
        padding: "var(--lb-btn-padding-y) var(--lb-btn-padding-x)",
        textDecoration: "none",
        color: "var(--lb-text)",
        background: "var(--lb-card-bg)",
        border: "var(--lb-border-width) solid var(--lb-card-border)",
        borderRadius: "var(--lb-card-radius)",
        fontFamily: "var(--lb-card-font,inherit)",
        transition: "transform .18s ease,box-shadow .18s ease,border-color .18s ease",
        ...(reveal ?? {}),
      }}
    >
      <span
        aria-hidden="true"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          width: "64px",
          height: "64px",
          borderRadius: "calc(var(--lb-card-radius) * 0.6)",
          border: "1px solid var(--lb-card-border)",
          background: "color-mix(in srgb, var(--lb-accent) 10%, transparent)",
          color: "var(--lb-text)",
        }}
      >
        <span
          style={{
            fontSize: "10px",
            fontWeight: "700",
            letterSpacing: "0.08em",
            color: "var(--lb-accent)",
          }}
        >
          {monthAbbr}
        </span>
        <span style={{ fontSize: "24px", fontWeight: "700", lineHeight: "1.1" }}>{day}</span>
      </span>
      <span style={{ fontSize: "var(--lb-font-size)", fontWeight: "var(--lb-font-weight)" }}>
        {link.title}
      </span>
      {link.description ? (
        <span
          style={{
            fontSize: "calc(var(--lb-font-size) - 2px)",
            color: "var(--lb-text-muted)",
            textAlign: "center",
            maxWidth: "240px",
          }}
        >
          {link.description}
        </span>
      ) : null}
    </a>
  );
}
