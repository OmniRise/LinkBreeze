import * as React from "react";
import type { ReactNode } from "react";
import { LucideIcon } from "@/components/public/LucideIcon";
import { buildElementNode } from "@/components/public/elements/registry";
import {
  formToElement,
  linkToElement,
  sectionToHeaderElement,
} from "@/components/public/elements/adapters";
import type {
  ElementRenderContext,
  FormWithFields,
  LinkRow,
  PageElement,
  SectionRow,
} from "@/components/public/elements/contract";
import { groupLinksBySection, sectionStaggerDelays } from "@/lib/link-sections";

/**
 * The public page's flow composition — sections (with header elements),
 * links and flow forms merged on the shared (section, order) scheme with
 * links before forms on ties — extracted VERBATIM from [slug]/page.tsx
 * so the inline page editor (v2 arc) re-renders the EXACT same structure
 * client-side instead of maintaining a second composition that drifts.
 *
 * Pure component (no hooks, no "use client"): the public page renders it
 * server-side as today; the editor imports it into its client graph and
 * passes edit overlays through renderItem/renderHeader. The non-edit
 * render stays byte-identical — same JSX, same stagger delays, same
 * empty-state and orphan-form fallbacks.
 *
 * Stagger: the delay resolves per item at JSX-construction time through a
 * LOCAL delay counter exposed via context.delayFor, exactly what the page
 * did inline (the caller's delayFor, if any, is overridden here).
 */
export function PageFlow({
  links,
  forms,
  sections,
  context,
  renderItem,
  renderHeader,
  renderSection,
}: {
  /** Active (visible) links — the caller applies its own visibility policy. */
  links: LinkRow[];
  /** Flow-placement forms (footer forms render in the page's footer zone). */
  forms: FormWithFields[];
  sections: SectionRow[];
  /** Serializable render context — PageFlow owns the delay resolver. */
  context: Omit<ElementRenderContext, "delayFor">;
  /** Edit-mode wrapper around one flow item (element + rendered node). */
  renderItem?: (element: PageElement, node: ReactNode) => ReactNode;
  /** Edit-mode wrapper around one section header element. */
  renderHeader?: (element: PageElement, node: ReactNode) => ReactNode;
  /** Edit-mode wrapper around one whole section container. */
  renderSection?: (section: SectionRow | null, node: ReactNode) => ReactNode;
}): ReactNode {
  const groups = groupLinksBySection(links, sections);
  const delays = sectionStaggerDelays(groups);
  const elementDelay = { value: 0 };
  const flowContext: ElementRenderContext = { ...context, delayFor: () => elementDelay.value };

  const wrapItem = renderItem ?? ((_, node) => node);
  const wrapHeader = renderHeader ?? ((_, node) => node);
  const wrapSection = renderSection ?? ((_, node) => node);

  return (
    <div style={{ marginTop: "var(--lb-spacing)" }}>
      {(() => {
        const pageForms = forms;
        const formsFor = (sectionId: number | null) =>
          pageForms
            .filter((f) => (f.form.sectionId ?? null) === sectionId)
            .sort((a, b) => a.form.orderIndex - b.form.orderIndex);
        const renderForm = (f: (typeof pageForms)[number]) =>
          buildElementNode(formToElement(f), flowContext);
        const hasContent = links.length > 0 || pageForms.length > 0;
        if (!hasContent) {
          return (
            <div
              className="lb-pixel-input-wrap lb-pixel-clip lb-pixel-shadow lb-gel-btn flex flex-col items-center gap-1 border px-4 py-8 text-center"
              style={{
                borderRadius: "var(--lb-card-radius)",
                borderColor: "var(--lb-card-border)",
                borderWidth: "var(--lb-border-width)",
                background: "color-mix(in srgb, var(--lb-accent) 14%, transparent)",
                color: "var(--lb-accent)",
              }}
            >
              <LucideIcon name="link" size={20} />
              <p className="text-sm font-medium" style={{ color: "var(--lb-text)" }}>
                No links yet.
              </p>
              <p className="text-xs" style={{ color: "var(--lb-text-muted)" }}>
                Check back soon.
              </p>
            </div>
          );
        }

        const uncategorized = formsFor(null);
        const orphanForms = pageForms.filter((f) => {
          const sid = f.form.sectionId;
          return sid !== null && !groups.some((g) => g.section?.id === sid);
        });

        return (
          <>
            {groups.map((group, gi) => {
              const groupForms = formsFor(group.section?.id ?? null);
              const items = [
                ...group.links.map((link, li) => {
                  const el = linkToElement(link);
                  return { order: el.position.orderIndex, delay: delays[gi]?.links[li] ?? 0, el };
                }),
                ...groupForms.map((f) => {
                  const el = formToElement(f);
                  return { order: el.position.orderIndex, delay: 0, el };
                }),
              ].sort((a, b) => a.order - b.order);

              return (
                <React.Fragment key={group.section?.id ?? "uncategorized"}>
                  {wrapSection(
                    group.section ?? null,
                    <section
                      key={group.section?.id ?? "uncategorized"}
                      style={{ marginBottom: "calc(var(--lb-spacing) * 1.5)" }}
                    >
                      {group.section
                        ? (() => {
                            elementDelay.value = delays[gi]?.header ?? 0;
                            return wrapHeader(
                              sectionToHeaderElement(group.section),
                              buildElementNode(sectionToHeaderElement(group.section), flowContext),
                            );
                          })()
                        : null}
                      {items.map((item) => (
                        <React.Fragment key={item.el.key}>
                          {(() => {
                            elementDelay.value = item.delay;
                            return wrapItem(item.el, buildElementNode(item.el, flowContext));
                          })()}
                        </React.Fragment>
                      ))}
                    </section>,
                  )}
                </React.Fragment>
              );
            })}
            {orphanForms.length > 0 ? (
              <section style={{ marginBottom: "calc(var(--lb-spacing) * 1.5)" }}>
                {orphanForms.map((f) => renderForm(f))}
              </section>
            ) : null}
            {links.length === 0 && uncategorized.length > 0 ? (
              <section style={{ marginBottom: "calc(var(--lb-spacing) * 1.5)" }}>
                {uncategorized.map((f) => renderForm(f))}
              </section>
            ) : null}
          </>
        );
      })()}
    </div>
  );
}
