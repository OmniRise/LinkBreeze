/**
 * Guided visitor flows (roadmap #19) — pure core.
 *
 * A flow is a small decision tree the operator authors in the link dialog:
 * ordered screens, each holding option buttons. An option either ADVANCES
 * the visitor to a chosen screen (`next`) or sends them to an external
 * http(s) destination (`url`). The public page renders ONE screen at a
 * time; the visitor's position lives in the URL (`?f=<id>&s=<step>&o=<opt>`
 * on the page, the same `s`/`o` pair on `/go`), so navigation is plain
 * server-rendered anchors — zero client JavaScript, back-button and
 * deep-link safe.
 *
 * Storage: canonical JSON in content_json under `flowConfig` (feed/product
 * precedent — no new links column, no migration). Indices are positional
 * by design: flow anchors are regenerated from the current config at
 * render time, unlike CTA buttons whose /go URLs get printed and shared.
 *
 * Everything here is pure and fixture-testable — no DB imports, safe for
 * client bundles (the link dialog reuses the schema + helpers).
 */
import { z } from "zod";
import { isAllowedLinkUrl } from "@/lib/link-url";

/** Hard caps — tap-target sanity and config-size bounds. */
export const FLOW_MAX_STEPS = 8;
export const FLOW_MAX_OPTIONS = 10;
export const FLOW_STEP_TITLE_MAX = 120;
export const FLOW_OPTION_LABEL_MAX = 80;
export const FLOW_OPTION_URL_MAX = 2048;

export interface FlowOption {
  label: string;
  /** Terminal destination — http(s); null on advancing options. */
  url: string | null;
  /** Index of the screen this option advances to; null on terminal options. */
  next: number | null;
}

export interface FlowStep {
  title: string;
  options: FlowOption[];
}

export interface FlowConfig {
  v: 1;
  steps: FlowStep[];
}

/** Raw shape of one submitted option (values unvalidated). */
const rawOptionSchema = z.object({
  label: z.unknown().optional(),
  url: z.unknown().optional(),
  next: z.unknown().optional(),
});

/** Raw shape of one submitted screen. */
const rawStepSchema = z.object({
  title: z.unknown().optional(),
  options: z.unknown().optional(),
});

/** Clamp helper: unknown → trimmed string, sliced to max. */
function clampString(value: unknown, max: number): string {
  const s = typeof value === "string" ? value.trim() : "";
  return s.slice(0, max);
}

/** http(s)-only guard for terminal option URLs (same bar as variant B). */
function validOptionUrl(value: unknown): string | null {
  const raw = typeof value === "string" ? value.trim().slice(0, FLOW_OPTION_URL_MAX) : "";
  if (!raw) return null;
  return isAllowedLinkUrl("url", raw) ? raw : null;
}

/**
 * Defensive normalize. Drops empty options (no label), options whose url is
 * not http(s), options whose screen target is out of range or
 * self-referential, and screens left with no options. When both url and
 * next are present the URL wins (deterministic; the dialog never produces
 * both). Screen indices are validated in SUBMITTED space and remapped to
 * OUTPUT positions (a fixpoint pass — dropping a dead screen can strand
 * options that pointed at it, so the pass repeats until stable; ≤8 screens
 * bounds the loop). Never throws: bad JSON / bad entries degrade to null
 * (no flow).
 */
export function normalizeFlowConfig(input: unknown): FlowConfig | null {
  let raw: unknown = input;
  if (typeof input === "string") {
    if (!input.trim()) return null;
    try {
      raw = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const stepsRaw = (raw as { steps?: unknown }).steps;
  const list = Array.isArray(stepsRaw) ? stepsRaw : [];
  if (list.length === 0) return null;

  // Pass 1 — collect valid options per submitted screen (submitted indices
  // preserved; screens with no valid options are dropped immediately).
  const submitted: Array<{ title: string; options: Array<{ label: string; url: string | null; nextRaw: number | null }> }> = [];
  for (const item of list.slice(0, FLOW_MAX_STEPS)) {
    const parsed = rawStepSchema.safeParse(item);
    if (!parsed.success) {
      submitted.push({ title: "", options: [] });
      continue;
    }
    const stepData = parsed.data as { title?: unknown; options?: unknown };
    const title = clampString(stepData.title, FLOW_STEP_TITLE_MAX);
    const rawOptions = Array.isArray(stepData.options) ? stepData.options : [];
    const options: Array<{ label: string; url: string | null; nextRaw: number | null }> = [];
    for (const opt of rawOptions.slice(0, FLOW_MAX_OPTIONS)) {
      const optParsed = rawOptionSchema.safeParse(opt);
      if (!optParsed.success) continue;
      const optData = optParsed.data as { label?: unknown; url?: unknown; next?: unknown };
      const label = clampString(optData.label, FLOW_OPTION_LABEL_MAX);
      if (!label) continue;
      const url = validOptionUrl(optData.url);
      if (url) {
        options.push({ label, url, nextRaw: null });
        continue;
      }
      // Strict target coercion: numeric or numeric-string only — a null
      // target must NOT coerce (Number(null) === 0 would invent screen 0).
      const rawNext = optData.next;
      const nextRaw =
        typeof rawNext === "number"
          ? rawNext
          : typeof rawNext === "string" && rawNext.trim() !== ""
            ? Number(rawNext)
            : NaN;
      options.push(
        Number.isInteger(nextRaw) && nextRaw >= 0 && nextRaw < list.length
          ? { label, url: null, nextRaw }
          : { label, url: null, nextRaw: null }, // dangling target: dropped below
      );
    }
    submitted.push({ title, options });
  }

  // Pass 2 — fixpoint: a screen survives while it still has at least one
  // option that is terminal or points at another surviving screen; an
  // option pointing at a dead screen (or at itself) dies with it.
  const alive = new Set(submitted.flatMap((s, i) => (s.options.some((o) => o.url !== null || o.nextRaw !== null) ? [i] : [])));
  let changed = true;
  while (changed) {
    changed = false;
    const aliveList = [...alive].sort((a, b) => a - b);
    for (const idx of aliveList) {
      const screen = submitted[idx];
      const survivors = screen.options.filter(
        (o) => o.url !== null || (o.nextRaw !== null && o.nextRaw !== idx && alive.has(o.nextRaw)),
      );
      if (survivors.length !== screen.options.length) {
        screen.options = survivors;
        changed = true;
      }
      if (screen.options.length === 0) {
        alive.delete(idx);
        changed = true;
      }
    }
  }

  // Build the output with screen indices remapped to output positions.
  const aliveList = [...alive].sort((a, b) => a - b);
  const outputPos = new Map(aliveList.map((idx, out) => [idx, out]));
  const steps: FlowStep[] = aliveList.map((idx) => ({
    title: submitted[idx].title,
    options: submitted[idx].options.map((o) => ({
      label: o.label,
      url: o.url,
      next: o.nextRaw !== null ? (outputPos.get(o.nextRaw) ?? null) : null,
    })),
  }));
  if (steps.length === 0) return null;
  return { v: 1, steps };
}

/**
 * Parse a stored flowConfig string. Malformed/tampered JSON degrades to
 * NULL (no flow) — restore and serving never crash on a bad config.
 */
export function parseFlowConfig(raw: string | null): FlowConfig | null {
  if (!raw) return null;
  return normalizeFlowConfig(raw);
}

/**
 * Canonical encode for the write paths (dialog action, REST). Accepts the
 * raw draft (string or object); returns the canonical JSON string, or NULL
 * when nothing valid remains (the row stores null = no flow).
 */
export function encodeFlowConfig(input: unknown): string | null {
  const config = normalizeFlowConfig(input);
  return config ? JSON.stringify(config) : null;
}

/**
 * The screen an advancing option leads to. Strict bounds: out-of-range
 * step/option indices and terminal (url) options yield null — the caller
 * falls back to screen 0 rather than ever rendering a broken state.
 */
export function resolveFlowAdvance(
  config: FlowConfig,
  stepIdx: number,
  optionIdx: number,
): number | null {
  const step = config.steps[stepIdx];
  if (!step) return null;
  const option = step.options[optionIdx];
  if (!option || option.next === null) return null;
  return option.next >= 0 && option.next < config.steps.length ? option.next : null;
}

/**
 * The external target of a terminal option. Strict bounds; null when the
 * addressed option advances or does not exist (the /go branch degrades to
 * the page instead of redirecting into nothing).
 */
export function resolveFlowOptionUrl(
  config: FlowConfig,
  stepIdx: number,
  optionIdx: number,
): string | null {
  const step = config.steps[stepIdx];
  if (!step) return null;
  const option = step.options[optionIdx];
  return option?.url ?? null;
}
