/**
 * Page template gallery — the built-in starter templates (ROADMAP #15).
 *
 * Five presets named by the roadmap entry: creator, business, event,
 * portfolio and link-hub. A template seeds SECTIONS + LINKS on a page via
 * the canonical block-system seams (createSection + createLink, so every
 * seeded row is a real editable block the operator can rearrange or delete).
 * Page identity (title, bio, slug, theme) always comes from the operator —
 * templates never overwrite it.
 *
 * Pure data module: importable by client components (wizard + gallery
 * surfaces) and by tests without dragging in the server runtime. Content
 * strings here are PAGE CONTENT (data, not admin chrome) — English-only by
 * the public-pages-are-English decision; the gallery UI labels translate
 * via the `templates` locale namespace keyed by template id.
 *
 * Every URL is an https://example.com placeholder (RFC 2606 reserved) so a
 * fresh template is safe to render and publish as-is; the operator edits the
 * placeholders. Link kinds stay "url" so rendering never depends on kind
 * specific presentation before the operator has filled real data in.
 */

export const PAGE_TEMPLATE_IDS = [
  "creator",
  "business",
  "event",
  "portfolio",
  "link-hub",
] as const;

export type PageTemplateId = (typeof PAGE_TEMPLATE_IDS)[number];

export interface PageTemplateLink {
  title: string;
  url: string;
  /** Optional muted line under the card title. */
  description?: string;
  /** Render the card in the highlighted style (one primary CTA per template). */
  isHighlighted?: boolean;
}

export interface PageTemplateSection {
  title: string;
  /** Dashed lucide name rendered by the public section header (#91). */
  icon?: string;
  links: PageTemplateLink[];
}

export interface PageTemplate {
  id: PageTemplateId;
  sections: PageTemplateSection[];
}

export const PAGE_TEMPLATES: PageTemplate[] = [
  {
    id: "creator",
    sections: [
      {
        title: "Watch",
        icon: "play",
        links: [
          { title: "Latest video", url: "https://example.com/latest-video" },
          { title: "Full videos", url: "https://example.com/videos" },
          {
            title: "Behind the scenes",
            url: "https://example.com/behind-the-scenes",
          },
        ],
      },
      {
        title: "Follow",
        icon: "at-sign",
        links: [
          { title: "Instagram", url: "https://example.com/instagram" },
          { title: "TikTok", url: "https://example.com/tiktok" },
          {
            title: "Newsletter",
            url: "https://example.com/newsletter",
            description: "Monthly updates, no spam",
          },
        ],
      },
      {
        title: "Support",
        icon: "heart",
        links: [
          {
            title: "Membership",
            url: "https://example.com/membership",
            isHighlighted: true,
          },
          { title: "Tip jar", url: "https://example.com/tip-jar" },
        ],
      },
    ],
  },
  {
    id: "business",
    sections: [
      {
        title: "Explore",
        icon: "briefcase",
        links: [
          { title: "Our services", url: "https://example.com/services" },
          { title: "Products", url: "https://example.com/products" },
          { title: "Case studies", url: "https://example.com/case-studies" },
        ],
      },
      {
        title: "Visit",
        icon: "map-pin",
        links: [
          {
            title: "Book an appointment",
            url: "https://example.com/booking",
            isHighlighted: true,
          },
          { title: "Directions", url: "https://example.com/directions" },
        ],
      },
      {
        title: "Connect",
        icon: "mail",
        links: [
          { title: "Contact form", url: "https://example.com/contact" },
          { title: "LinkedIn", url: "https://example.com/linkedin" },
        ],
      },
    ],
  },
  {
    id: "event",
    sections: [
      {
        title: "Event",
        icon: "calendar-days",
        links: [
          {
            title: "Get tickets",
            url: "https://example.com/tickets",
            isHighlighted: true,
          },
          { title: "Full schedule", url: "https://example.com/schedule" },
          { title: "Venue map", url: "https://example.com/venue" },
        ],
      },
      {
        title: "Good to know",
        icon: "info",
        links: [
          { title: "FAQ", url: "https://example.com/faq" },
          { title: "Travel and parking", url: "https://example.com/travel" },
        ],
      },
      {
        title: "Stay in touch",
        icon: "bell",
        links: [
          { title: "Get updates", url: "https://example.com/updates" },
          { title: "Community chat", url: "https://example.com/community" },
        ],
      },
    ],
  },
  {
    id: "portfolio",
    sections: [
      {
        title: "Work",
        icon: "palette",
        links: [
          { title: "Latest project", url: "https://example.com/latest-project" },
          { title: "Gallery", url: "https://example.com/gallery" },
          { title: "Case studies", url: "https://example.com/case-studies" },
        ],
      },
      {
        title: "About",
        icon: "user",
        links: [
          { title: "About me", url: "https://example.com/about" },
          { title: "Resume", url: "https://example.com/resume" },
        ],
      },
      {
        title: "Hire me",
        icon: "send",
        links: [
          {
            title: "Start a project",
            url: "https://example.com/contact",
            isHighlighted: true,
          },
          {
            title: "Commission info",
            url: "https://example.com/commissions",
          },
        ],
      },
    ],
  },
  {
    id: "link-hub",
    sections: [
      {
        title: "Around the web",
        icon: "link",
        links: [
          { title: "Website", url: "https://example.com" },
          { title: "Blog", url: "https://example.com/blog" },
          { title: "Podcast", url: "https://example.com/podcast" },
          { title: "YouTube", url: "https://example.com/youtube" },
        ],
      },
      {
        title: "More",
        icon: "sparkles",
        links: [
          {
            title: "Newsletter",
            url: "https://example.com/newsletter",
            isHighlighted: true,
          },
          { title: "Shop", url: "https://example.com/shop" },
          { title: "Community", url: "https://example.com/community" },
        ],
      },
    ],
  },
];

/** Look up a template by id; null for unknown ids (fail closed at callers). */
export function getPageTemplate(id: string): PageTemplate | null {
  return PAGE_TEMPLATES.find((t) => t.id === id) ?? null;
}

/** Total seeded link count — gallery card metadata. */
export function templateLinkCount(template: PageTemplate): number {
  return template.sections.reduce((n, s) => n + s.links.length, 0);
}
