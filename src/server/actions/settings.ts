"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { demoGuard } from "@/lib/demo-guard";
import {
  type ActionResult,
  validationError,
} from "@/lib/errors";
import { requireInstanceAdmin } from "@/server/access";
import { updateSetting as updateSettingQuery } from "@/server/queries";
import {
  ANALYTICS_PROVIDER_IDS,
  AnalyticsConfigError,
  isAnalyticsProviderId,
  validateAnalyticsProviderConfig,
} from "@/lib/analytics-providers";
import { isValidEmailRecipient } from "@/lib/notifications/email";
import {
  CaptureForwardConfigError,
  validateCaptureForwardConfig,
} from "@/lib/capture-forward";
import { runCaptureForwardTest } from "@/server/capture-forward";


const settingsSchema = z.object({
  slug: z
    .string()
    .min(1, "Slug is required")
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/, "Slug may only contain letters, numbers, hyphens and underscores"),
  title: z.string().max(120).optional().default(""),
  description: z.string().max(300).optional().default(""),
  footerText: z.string().max(200).optional().default(""),
  analyticsScript: z.string().max(2000).optional().default(""),
  customCss: z.string().max(10000).optional().default(""),
  emailCapture: z.string().optional().default(""),
  faviconUrl: z.string().max(500).optional().default(""),
  activeThemeId: z.string().optional().nullable(),
  consentText: z.string().max(500).optional().default(""),
  searchEngineHidden: z.enum(["true", "false"]).optional().default("false"),
  // Structured analytics (v1.7): instance-wide default provider + JSON
  // config (settings KV). Per-page selections override these.
  analyticsDefaultProvider: z.enum(["", "off", ...ANALYTICS_PROVIDER_IDS]).optional().default(""),
  // 8000: custom snippet mode stores up to 2000 raw chars JSON-escaped.
  analyticsDefaultConfig: z.string().max(8000).optional().default(""),
});

export async function updateSettings(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  // #124: capability gate — the role ROW decides, not the session hint.
  const denied = await requireInstanceAdmin();
  if (denied) return denied;

  const parsed = settingsSchema.safeParse({
    slug: formData.get("slug"),
    title: formData.get("title") || "",
    description: formData.get("description") || "",
    footerText: formData.get("footerText") || "",
    analyticsScript: formData.get("analyticsScript") || "",
    customCss: formData.get("customCss") || "",
    emailCapture: formData.get("emailCapture") === "on" ? "true" : "false",
    faviconUrl: formData.get("faviconUrl") || "",
    activeThemeId: formData.get("activeThemeId") || undefined,
    consentText: formData.get("consentText") || "",
    searchEngineHidden: formData.get("searchEngineHidden") === "true" ? "true" : "false",
    analyticsDefaultProvider: formData.get("analyticsDefaultProvider") || "",
    analyticsDefaultConfig: formData.get("analyticsDefaultConfig") || "",
  });
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? "Invalid input");
  }

  const d = parsed.data;
  // Presence-aware: only write the fields this form actually submitted.
  // Settings are split across tabs (General / Integration / Appearance) —
  // saving one tab must not blank the others.
  const has = (key: string) => formData.has(key);
  if (has("slug")) await updateSettingQuery("slug", d.slug);
  if (has("title")) await updateSettingQuery("title", d.title);
  if (has("description")) await updateSettingQuery("description", d.description);
  if (has("footerText")) await updateSettingQuery("footerText", d.footerText);
  if (has("analyticsScript")) await updateSettingQuery("analyticsScript", d.analyticsScript);
  if (has("customCss")) await updateSettingQuery("customCss", d.customCss);
  if (has("emailCapture")) await updateSettingQuery("emailCapture", d.emailCapture);
  if (has("faviconUrl")) await updateSettingQuery("faviconUrl", d.faviconUrl);
  if (has("consentText")) await updateSettingQuery("consentText", d.consentText);
  if (has("searchEngineHidden")) await updateSettingQuery("searchEngineHidden", d.searchEngineHidden);
  // Structured analytics (v1.7): validate + normalize before the KV write so
  // the stored config is always the registry's normalized JSON (or empty).
  if (has("analyticsDefaultProvider") || has("analyticsDefaultConfig")) {
    const provider = d.analyticsDefaultProvider;
    let valueToStore = "";
    if (isAnalyticsProviderId(provider)) {
      let rawConfig: unknown = null;
      if (d.analyticsDefaultConfig.trim() !== "") {
        try {
          rawConfig = JSON.parse(d.analyticsDefaultConfig);
        } catch {
          return validationError("Analytics provider config must be valid JSON");
        }
      }
      try {
        const validated = validateAnalyticsProviderConfig(provider, rawConfig);
        valueToStore = JSON.stringify(validated);
      } catch (err) {
        return validationError(
          err instanceof AnalyticsConfigError ? err.message : "Invalid analytics provider config",
        );
      }
    }
    if (has("analyticsDefaultProvider")) {
      await updateSettingQuery("analyticsDefaultProvider", provider);
    }
    if (has("analyticsDefaultConfig")) {
      await updateSettingQuery("analyticsDefaultConfig", valueToStore);
    }
  }

  // Persist active theme if provided.
  if (d.activeThemeId) {
    const id = Number(d.activeThemeId);
    if (!Number.isNaN(id)) {
      const { setActiveTheme } = await import("@/server/queries");
      await setActiveTheme(id);
    }
  }

  revalidatePath("/settings");
  revalidatePath("/");
  return { success: true };
}

// ─── Session lifetime — global defaults (#124 follow-up) ────────────────────

const sessionLimitsSchema = z.object({
  sessionIdleMinutes: z
    .union([z.literal(""), z.string()])
    .nullish()
    .transform((v) => (v === "" || v == null ? null : Number(v)))
    .pipe(z.number("Invalid idle minutes").int("Invalid idle minutes").positive("Idle minutes must be positive").max(60 * 24 * 365, "Idle minutes too large").nullable()),
  sessionMaxHours: z
    .union([z.literal(""), z.string()])
    .nullish()
    .transform((v) => (v === "" || v == null ? null : Number(v)))
    .pipe(z.number("Invalid max hours").int("Invalid max hours").positive("Max hours must be positive").max(24 * 365 * 5, "Max hours too large").nullable()),
});

/** Global defaults (Settings → Security). Empty = built-in defaults. */
export async function saveSessionLimitsAction(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const denied = await requireInstanceAdmin();
  if (denied) return denied;

  const parsed = sessionLimitsSchema.safeParse({
    sessionIdleMinutes: formData.get("sessionIdleMinutes"),
    sessionMaxHours: formData.get("sessionMaxHours"),
  });
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? "Invalid input");
  }
  const { sessionIdleMinutes, sessionMaxHours } = parsed.data;
  if (sessionIdleMinutes != null) await updateSettingQuery("sessionIdleMinutes", String(sessionIdleMinutes));
  if (sessionMaxHours != null) await updateSettingQuery("sessionMaxHours", String(sessionMaxHours));
  const { recordAudit } = await import("@/server/audit");
  await recordAudit("settings.updated", "sessionLifetime", { sessionIdleMinutes, sessionMaxHours });
  revalidatePath("/settings");
  return { success: true };
}

// ─── Outbound email transport (#130) — settings KV ──────────────────────────

const smtpSchema = z.object({
  smtpHost: z.string().max(255).optional().default(""),
  smtpPort: z.string().max(5).optional().default(""),
  smtpUser: z.string().max(320).optional().default(""),
  smtpPass: z.string().max(1024).optional().default(""),
  smtpFrom: z.string().max(320).optional().default(""),
});

/**
 * SMTP transport config for the Email (SMTP) notification provider (#130).
 * Writes the settings KV (smtpHost/smtpPort/smtpUser/smtpPass/smtpFrom);
 * the Webhooks page's SMTP card is the only caller. Instance-admin gated.
 * Empty host+from clears the transport (email deliveries then report
 * "SMTP is not configured"); a PARTIAL transport (host without a valid
 * from, or from without a host) is rejected so a half-saved form can never
 * look configured.
 */
export async function saveSmtpSettingsAction(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const denied = await requireInstanceAdmin();
  if (denied) return denied;

  const parsed = smtpSchema.safeParse({
    smtpHost: formData.get("smtpHost"),
    smtpPort: formData.get("smtpPort"),
    smtpUser: formData.get("smtpUser"),
    smtpPass: formData.get("smtpPass"),
    smtpFrom: formData.get("smtpFrom"),
  });
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? "Invalid input");
  }
  const d = parsed.data;
  const host = d.smtpHost.trim();
  const from = d.smtpFrom.trim();
  const portRaw = d.smtpPort.trim();

  if (host !== "" && !isValidEmailRecipient(from)) {
    return validationError("From address must be a valid email address");
  }
  if (host === "" && from !== "") {
    return validationError("SMTP host is required when a from address is set");
  }
  if (portRaw !== "") {
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return validationError("SMTP port must be a number between 1 and 65535");
    }
  }

  // Presence-aware writes (same contract as updateSettings): the SMTP card
  // submits all five fields together, but a future caller may send less.
  if (formData.has("smtpHost")) await updateSettingQuery("smtpHost", host);
  if (formData.has("smtpPort")) await updateSettingQuery("smtpPort", portRaw);
  if (formData.has("smtpUser")) await updateSettingQuery("smtpUser", d.smtpUser.trim());
  if (formData.has("smtpPass")) await updateSettingQuery("smtpPass", d.smtpPass);
  if (formData.has("smtpFrom")) await updateSettingQuery("smtpFrom", from);

  revalidatePath("/webhooks");
  return { success: true };
}

// ─── Capture forwarding (#12) — settings KV ──────────────────────────────────

const captureForwardSchema = z.object({
  captureForwardProvider: z.enum(["", "webhook", "listmonk"]),
  forwardUrl: z.string().max(2048).optional().default(""),
  forwardUsername: z.string().max(320).optional().default(""),
  forwardApiKey: z.string().max(500).optional().default(""),
  forwardListIds: z.string().max(100).optional().default(""),
});

/**
 * External subscriber-forwarding config (ROADMAP "Email capture v2"):
 * forward new subscriptions through a generic webhook or the Listmonk API.
 * Writes captureForwardProvider + captureForwardConfig (normalized JSON) to
 * the settings KV. Empty provider clears both. Validation happens HERE so
 * the stored config is always the normalized JSON and a half-saved form can
 * never look configured. Instance-admin gated.
 */
export async function saveCaptureForwardAction(formData: FormData): Promise<ActionResult> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const denied = await requireInstanceAdmin();
  if (denied) return denied;

  const parsed = captureForwardSchema.safeParse({
    captureForwardProvider: formData.get("captureForwardProvider") || "",
    forwardUrl: formData.get("forwardUrl") || "",
    forwardUsername: formData.get("forwardUsername") || "",
    forwardApiKey: formData.get("forwardApiKey") || "",
    forwardListIds: formData.get("forwardListIds") || "",
  });
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? "Invalid input");
  }
  const d = parsed.data;
  const provider = d.captureForwardProvider;

  let configToStore = "";
  if (provider !== "") {
    try {
      const validated = validateCaptureForwardConfig(provider, {
        url: d.forwardUrl.trim(),
        username: d.forwardUsername,
        apiKey: d.forwardApiKey,
        listIds: d.forwardListIds,
      });
      configToStore = JSON.stringify(validated);
    } catch (err) {
      return validationError(
        err instanceof CaptureForwardConfigError
          ? err.message
          : "Invalid forwarding configuration",
      );
    }
  }

  if (formData.has("captureForwardProvider")) {
    await updateSettingQuery("captureForwardProvider", provider);
  }
  if (formData.has("captureForwardProvider")) {
    await updateSettingQuery("captureForwardConfig", configToStore);
  }

  revalidatePath("/settings");
  return { success: true };
}

/**
 * Send a test forward through the REAL saved provider config (same seam as
 * production forwarding) with a synthetic subscriber. Inline outcome like
 * the #13 test-send; writes nothing. The config must be saved first.
 */
export async function testCaptureForwardAction(): Promise<
  ActionResult<{ detail: string | null }>
> {
  const blocked = demoGuard();
  if (blocked) return blocked;
  const denied = await requireInstanceAdmin();
  if (denied) return denied;

  const outcome = await runCaptureForwardTest();
  return { success: true, detail: outcome.ok ? null : outcome.detail };
}
