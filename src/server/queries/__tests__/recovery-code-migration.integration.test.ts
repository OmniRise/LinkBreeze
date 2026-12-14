/**
 * Recovery-code hash migration — integration test: a legacy bcrypt (cost 12)
 * recovery-code set in the database verifies successfully via the prefix
 * dispatch AND gets lazily upgraded to Argon2id on use (the exact sequence
 * verifyLoginTotp runs: verify → re-hash → setUserTotp write), after which
 * the rewritten array verifies only as Argon2id. Mirrors
 * password-migration.integration.test.ts (#76). Uses REAL crypto (no mocks —
 * the primitives in @/lib/two-factor are imported directly) against the
 * in-memory sql.js database.
 */
import { describe, it, expect, beforeAll } from "vitest";
import "./integration-setup";

import * as bcrypt from "@node-rs/bcrypt";
import { createUser, getUserById, setUserTotp } from "@/server/queries";
import {
  generateRecoveryCodes,
  hashRecoveryCode,
  verifyRecoveryCode,
} from "@/lib/two-factor";
import { isLegacyBcryptHash } from "@/lib/password";

describe("bcrypt → Argon2id recovery-code migration", () => {
  let userId: number;

  beforeAll(async () => {
    const user = await createUser(`recovery-mig-${Date.now()}`, "hashed-pw");
    userId = user.id;
  });

  it("verifies a planted legacy bcrypt set and lazily upgrades it to Argon2id on use", async () => {
    // 1. Plant a pre-migration recovery set: bcrypt cost 12 hashes in the
    //    users.recoveryCodes JSON column (exactly what old versions stored).
    const codes = generateRecoveryCodes(8);
    const legacyHashes = await Promise.all(
      codes.map((c) => bcrypt.hash(c, { cost: 12 })),
    );
    await setUserTotp(userId, {
      totpSecret: null,
      totpEnabled: true,
      recoveryCodes: JSON.stringify(legacyHashes),
    });

    let user = await getUserById(userId);
    let stored: string[] = JSON.parse(user!.recoveryCodes!);
    expect(stored.every((h) => isLegacyBcryptHash(h))).toBe(true);

    // 2. A legacy code verifies through the prefix dispatch...
    expect(await verifyRecoveryCode(codes[0], stored[0])).toBe(true);
    expect(isLegacyBcryptHash(stored[0])).toBe(true);

    // 3. ...and the caller re-hashes + persists inside the same write that
    //    consumes the code (the exact verifyLoginTotp sequence).
    const upgraded = await hashRecoveryCode(codes[0]);
    stored.splice(0, 1, upgraded);
    await setUserTotp(userId, {
      totpSecret: user!.totpSecret,
      totpEnabled: true,
      recoveryCodes: JSON.stringify(stored),
    });

    user = await getUserById(userId);
    stored = JSON.parse(user!.recoveryCodes!);
    expect(stored).toHaveLength(codes.length);
    expect(stored[0].startsWith("$argon2id$")).toBe(true);
    expect(stored.slice(1).every((h) => isLegacyBcryptHash(h))).toBe(true); // untouched entries stay legacy

    // 4. The rewritten hash verifies as Argon2id; wrong codes fail.
    expect(await verifyRecoveryCode(codes[0], stored[0])).toBe(true);
    expect(await verifyRecoveryCode("wrongcode1", stored[0])).toBe(false);
    // A still-legacy neighbor keeps verifying alongside it (mixed array is fine).
    expect(await verifyRecoveryCode(codes[1], stored[1])).toBe(true);
  });

  it("verifies a fresh Argon2id set end-to-end without any upgrade", async () => {
    const codes = generateRecoveryCodes(4);
    const hashes = await Promise.all(codes.map((c) => hashRecoveryCode(c)));
    expect(hashes.every((h) => h.startsWith("$argon2id$"))).toBe(true);
    await setUserTotp(userId, {
      totpSecret: null,
      totpEnabled: true,
      recoveryCodes: JSON.stringify(hashes),
    });

    const user = await getUserById(userId);
    const stored: string[] = JSON.parse(user!.recoveryCodes!);
    for (let i = 0; i < codes.length; i++) {
      expect(await verifyRecoveryCode(codes[i], stored[i])).toBe(true);
      expect(await verifyRecoveryCode(`wrongcode${i}`, stored[i])).toBe(false);
      expect(isLegacyBcryptHash(stored[i])).toBe(false);
    }
  });
});
