/**
 * Unit tests for the inbox reply email builder (#10) — pure module, no DB.
 */
import { describe, expect, it } from "vitest";
import {
  MESSAGE_FORM_ENABLED_KEY,
  MESSAGE_FORM_LIMITS,
  buildReplyEmail,
} from "@/lib/inbox-message";

describe("buildReplyEmail", () => {
  const message = {
    name: "Ada Lovelace",
    email: "ada@example.com",
    body: "First line\nSecond line",
    pageTitle: "My Page",
  };

  it("targets the visitor's email with a page-labelled subject", () => {
    const email = buildReplyEmail(message, "Thanks for reaching out!");
    expect(email.to).toBe("ada@example.com");
    expect(email.subject).toBe("Re: your message on My Page");
  });

  it("puts the reply on top and quotes the original below", () => {
    const email = buildReplyEmail(message, "Thanks!");
    expect(email.text.startsWith("Thanks!")).toBe(true);
    expect(email.text).toContain("> First line");
    expect(email.text).toContain("> Second line");
    expect(email.text).toContain("Ada Lovelace wrote on My Page");
  });

  it("falls back to the email address when the name is missing", () => {
    const email = buildReplyEmail(
      { ...message, name: null, pageTitle: null },
      "Hi",
    );
    expect(email.subject).toBe("Re: your message on your page");
    expect(email.text).toContain("ada@example.com wrote on your page");
  });

  it("trims the reply text", () => {
    const email = buildReplyEmail(message, "  padded  ");
    expect(email.text.startsWith("padded")).toBe(true);
  });
});

describe("MESSAGE_FORM_LIMITS / key", () => {
  it("keeps the settings KV key stable", () => {
    expect(MESSAGE_FORM_ENABLED_KEY).toBe("messageFormEnabled");
  });

  it("bounds the visitor-facing fields", () => {
    expect(MESSAGE_FORM_LIMITS.body).toBeLessThanOrEqual(8000);
    expect(MESSAGE_FORM_LIMITS.reply).toBeLessThanOrEqual(8000);
    expect(MESSAGE_FORM_LIMITS.name).toBeGreaterThan(0);
    expect(MESSAGE_FORM_LIMITS.email).toBeGreaterThan(0);
  });
});
