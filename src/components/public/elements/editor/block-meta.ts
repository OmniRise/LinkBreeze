/**
 * Editable-block metadata (inline page editor, v2 arc).
 *
 * The edit-mode UI (drag handles, quick-edit sheets) is client chrome
 * rendered AROUND server-rendered block content — the block nodes never
 * cross to the client (registry renderers may be server components with
 * server-only data, e.g. the GitHub repo embed). What crosses instead is
 * this plain metadata list, one entry per flow/header block, carrying
 * exactly the fields the editor chrome needs to identify, reorder and
 * quick-edit a block. Pure module — shared by the public page (server)
 * and the editor shell (client).
 */

export type EditableBlockKind = "link" | "form" | "section_header";

export interface EditableBlockMeta {
  /** Stable dnd/React id: `link:<id>` | `form:<id>` | `section_header:<id>`. */
  key: string;
  kind: EditableBlockKind;
  /** Block id (links, form id) or section id (header). */
  id: number;
  sectionId: number | null;
  orderIndex: number;
  /** Links only — inactive blocks render muted with a show affordance. */
  isActive: boolean;
  /** Display title (header title, form title, link title; "" for dividers). */
  title: string;
  /** Link kind (url/email/embed/calendar/divider/...) or "form". */
  blockType: string;
  /** Destination for url-carrying link kinds ("" when none). */
  url: string;
}
