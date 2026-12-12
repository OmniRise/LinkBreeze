"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ColorField,
  SelectField,
  ToggleField,
  SliderField,
  MediaUrlField,
  FontUploadField,
} from "./field-controls";
import { FocalPointPicker, FitPicker } from "./focal-point-picker";
import { ImagePositionPicker, pickerValueFrom } from "@/components/admin/image-position-picker";
import type { CustomizerState } from "./theme-customizer";
import { buildFontFaceCss, type CustomFontMeta } from "@/lib/custom-fonts";
import {
  FONT_OPTIONS,
  BG_TYPES,
  LINK_STYLES,
  SHADOW_STRENGTHS,
  HOVER_EFFECTS,
  BACKGROUND_ANGLES,
  FONT_WEIGHTS,
  BUTTON_SIZES,
  ALIGNMENTS,
  DENSITIES,
  REVEAL_ANIMATIONS,
  AVATAR_SHAPES,
  AVATAR_BORDERS,
  DIVIDER_STYLES,
  PROFILE_LAYOUTS,
  TEXT_ANIMATIONS,
} from "../theme-constants";

export type SetFn = (patch: Partial<CustomizerState>) => void;

export function BackgroundSection({
  s,
  set,
  bgAdjustment,
  onBgAdjustment,
}: {
  s: CustomizerState;
  set: SetFn;
  /** Per-upload background adjustment (Spec: Image-Positioning) — page-level, null when unset. */
  bgAdjustment?: { fit: string | null; posX: number | null; posY: number | null; zoom: number | null } | null;
  onBgAdjustment?: (v: { fit: "cover" | "contain"; posX: number; posY: number; zoom: number } | null) => void;
}) {
  const t = useTranslations("theme");
  const type = s.backgroundType;
  const showAngle =
    type === "gradient" ||
    type === "animatedGradient" ||
    type === "radial" ||
    // video: angle shapes the fallback gradient shown when the video can't load
    type === "video";
  // video: colors define the fallback gradient behind/around the video
  const showValue = type !== "image" && type !== "gif";
  const showMedia = type === "image" || type === "gif" || type === "video";
  const showOverlay = type === "image" || type === "gif" || type === "video";
  const isVideo = type === "video";
  const fit = (["cover", "contain", "tile"].includes(s.backgroundFit)
    ? s.backgroundFit
    : "cover") as "cover" | "contain" | "tile";

  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">{t("backgroundStyle")}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <SelectField
          label={t("typeLabel")}
          name="backgroundType"
          value={s.backgroundType}
          onChange={(v) => set({ backgroundType: v })}
          options={BG_TYPES}
        />
        {showValue ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="backgroundValue" className="text-xs text-muted-foreground">{t("colorsCommaSeparated")}</Label>
            <Input
              id="backgroundValue"
              name="backgroundValue"
              value={s.backgroundValue}
              onChange={(e) => set({ backgroundValue: e.target.value })}
              placeholder={type === "solid" ? "#1a1530" : "#1a1530,#2a2150"}
              className="font-mono text-xs"
            />
          </div>
        ) : null}
        {showAngle ? (
          <SelectField
            label={t("angle")}
            name="backgroundAngle"
            value={s.backgroundAngle}
            onChange={(v) => set({ backgroundAngle: v })}
            options={BACKGROUND_ANGLES}
          />
        ) : null}
      </div>

      {showMedia ? (
        <div className="flex flex-col gap-4 rounded-xl border border-border bg-card/50 p-4">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {type === "image" ? (
              <MediaUrlField
                label={t("imageUrl")}
                name="backgroundImageUrl"
                value={s.backgroundImageUrl}
                onChange={(v) => set({ backgroundImageUrl: v })}
                accept="image/*"
                hint={t("avatarHint")}
              />
            ) : null}
            {type === "gif" ? (
              <MediaUrlField
                label={t("animatedGif")}
                name="backgroundImageUrl"
                value={s.backgroundImageUrl}
                onChange={(v) => set({ backgroundImageUrl: v })}
                accept="image/gif"
                hint={t("gifHint")}
              />
            ) : null}
            {type === "video" ? (
              <MediaUrlField
                label={t("videoUrl")}
                name="backgroundImageUrl"
                value={s.backgroundImageUrl}
                onChange={(v) => set({ backgroundImageUrl: v })}
                accept="video/mp4,video/webm"
                maxSizeMb={5}
                hint={t("videoHint")}
              />
            ) : null}
          </div>

          {s.backgroundImageUrl ? (
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_200px]">
              <FocalPointPicker
                imageUrl={s.backgroundImageUrl}
                isVideo={isVideo}
                fit={fit}
                value={s.backgroundPosition}
                onChange={(v) => set({ backgroundPosition: v })}
              />
              <div className="flex flex-col gap-2">
                <Label className="text-xs text-muted-foreground">{t("howTheMediaFillsThePage")}</Label>
                <FitPicker
                  value={fit}
                  onChange={(v) => set({ backgroundFit: v })}
                  allowTile={!isVideo}
                />
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {t("focalHint")}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">{t("uploadMediaOrPasteAUrlToUnlockDisplayCon")}</p>
          )}

          {/* Per-upload position tool (Spec: Image-Positioning) — page-level
              override of the theme fit/position above. Image: full tool
              (drag + zoom + fit); video: fit + position only. */}
          {s.backgroundImageUrl && onBgAdjustment ? (
            <div className="rounded-xl border border-border p-3">
              <p className="mb-2 text-xs font-medium text-muted-foreground">
                Per-upload position
              </p>
              <ImagePositionPicker
                surface="background"
                src={s.backgroundImageUrl}
                isVideo={isVideo}
                value={pickerValueFrom(bgAdjustment?.fit, bgAdjustment?.posX, bgAdjustment?.posY, bgAdjustment?.zoom)}
                onChange={(v) => onBgAdjustment(v)}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {showOverlay ? (
        <div className="grid grid-cols-2 gap-3">
          <ColorField
            label={t("overlayColor")}
            name="overlayColor"
            value={s.overlayColor}
            onChange={(v) => set({ overlayColor: v })}
          />
          <SliderField
            label={t("overlayOpacity")}
            name="overlayOpacity"
            value={parseInt(s.overlayOpacity, 10) || 0}
            onChange={(v) => set({ overlayOpacity: String(v) })}
            min={0}
            max={100}
            unit="%"
          />
        </div>
      ) : null}
      {type === "aurora" ? (
        <p className="text-[11px] text-muted-foreground">{t("auroraIsDrivenByYourColorsAccentPrimaryA")}</p>
      ) : null}
    </section>
  );
}

export function ColorsSection({ s, set }: { s: CustomizerState; set: SetFn }) {
  const t = useTranslations("theme");
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">{t("colors")}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <ColorField label={t("accent")} name="primaryColor" value={s.primaryColor} onChange={(v) => set({ primaryColor: v })} />
        <ColorField label={t("secondary")} name="secondaryColor" value={s.secondaryColor} onChange={(v) => set({ secondaryColor: v })} />
        <ColorField label={t("text")} name="textColor" value={s.textColor} onChange={(v) => set({ textColor: v })} />
        <ColorField label={t("mutedText")} name="mutedTextColor" value={s.mutedTextColor} onChange={(v) => set({ mutedTextColor: v })} />
        <ColorField label={t("cardBackground")} name="cardBackground" value={s.cardBackground} onChange={(v) => set({ cardBackground: v })} allowRgba />
        <ColorField label={t("cardBorder")} name="cardBorderColor" value={s.cardBorderColor} onChange={(v) => set({ cardBorderColor: v })} allowRgba />
      </div>
    </section>
  );
}

/**
 * Font chip picker (bundled families + uploaded customs). Used for both
 * the site font and the card font.
 */
function FontChips({
  value,
  onChange,
  customFonts,
  name = "fontFamily",
}: {
  value: string;
  onChange: (v: string) => void;
  customFonts: CustomFontMeta[];
  name?: string;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {FONT_OPTIONS.map((font) => (
        <label key={font.id} className="cursor-pointer">
          <input
            type="radio"
            name={name}
            value={font.id}
            checked={value === font.id}
            onChange={() => onChange(font.id)}
            className="peer sr-only"
          />
          <span
            style={{ fontFamily: `var(--lb-font-${font.id}, sans-serif)` }}
            className="inline-flex flex-col items-center gap-0.5 rounded-lg border border-border px-3 py-2 text-xs transition-colors peer-checked:border-primary peer-checked:bg-primary/10 hover:border-primary/50"
          >
            <span className="text-base font-bold">{font.sample}</span>
            {font.label}
          </span>
        </label>
      ))}
      {customFonts.map((font) => {
        const id = `custom:${font.id}`;
        return (
          <label key={id} className="cursor-pointer">
            <input
              type="radio"
              name={name}
              value={id}
              checked={value === id}
              onChange={() => onChange(id)}
              className="peer sr-only"
            />
            <span
              style={{ fontFamily: `'${font.family}', sans-serif` }}
              className="inline-flex flex-col items-center gap-0.5 rounded-lg border border-border px-3 py-2 text-xs transition-colors peer-checked:border-primary peer-checked:bg-primary/10 hover:border-primary/50"
            >
              <span className="text-base font-bold">Aa</span>
              {font.name}
            </span>
          </label>
        );
      })}
    </div>
  );
}

export function TypographySection({
  s,
  set,
  customFonts = [],
  themes = [],
  onFontUploaded,
  onFontDeleted,
}: {
  s: CustomizerState;
  set: SetFn;
  customFonts?: CustomFontMeta[];
  /** All themes — the delete confirm lists which fall back to Inter. */
  themes?: { id: number; name: string; fontFamily: string | null }[];
  onFontUploaded?: () => void;
  onFontDeleted?: () => void;
}) {
  const t = useTranslations("theme");
  // Uploaded fonts render in their own typeface via per-font @font-face rules
  // (admin-side only — the public page injects the same CSS server-side).
  const fontFaceCss = React.useMemo(
    () => customFonts.map((f) => buildFontFaceCss(f)).join("\n"),
    [customFonts],
  );

  const cardFontOn = s.cardFontFamily !== "";

  return (
    <section className="flex flex-col gap-4">
      {/* No h3: this section is the sole "Typography" tab body — the tab pill already names it. */}
      <FontChips value={s.fontFamily} onChange={(v) => set({ fontFamily: v })} customFonts={customFonts} />
      {fontFaceCss ? (
        <style dangerouslySetInnerHTML={{ __html: fontFaceCss }} />
      ) : null}
      <FontUploadField
        fonts={customFonts}
        themes={themes}
        onUploaded={() => onFontUploaded?.()}
        onDeleted={() => onFontDeleted?.()}
      />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <SliderField
          label={t("fontScale")}
          name="fontScale"
          value={parseInt(s.fontScale, 10) || 100}
          onChange={(v) => set({ fontScale: String(v) })}
          min={80}
          max={150}
          unit="%"
        />
        <SelectField
          label={t("weight")}
          name="fontWeight"
          value={s.fontWeight}
          onChange={(v) => set({ fontWeight: v })}
          options={FONT_WEIGHTS}
        />
        <SliderField
          label={t("letterSpacing")}
          name="letterSpacing"
          value={parseFloat(s.letterSpacing) || 0}
          onChange={(v) => set({ letterSpacing: String(v) })}
          min={-2}
          max={5}
          step={0.5}
        />
      </div>

      {/* Separate card font — off by default, cards inherit the site font. */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card/50 p-4">
        <ToggleField
          label={t("cardFontToggle")}
          name="cardFontEnabled"
          checked={cardFontOn}
          onChange={(v) => set({ cardFontFamily: v ? s.fontFamily : "" })}
        />
        {cardFontOn ? (
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">{t("cardFontLabel")}</Label>
            <FontChips
              name="cardFontFamily"
              value={s.cardFontFamily}
              onChange={(v) => set({ cardFontFamily: v })}
              customFonts={customFonts}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function CardStyleSection({ s, set }: { s: CustomizerState; set: SetFn }) {
  const t = useTranslations("theme");
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">{t("cardStyle")}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <SelectField
          label={t("linkStyle")}
          name="linkStyle"
          value={s.linkStyle}
          onChange={(v) => set({ linkStyle: v })}
          options={LINK_STYLES}
        />
        <SelectField
          label={t("hoverEffect")}
          name="hoverEffect"
          value={s.hoverEffect}
          onChange={(v) => set({ hoverEffect: v })}
          options={HOVER_EFFECTS}
        />
        <SelectField
          label={t("buttonSize")}
          name="buttonSize"
          value={s.buttonSize}
          onChange={(v) => set({ buttonSize: v })}
          options={BUTTON_SIZES}
        />
        <SliderField
          label={t("cornerRadius")}
          name="radius"
          value={s.radius === "auto" ? "auto" : parseInt(s.radius, 10) || 0}
          onChange={(v) => set({ radius: v === "auto" ? "auto" : `${v}px` })}
          min={0}
          max={32}
          unit="px"
          autoValue="auto"
        />
        <SliderField
          label={t("borderWidth")}
          name="borderWidth"
          value={parseInt(s.borderWidth, 10) || 0}
          onChange={(v) => set({ borderWidth: `${v}px` })}
          min={0}
          max={4}
          step={1}
          unit="px"
        />
        <SelectField
          label={t("shadow")}
          name="shadowStrength"
          value={s.shadowStrength}
          onChange={(v) => set({ shadowStrength: v })}
          options={SHADOW_STRENGTHS}
        />
      </div>
      {s.linkStyle === "glass" || s.linkStyle === "neon" ? (
        <SliderField
          label={t("glassBlur")}
          name="blur"
          value={parseInt(s.blur, 10) || 0}
          onChange={(v) => set({ blur: `${v}px` })}
          min={0}
          max={30}
          unit="px"
        />
      ) : null}
    </section>
  );
}

/**
 * Divider element styling (#87) — every theme styles its own dividers:
 * line style (solid/dashed/dotted/gradient fade), color ("" = inherit the
 * card border), thickness and width. Defaults match the pre-divider look,
 * so untouched themes render dividers exactly as a plain card-border line.
 */
export function DividerSection({ s, set }: { s: CustomizerState; set: SetFn }) {
  const t = useTranslations("theme");
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">{t("dividerSection")}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField
          label={t("dividerStyle")}
          name="dividerStyle"
          value={s.dividerStyle}
          onChange={(v) => set({ dividerStyle: v })}
          options={DIVIDER_STYLES}
        />
        <ColorField
          label={t("dividerColor")}
          name="dividerColor"
          value={s.dividerColor}
          onChange={(v) => set({ dividerColor: v })}
        />
        <SliderField
          label={t("dividerThickness")}
          name="dividerThickness"
          value={parseInt(s.dividerThickness, 10) || 1}
          onChange={(v) => set({ dividerThickness: String(v) })}
          min={1}
          max={8}
          step={1}
          unit="px"
        />
        <SliderField
          label={t("dividerWidth")}
          name="dividerWidth"
          value={parseInt(s.dividerWidth, 10) || 100}
          onChange={(v) => set({ dividerWidth: String(v) })}
          min={20}
          max={100}
          step={5}
          unit="%"
        />
      </div>
      {/* Live line preview using the exact public-page tokens */}
      <div
        aria-hidden
        className="mt-1"
        style={{
          height: "var(--lb-divider-thickness)",
          width: "var(--lb-divider-width)",
          margin: "0 auto",
          borderTop: "var(--lb-divider-thickness) var(--lb-divider-style) var(--lb-divider-color)",
          background: "var(--lb-divider-image)",
        }}
      />
    </section>
  );
}

export function LayoutSection({ s, set }: { s: CustomizerState; set: SetFn }) {
  const t = useTranslations("theme");
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">{t("layout")}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <SliderField
          label={t("containerWidth")}
          name="containerWidth"
          value={parseInt(s.containerWidth, 10) || 540}
          onChange={(v) => set({ containerWidth: `${v}px` })}
          min={420}
          max={720}
          step={10}
          unit="px"
        />
        <SelectField
          label={t("alignment")}
          name="alignment"
          value={s.alignment}
          onChange={(v) => set({ alignment: v })}
          options={ALIGNMENTS}
        />
        <SelectField
          label={t("density")}
          name="density"
          value={s.density}
          onChange={(v) => set({ density: v })}
          options={DENSITIES}
        />
      </div>
      <SelectField
        label={t("profileLayout")}
        name="profileLayout"
        value={s.profileLayout}
        onChange={(v) => set({ profileLayout: v })}
        options={PROFILE_LAYOUTS}
      />
      {s.profileLayout === "hero" || s.profileLayout === "banner" ? (
        <p className="text-[11px] text-muted-foreground">{t("setTheBannerImageOnTheProfilePageBannerI")}</p>
      ) : null}
    </section>
  );
}

export function EffectsSection({ s, set }: { s: CustomizerState; set: SetFn }) {
  const t = useTranslations("theme");
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">{t("glowAndMotion")}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <ToggleField label={t("glow")} name="glow" checked={s.glow === "true"} onChange={(v) => set({ glow: v ? "true" : "false" })} />
        <ToggleField label={t("noiseTexture")} name="noise" checked={s.noise === "true"} onChange={(v) => set({ noise: v ? "true" : "false" })} />
        <ColorField label={t("glowColor")} name="glowColor" value={s.glowColor} onChange={(v) => set({ glowColor: v })} />
        <SelectField
          label={t("revealAnimation")}
          name="animationType"
          value={s.animationType}
          onChange={(v) => set({ animationType: v })}
          options={REVEAL_ANIMATIONS}
        />
      </div>
    </section>
  );
}

export function ProfileSection({ s, set }: { s: CustomizerState; set: SetFn }) {
  const t = useTranslations("theme");
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">{t("profileSectionLabel")}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField
          label={t("avatarShape")}
          name="avatarShape"
          value={s.avatarShape}
          onChange={(v) => set({ avatarShape: v })}
          options={AVATAR_SHAPES}
        />
        <SelectField
          label={t("avatarBorder")}
          name="avatarBorder"
          value={s.avatarBorder}
          onChange={(v) => set({ avatarBorder: v })}
          options={AVATAR_BORDERS}
        />
        <SliderField
          label={t("avatarSize")}
          name="avatarSize"
          value={s.avatarSize === "auto" ? "auto" : parseInt(s.avatarSize, 10) || 0}
          onChange={(v) => set({ avatarSize: v === "auto" ? "auto" : String(v) })}
          min={48}
          max={180}
          step={2}
          unit="px"
          autoValue="auto"
        />
        <ToggleField
          label={t("floatingAvatar")}
          name="avatarFloat"
          checked={s.avatarFloat === "true"}
          onChange={(v) => set({ avatarFloat: v ? "true" : "false" })}
        />
        <SelectField
          label={t("displayNameAnimation")}
          name="textAnimation"
          value={s.textAnimation}
          onChange={(v) => set({ textAnimation: v })}
          options={TEXT_ANIMATIONS}
        />
      </div>
    </section>
  );
}
