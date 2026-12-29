/**
 * Link-Lock (lib/lock): state parsing, secret normalization + hashing,
 * verification, and the signed unlock-cookie round-trip.
 */
import { describe, it, expect, beforeAll } from "vitest";

beforeAll(() => {
  process.env.SECRET_KEY = "test-secret-key-for-lock-tests";
});

import {
  LOCK_MODES,
  createUnlockToken,
  isLockMode,
  lockState,
  normalizeLockInput,
  verifyLockSecret,
  verifyUnlockToken,
} from "@/lib/lock";
import { hashPassword } from "@/lib/password";

describe("lockState", () => {
  it("null/undefined/bogus mode = no gate", () => {
    expect(lockState(null, null)).toBeNull();
    expect(lockState(undefined, "x")).toBeNull();
    expect(lockState("combo", "x")).toBeNull();
  });
  it("age needs no secret", () => {
    expect(lockState("age", null)).toEqual({ mode: "age", secretHash: null, minAge: 0 });
  });
  it("password/code without a stored hash is not a working gate", () => {
    expect(lockState("password", null)).toBeNull();
    expect(lockState("code", "")).toBeNull();
  });
  it("password/code with hash = gate", () => {
    expect(lockState("password", "$argon2id$x")).toEqual({ mode: "password", secretHash: "$argon2id$x", minAge: 0 });
  });
  it("age passes minAge through, secret modes force 0", () => {
    expect(lockState("age", null, 18)).toEqual({ mode: "age", secretHash: null, minAge: 18 });
    expect(lockState("age", null, 0)).toEqual({ mode: "age", secretHash: null, minAge: 0 });
    expect(lockState("password", "h", 21)).toEqual({ mode: "password", secretHash: "h", minAge: 0 });
  });
});

describe("normalizeLockInput", () => {
  it("empty mode clears the gate", async () => {
    expect(await normalizeLockInput({ mode: "", secret: "x", existingHash: "keep" })).toEqual({
      lockMode: null,
      lockSecretHash: null,
      lockSecretEnc: null,
    });
    expect(await normalizeLockInput({ mode: undefined, secret: undefined })).toEqual({
      lockMode: null,
      lockSecretHash: null,
      lockSecretEnc: null,
    });
  });
  it("age stores the mode without a hash (secret ignored)", async () => {
    expect(await normalizeLockInput({ mode: "age", secret: "42" })).toEqual({
      lockMode: "age",
      lockSecretHash: null,
      lockSecretEnc: null,
    });
  });
  it("secret is hashed (argon2id), plain input never survives", async () => {
    const out = await normalizeLockInput({ mode: "password", secret: "  secret  " });
    expect(out.lockMode).toBe("password");
    expect(out.lockSecretHash).toMatch(/^\$argon2id\$/);
    expect(out.lockSecretEnc).toBeTruthy();
    expect(JSON.stringify(out)).not.toContain("secret  ");
    expect(await verifyLockSecret({ mode: "password", secretHash: out.lockSecretHash, minAge: 0 }, "secret")).toBe(true);
  });
  it("empty secret keeps the existing hash (edit path)", async () => {
    expect(await normalizeLockInput({ mode: "password", secret: "", existingHash: "$argon2id$keep", existingEnc: "enc-blob" })).toEqual({
      lockMode: "password",
      lockSecretHash: "$argon2id$keep",
      lockSecretEnc: "enc-blob",
    });
    expect(await normalizeLockInput({ mode: "password", secret: undefined })).toEqual({
      lockMode: null,
      lockSecretHash: null,
      lockSecretEnc: null,
    });
  });
});

describe("verifyLockSecret", () => {
  it("age always unlocks", async () => {
    expect(await verifyLockSecret({ mode: "age", secretHash: null, minAge: 0 }, "")).toBe(true);
  });
  it("wrong input fails, right input passes", async () => {
    const hash = await hashPassword("open sesame");
    const state = { mode: "code" as const, secretHash: hash, minAge: 0 };
    expect(await verifyLockSecret(state, "wrong")).toBe(false);
    expect(await verifyLockSecret(state, "open sesame")).toBe(true);
    expect(await verifyLockSecret({ mode: "code", secretHash: null, minAge: 0 }, "x")).toBe(false);
  });
});

describe("unlock cookie tokens", () => {
  it("round-trips for the same link + secret", async () => {
    const hash = await hashPassword("s3cret");
    const token = createUnlockToken(7, hash);
    expect(verifyUnlockToken(token, 7, hash)).toBe(true);
    expect(verifyUnlockToken(token, 8, hash)).toBe(false);
    expect(verifyUnlockToken(token, 7, null)).toBe(false);
    expect(verifyUnlockToken(token + "x", 7, hash)).toBe(false);
    expect(verifyUnlockToken(null, 7, hash)).toBe(false);
    expect(verifyUnlockToken("garbage", 7, hash)).toBe(false);
  });
  it("pre-versioning cookies (no v field) are rejected — old 30d-era unlocks die", async () => {
    const { createUnlockToken, verifyUnlockToken } = await import("@/lib/lock");
    const hash = await hashPassword("pw");
    const token = createUnlockToken(7, hash);
    // A signature-valid token whose payload lacks the version field (the
    // pre-versioning 30-day era) must fail closed — force a re-ask:
    const legacy = (() => {
      const payload = Buffer.from(JSON.stringify({ l: 7, exp: Date.now() + 60000 })).toString("base64url");
      return `${payload}.${token.split(".").pop()}`;
    })();
    expect(verifyUnlockToken(legacy, 7, hash)).toBe(false);
  });

  it("age gates bind to a null-hash fingerprint", async () => {
    const token = createUnlockToken(3, null);
    expect(verifyUnlockToken(token, 3, null)).toBe(true);
  });
  it("changing the secret voids old unlocks", async () => {
    const old = await hashPassword("old");
    const neu = await hashPassword("new");
    const token = createUnlockToken(7, old);
    expect(verifyUnlockToken(token, 7, neu)).toBe(false);
  });
  it("secret encrypts reversibly for the admin reveal (never plain in the blob)", async () => {
    const { encryptLockSecret, decryptLockSecret } = await import("@/lib/lock");
    const blob = encryptLockSecret("4321");
    expect(blob).not.toContain("4321");
    expect(decryptLockSecret(blob)).toBe("4321");
    expect(decryptLockSecret("garbage")).toBeNull();
    expect(decryptLockSecret(null)).toBeNull();
    // a tampered ciphertext must fail closed (GCM auth)
    const parts = blob.split(".");
    parts[2] = Buffer.from("tampered").toString("base64");
    expect(decryptLockSecret(parts.join("."))).toBeNull();
  });

  it("age gate with minAge: birthdate must prove the age (UTC-accurate)", async () => {
    const now = new Date();
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const adult = new Date(Date.UTC(now.getUTCFullYear() - 19, now.getUTCMonth(), now.getUTCDate()));
    const child = new Date(Date.UTC(now.getUTCFullYear() - 10, now.getUTCMonth(), now.getUTCDate()));
    const state = { mode: "age" as const, secretHash: null, minAge: 18 };
    expect(await verifyLockSecret(state, iso(adult))).toBe(true);
    expect(await verifyLockSecret(state, iso(child))).toBe(false);
    expect(await verifyLockSecret(state, "not-a-date")).toBe(false);
    expect(await verifyLockSecret(state, "9999-01-01")).toBe(false); // future
    // without minAge, any input confirms
    expect(await verifyLockSecret({ mode: "age", secretHash: null, minAge: 0 }, "")).toBe(true);
  });

  it("modes are exactly password/code/age", () => {
    expect(LOCK_MODES).toEqual(["password", "code", "age"]);
    expect(isLockMode("password")).toBe(true);
    expect(isLockMode("PIN")).toBe(false);
  });
});
