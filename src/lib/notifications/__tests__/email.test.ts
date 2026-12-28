/**
 * Unit tests: outbound email transport (#130).
 * Pure module — the transport factory is injected, no network.
 */
import { describe, it, expect, vi } from "vitest";
import {
  SMTP_SETTING_KEYS,
  smtpSettingsFromKv,
  isValidEmailRecipient,
  buildEmailMessage,
  deliverViaSmtp,
  type SmtpSettings,
  type SmtpTransportLike,
} from "../email";
import type { NotificationEvent } from "../events";

function transportMock(impl?: () => Promise<unknown>) {
  const sendMail = vi.fn(impl ?? (async () => ({})));
  const close = vi.fn();
  const lastSettings: { current: SmtpSettings | null } = { current: null };
  const factory = vi.fn((settings: SmtpSettings): SmtpTransportLike => {
    lastSettings.current = settings;
    return { sendMail, close } as unknown as SmtpTransportLike;
  });
  return { sendMail, close, factory, lastSettings };
}

const TEST_EVENT: NotificationEvent = {
  type: "test",
  pageId: null,
  pageTitle: "LinkBreeze",
  slug: null,
  metric: "clicks",
  level: 0,
  total: 0,
  dedupeKey: "test:1:0",
};

describe("SMTP_SETTING_KEYS", () => {
  it("covers exactly the five transport keys", () => {
    expect([...SMTP_SETTING_KEYS]).toEqual([
      "smtpHost",
      "smtpPort",
      "smtpUser",
      "smtpPass",
      "smtpFrom",
    ]);
  });
});

describe("smtpSettingsFromKv", () => {
  it("returns null when nothing is configured", () => {
    expect(smtpSettingsFromKv({})).toBeNull();
    expect(smtpSettingsFromKv({ smtpHost: "" })).toBeNull();
  });

  it("returns null when the host is set but the from address is missing or invalid", () => {
    expect(smtpSettingsFromKv({ smtpHost: "smtp.example.com" })).toBeNull();
    expect(
      smtpSettingsFromKv({ smtpHost: "h", smtpFrom: "not-an-email" }),
    ).toBeNull();
  });

  it("parses a minimal config with the 587 port default", () => {
    expect(
      smtpSettingsFromKv({
        smtpHost: "smtp.example.com",
        smtpFrom: "linkbreeze@example.com",
      }),
    ).toEqual({
      host: "smtp.example.com",
      port: 587,
      user: "",
      pass: "",
      from: "linkbreeze@example.com",
    });
  });

  it("parses an explicit port and trims values", () => {
    const s = smtpSettingsFromKv({
      smtpHost: "  relay.lan  ",
      smtpPort: " 2525 ",
      smtpUser: " user ",
      smtpPass: " secret ",
      smtpFrom: " from@example.com ",
    });
    expect(s).toEqual({
      host: "relay.lan",
      port: 2525,
      user: "user",
      // The password is the ONE field that is NOT trimmed: spaces are
      // legitimate password characters. host/user/from/trim, pass verbatim.
      pass: " secret ",
      from: "from@example.com",
    });
  });

  it("returns null on an explicitly invalid port", () => {
    const base = {
      smtpHost: "smtp.example.com",
      smtpFrom: "f@example.com",
    };
    expect(smtpSettingsFromKv({ ...base, smtpPort: "0" })).toBeNull();
    expect(smtpSettingsFromKv({ ...base, smtpPort: "65536" })).toBeNull();
    expect(smtpSettingsFromKv({ ...base, smtpPort: "abc" })).toBeNull();
  });
});

describe("isValidEmailRecipient", () => {
  it("accepts plain addresses", () => {
    expect(isValidEmailRecipient("owner@example.com")).toBe(true);
    expect(isValidEmailRecipient("first.last+tag@sub.example.co")).toBe(true);
  });

  it("rejects junk", () => {
    expect(isValidEmailRecipient("not-an-email")).toBe(false);
    expect(isValidEmailRecipient("a@b")).toBe(false);
    expect(isValidEmailRecipient("a@b.example")).toBe(true); // single-label TLD ok
    expect(isValidEmailRecipient("a b@example.com")).toBe(false);
    expect(isValidEmailRecipient("a@@example.com")).toBe(false);
    expect(isValidEmailRecipient("")).toBe(false);
    expect(isValidEmailRecipient(42)).toBe(false);
    expect(isValidEmailRecipient(`${"a".repeat(321)}@example.com`)).toBe(false);
  });
});

describe("buildEmailMessage", () => {
  it("uses the event headline as subject and carries the recipient", () => {
    const msg = buildEmailMessage(TEST_EVENT, "owner@example.com");
    expect(msg.to).toBe("owner@example.com");
    expect(msg.subject).toBe("LinkBreeze test notification");
    expect(msg.text).toContain("LinkBreeze test notification");
    expect(msg.text).toContain("delivery is working");
  });
});

describe("deliverViaSmtp", () => {
  it("sends once with the envelope and closes the transport", async () => {
    const t = transportMock();
    const settings: SmtpSettings = {
      host: "relay.lan",
      port: 2525,
      user: "",
      pass: "",
      from: "linkbreeze@example.com",
    };
    const outcome = await deliverViaSmtp(settings, buildEmailMessage(TEST_EVENT, "owner@example.com"), t.factory);
    expect(outcome).toEqual({ ok: true, error: null });
    expect(t.factory).toHaveBeenCalledWith(settings);
    expect(t.sendMail).toHaveBeenCalledTimes(1);
    const mail = (t.sendMail.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ])[0];
    expect(mail).toEqual({
      from: "linkbreeze@example.com",
      to: "owner@example.com",
      subject: "LinkBreeze test notification",
      text: expect.stringContaining("delivery is working"),
    });
    expect(t.close).toHaveBeenCalledTimes(1);
  });

  it("reports the failure message and still closes the transport", async () => {
    const t = transportMock(() => {
      throw new Error("relay down");
    });
    const outcome = await deliverViaSmtp(
      { host: "relay.lan", port: 25, user: "", pass: "", from: "f@example.com" },
      { to: "owner@example.com", subject: "s", text: "b" },
      t.factory,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe("relay down");
    expect(t.close).toHaveBeenCalledTimes(1);
  });
});
