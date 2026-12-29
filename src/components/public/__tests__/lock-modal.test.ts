/**
 * Link-Lock on-page gate: gate dialog markup, locked card rendering
 * (real dialog + href must NOT ship) and the /unlock submission route.
 */
import { describe, it, expect, beforeAll } from "vitest";

beforeAll(() => {
  process.env.SECRET_KEY = "test-secret-key-for-lock-tests";
});

import { buildLockDialogHtml, lockGateCopy, lockOpenHandler } from "@/components/public/build-lock-modal";
import { buildLinkCardHtml } from "@/components/public/build-link-card";
import type { LinkRow } from "@/server/queries";

function link(overrides: Partial<LinkRow> = {}): LinkRow {
  return {
    id: 9,
    pageId: 1,
    title: "Locked thing",
    type: "url",
    url: "https://example.com",
    isActive: true,
    lockMode: "password",
    lockSecretHash: "x",
    lockPrompt: null,
    redirectSlug: null,
    clicksCount: 0,
    ...overrides,
  } as unknown as LinkRow;
}

describe("buildLockDialogHtml", () => {
  it("password gate: hidden form to /unlock/<ref>, masked input + eye, no keypad", () => {
    const html = buildLockDialogHtml(link());
    expect(html).toContain('id="lb-lock-9"');
    expect(html).toContain('action="/unlock/9"');
    expect(html).toContain('type="password"');
    expect(html).toContain('aria-label="Show secret"');
    expect(html).not.toContain('name="remember"'); // admin decides persistence
    expect(html).not.toContain('aria-label="0"');
    expect(html).not.toContain("example.com");
    expect(html).toContain("Password required");
  });

  it("code gate (PIN): masked numeric input + keypad + eye", () => {
    const html = buildLockDialogHtml(link({ lockMode: "code" }));
    expect(html).toContain('type="password"'); // PINs are masked like passwords
    expect(html).toContain('inputmode="numeric"');
    expect(html).toContain("PIN required");
    for (const d of [1, 2, 3, 0]) expect(html).toContain(`>${d}</button>`);
    expect(html).toContain('aria-label="Show secret"');
    expect(html).not.toContain('name="remember"'); // persistence is the admin's call
  });

  it("age gate: no input, no remember, Continue button", () => {
    const html = buildLockDialogHtml(link({ lockMode: "age", lockMinAge: null } as Partial<LinkRow>));
    expect(html).not.toContain('name="secret"');
    expect(html).not.toContain('name="remember"');
    expect(html).toContain("Continue");
  });

  it("age gate with minAge: birthdate input + underage error", () => {
    const html = buildLockDialogHtml(link({ lockMode: "age", lockMinAge: 18 } as Partial<LinkRow>));
    expect(html).toContain('type="date"');
    expect(html).toContain('name="secret"');
    expect(buildLockDialogHtml(link({ lockMode: "age", lockMinAge: 18 } as Partial<LinkRow>), undefined, { error: true }))
      .toContain("not old enough");
  });

  it("error variant renders the incorrect-secret hint", () => {
    expect(buildLockDialogHtml(link(), undefined, { error: true })).toContain("Incorrect password");
    expect(buildLockDialogHtml(link())).not.toContain("Incorrect");
  });

  it("custom lockPrompt wins over the default wording; ref prefers the slug", () => {
    const html = buildLockDialogHtml(link({ lockPrompt: "Familie only", redirectSlug: "family" }));
    expect(html).toContain("Familie only");
    expect(html).toContain('action="/unlock/family"');
  });

  it("submit goes through fetch — chain NOT broken by semicolons (that silently killed the handler)", () => {
    const html = buildLockDialogHtml(link());
    expect(html).toContain("onsubmit=");
    expect(html).toContain("x.target='_blank'"); // new tab via runtime form
    expect(html).not.toContain('target="_blank"'); // never on the static form
    // the fetch().then() chain must be unbroken: no ');.then' and no ');.then' pattern
    const m = html.match(/onsubmit="([^"]*)"/);
    expect(m).toBeTruthy();
    const js = m![1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    expect(js).not.toContain(");.then");
    expect(js).toContain("fetch(f.action");
    expect(js).toContain(".then(function(j)");
    expect(js).toContain("x.submit()");
  });

  it("open handler targets the gate dialog", () => {
    expect(lockOpenHandler(link())).toContain("lb-lock-9");
    expect(lockGateCopy("age").title).toBe("Age confirmation");
    expect(lockGateCopy("code").title).toBe("PIN required");
  });
});

describe("buildLinkCardHtml locked", () => {
  const theme = { linkStyle: "glass" } as Parameters<typeof buildLinkCardHtml>[0]["theme"];

  it("locked url card: gate button + gate dialog, NO outbound href", () => {
    const html = buildLinkCardHtml({ link: link(), theme, index: 0, locked: true });
    expect(html).toContain("lb-lock-9");
    expect(html).toContain('aria-controls="lb-lock-9"');
    expect(html).toContain("<button");
    expect(html).not.toContain('href="https://example.com"');
    expect(html).not.toContain("/go/9");
  });

  it("locked vcard card: gate only — the vCard dialog content does NOT ship", () => {
    const v = link({ type: "vcard", lockMode: "code" } as Partial<LinkRow>);
    const html = buildLinkCardHtml({ link: v, theme, index: 0, locked: true, pageSlug: "test", page: { id: 1 } as never });
    expect(html).toContain("lb-lock-9");
    expect(html).not.toContain("lb-vcard-9");
    expect(html).not.toContain("/api/vcard/");
  });

  it("locked popup card: no popup dialog markup", () => {
    const t = link({ type: "text", popupText: "SECRET BODY", ctaLabel: "Go" } as Partial<LinkRow>);
    const html = buildLinkCardHtml({ link: t, theme, index: 0, locked: true });
    expect(html).toContain("lb-lock-9");
    expect(html).not.toContain("SECRET BODY");
    expect(html).not.toContain("lb-popup-9");
  });

  it("unlocked rendering is untouched (regression)", () => {
    const html = buildLinkCardHtml({ link: link(), theme, index: 0 });
    expect(html).toContain('href="/go/9"');
    expect(html).not.toContain("lb-lock-9");
  });
});
