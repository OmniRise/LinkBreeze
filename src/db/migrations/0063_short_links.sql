-- 0063: standalone link shortener (roadmap "Next").
-- NOTE: 0063 is claimed THREE ways across campaign branches (0063_link_goals,
-- 0063_smart_ordering, this file) — renumber at sequential merge per
-- ROADMAP-QUEUE.md (first-lander keeps 0063; the next takes 0064, then 0065).
-- Short links are INDEPENDENT of page blocks: any URL shortened to a /s/
-- slug (served through /go/<slug> for the shared redirect pipeline),
-- with aggregate click counts and a free-form channel label for social
-- posts and ads. No visitor-level rows — the privacy posture stays
-- aggregate-only for this surface.
CREATE TABLE short_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    channel TEXT NOT NULL DEFAULT '',
    clicks_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX short_links_channel_idx ON short_links (channel);
