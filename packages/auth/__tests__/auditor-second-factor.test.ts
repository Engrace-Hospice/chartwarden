// packages/auth/__tests__/auditor-second-factor.test.ts - the primitives behind an external auditor's second factor
// (M2 §7.7): the TOTP secret an auditor enrols is the SAME double-encrypted `two_factor` value the staff step-up
// verifier reads, a TOTP code is matched to a STEP (so the caller can refuse a replay), and recovery codes are
// high-entropy, shown once and compared only through a keyed one-way hash.
import { randomBytes } from "node:crypto";
import { createOTP } from "@better-auth/utils/otp";
import { symmetricDecrypt } from "better-auth/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  RECOVERY_CODE_COUNT,
  TOTP_PERIOD_SEC,
  createTotpEnrolment,
  generateRecoveryCodes,
  hashRecoveryCode,
  matchTotpStep,
  normalizeRecoveryCode,
  recoveryCodeMatches,
  totpStepStart,
} from "../src/identity/auditor-second-factor";
import { AUDITOR_STAGE_ACTIVE, sessionAuditorStage } from "../src/identity/session-classes";
import { createTotpStepUpVerifier } from "../src/identity/totp-verifier";
import { open } from "../src/identity/two-factor-crypto";
import {
  TWO_FACTOR_ACTIVE_KEY_ENV,
  TWO_FACTOR_RETIRED_KEYS_ENV,
  loadTwoFactorKeySet,
} from "../src/identity/two-factor-key-set";
import { classifyTwoFactorValue, openTwoFactorValue } from "../src/identity/two-factor-ring-seal";

const USER = "11111111-1111-4111-8111-111111110001";
const OTHER_USER = "22222222-2222-4222-8222-222222220002";
const OPTIONS = {
  betterAuthSecret: "better-auth-instance-secret",
  encryptionKey: randomBytes(32),
  scheme: "legacy" as const,
};
const NOW = Date.UTC(2026, 9, 7, 12, 0, 10);
const STEP = Math.floor(NOW / 1000 / TOTP_PERIOD_SEC);

let stored: string;
let rawSecret: string;
let manualKey: string;
let uri: string;

beforeAll(async () => {
  const enrolment = await createTotpEnrolment(USER, "ada@survey.test", OPTIONS);
  stored = enrolment.storedSecret;
  manualKey = enrolment.manualEntryKey;
  uri = enrolment.otpauthUri;
  rawSecret = await symmetricDecrypt({
    key: OPTIONS.betterAuthSecret,
    data: open(stored, OPTIONS.encryptionKey),
  });
});

const codeAt = (step: number) =>
  createOTP(rawSecret, { digits: 6, period: TOTP_PERIOD_SEC }).hotp(step);

describe("createTotpEnrolment", () => {
  it("stores the secret sealed + vendor-encrypted and never as the raw authenticator key", () => {
    expect(stored).not.toContain(rawSecret);
    expect(stored).not.toContain(manualKey);
    expect(manualKey).toMatch(/^[A-Z2-7]+$/);
  });

  it("emits an otpauth URI an authenticator app understands", () => {
    const parsed = new URL(uri);
    expect(parsed.protocol).toBe("otpauth:");
    expect(decodeURIComponent(parsed.pathname)).toContain("ada@survey.test");
    expect(parsed.searchParams.get("secret")).toBe(manualKey);
    expect(parsed.searchParams.get("issuer")).toBe("ChartWarden");
  });

  it("is a different secret every time", async () => {
    const other = await createTotpEnrolment(USER, "ada@survey.test", OPTIONS);
    expect(other.manualEntryKey).not.toBe(manualKey);
  });

  it("is readable by the staff step-up verifier (one factor stack, not a parallel scheme)", async () => {
    const verifier = createTotpStepUpVerifier(
      { findEnrolment: () => ({ secretEncrypted: stored }) },
      OPTIONS,
    );
    const code = await createOTP(rawSecret, { digits: 6, period: TOTP_PERIOD_SEC }).totp();
    await expect(verifier.verify({ userId: USER, totpCode: code })).resolves.toEqual({ ok: true });
  });

  it("writes the LEGACY format by default and the ring envelope, bound to the auditor, under the ring scheme", async () => {
    const keySet = loadTwoFactorKeySet({
      [TWO_FACTOR_ACTIVE_KEY_ENV]: `k1:${Buffer.alloc(32, 0xd4).toString("base64")}`,
    });
    const legacy = await createTotpEnrolment(USER, "ada@survey.test", { ...OPTIONS, keySet });
    const ring = await createTotpEnrolment(USER, "ada@survey.test", {
      ...OPTIONS,
      keySet,
      scheme: "ring",
    });

    expect(classifyTwoFactorValue(legacy.storedSecret)).toBe("legacy");
    expect(classifyTwoFactorValue(ring.storedSecret)).toBe("ring");
    expect(() =>
      openTwoFactorValue(ring.storedSecret, { keySet, userId: OTHER_USER, field: "secret" }),
    ).toThrow();
  });
});

describe("matchTotpStep", () => {
  const match = (code: string, options: Parameters<typeof matchTotpStep>[4] = OPTIONS) =>
    matchTotpStep(USER, stored, code, NOW, options);

  it("reports the step that matched, accepting one step of skew either way", async () => {
    expect(await match(await codeAt(STEP))).toEqual({ ok: true, step: STEP });
    expect(await match(await codeAt(STEP - 1))).toEqual({ ok: true, step: STEP - 1 });
    expect(await match(await codeAt(STEP + 1))).toEqual({ ok: true, step: STEP + 1 });
  });

  it("refuses a code two steps away, a wrong code and a malformed one", async () => {
    expect(await match(await codeAt(STEP + 2))).toMatchObject({
      ok: false,
      reason: "totp_code_invalid",
    });
    expect(await match(await codeAt(STEP - 2))).toMatchObject({ ok: false });
    expect(await match("12345")).toEqual({ ok: false, reason: "totp_code_malformed" });
    expect(await match("abcdef")).toMatchObject({ ok: false });
  });

  it("fails CLOSED when the secret cannot be decrypted", async () => {
    expect(
      await match(await codeAt(STEP), {
        ...OPTIONS,
        betterAuthSecret: "a-different-instance-secret",
      }),
    ).toEqual({ ok: false, reason: "totp_secret_unreadable" });
    expect(await matchTotpStep(USER, "garbage", await codeAt(STEP), NOW, OPTIONS)).toMatchObject({
      ok: false,
    });
  });

  describe("key rotation, the ring envelope and the re-seal offer", () => {
    const KEY_A = OPTIONS.encryptionKey;
    const KEY_B = Buffer.alloc(32, 0xb2);
    const SET_B_RETIRING_A = loadTwoFactorKeySet({
      [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B.toString("base64")}`,
      [TWO_FACTOR_RETIRED_KEYS_ENV]: `legacy:${KEY_A.toString("base64")}`,
    });
    const SET_B_ALONE = loadTwoFactorKeySet({
      [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B.toString("base64")}`,
    });

    it("matches a legacy row under a retired key and OFFERS the ring value for the caller to write", async () => {
      const result = await match(await codeAt(STEP), {
        ...OPTIONS,
        keySet: SET_B_RETIRING_A,
        scheme: "ring",
      });

      expect(result).toMatchObject({ ok: true, step: STEP });
      const offered = (result as { resealedSecret?: string }).resealedSecret;
      expect(offered?.startsWith("k2:")).toBe(true);
      // the offered value opens for THIS auditor, under B alone, and carries the same inner envelope
      expect(
        openTwoFactorValue(offered as string, {
          keySet: SET_B_ALONE,
          userId: USER,
          field: "secret",
        }).plaintext,
      ).toBe(open(stored, KEY_A));
    });

    it("offers nothing while the flag is off, or once the row is current", async () => {
      const flagOff = await match(await codeAt(STEP), {
        ...OPTIONS,
        keySet: SET_B_RETIRING_A,
        scheme: "legacy",
      });
      expect(flagOff).toEqual({ ok: true, step: STEP });

      const first = (await match(await codeAt(STEP), {
        ...OPTIONS,
        keySet: SET_B_RETIRING_A,
        scheme: "ring",
      })) as { resealedSecret: string };
      const second = await matchTotpStep(USER, first.resealedSecret, await codeAt(STEP), NOW, {
        ...OPTIONS,
        keySet: SET_B_RETIRING_A,
        scheme: "ring",
      });
      expect(second).toEqual({ ok: true, step: STEP });
    });

    it("refuses a legacy row whose key was removed with its own reason (the recovery path), never an allow", async () => {
      const result = await match(await codeAt(STEP), {
        ...OPTIONS,
        keySet: SET_B_ALONE,
        scheme: "ring",
      });

      expect(result).toEqual({ ok: false, reason: "totp_key_unavailable" });
    });

    it("refuses a ring row presented for ANOTHER auditor", async () => {
      const first = (await match(await codeAt(STEP), {
        ...OPTIONS,
        keySet: SET_B_RETIRING_A,
        scheme: "ring",
      })) as { resealedSecret: string };

      expect(
        await matchTotpStep(OTHER_USER, first.resealedSecret, await codeAt(STEP), NOW, {
          ...OPTIONS,
          keySet: SET_B_RETIRING_A,
          scheme: "ring",
        }),
      ).toEqual({ ok: false, reason: "totp_secret_unreadable" });
    });

    it("refuses with a distinct reason when the row names a key that was removed", async () => {
      const first = (await match(await codeAt(STEP), {
        ...OPTIONS,
        keySet: SET_B_RETIRING_A,
        scheme: "ring",
      })) as { resealedSecret: string };

      expect(
        await matchTotpStep(USER, first.resealedSecret, await codeAt(STEP), NOW, {
          ...OPTIONS,
          keySet: loadTwoFactorKeySet({
            [TWO_FACTOR_ACTIVE_KEY_ENV]: `k9:${Buffer.alloc(32, 0x99).toString("base64")}`,
          }),
          scheme: "ring",
        }),
      ).toEqual({ ok: false, reason: "totp_key_unavailable" });
    });
  });

  it("maps a step to the wall-clock instant it starts (the replay guard's value)", () => {
    expect(totpStepStart(STEP).getTime()).toBe(STEP * TOTP_PERIOD_SEC * 1000);
    expect(totpStepStart(STEP).getTime()).toBeLessThanOrEqual(NOW);
  });
});

describe("recovery codes", () => {
  it("generates ten distinct, formatted, unambiguous codes", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) expect(code).toMatch(/^[A-HJ-NP-Z2-9]{5}(-[A-HJ-NP-Z2-9]{5}){3}$/);
  });

  it("normalises what a person types (case, spaces, dashes)", () => {
    expect(normalizeRecoveryCode(" abcde-fghjk lmnpq-rstuv ")).toBe("ABCDEFGHJKLMNPQRSTUV");
  });

  it("hashes to a keyed digest that matches the typed code however it is typed", () => {
    const [code] = generateRecoveryCodes(1) as [string];
    const hash = hashRecoveryCode(code, OPTIONS);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(normalizeRecoveryCode(code));
    expect(recoveryCodeMatches(code, hash, OPTIONS)).toBe(true);
    expect(recoveryCodeMatches(code.replace(/-/g, "").toLowerCase(), hash, OPTIONS)).toBe(true);
    expect(recoveryCodeMatches(generateRecoveryCodes(1)[0] as string, hash, OPTIONS)).toBe(false);
  });

  it("is keyed: the same code hashes differently under another instance secret", () => {
    const [code] = generateRecoveryCodes(1) as [string];
    expect(hashRecoveryCode(code, OPTIONS)).not.toBe(
      hashRecoveryCode(code, { ...OPTIONS, betterAuthSecret: "other-instance-secret" }),
    );
  });

  it("rejects a malformed stored hash instead of throwing", () => {
    expect(recoveryCodeMatches("ABCDE-FGHJK-LMNPQ-RSTUV", "short", OPTIONS)).toBe(false);
  });
});

describe("sessionAuditorStage (class-gated, FAIL CLOSED)", () => {
  it("reads active only for an explicit `active` on an auditor session", () => {
    expect(
      sessionAuditorStage({
        sessionClass: "auditor",
        scope: { auditorStage: AUDITOR_STAGE_ACTIVE },
      }),
    ).toBe("active");
  });

  it("reads enrolment for an absent, empty or unknown stage", () => {
    for (const scope of [
      null,
      {},
      { auditorStage: "" },
      { auditorStage: "ACTIVE" },
      { auditorStage: "x" },
    ]) {
      expect(sessionAuditorStage({ sessionClass: "auditor", scope })).toBe("enrolment");
    }
  });

  it("is null on every other class, even with a stray key", () => {
    for (const sessionClass of [
      "staff",
      "external_collaborator",
      "funeral_home",
      "patient_portal",
    ] as const) {
      expect(sessionAuditorStage({ sessionClass, scope: { auditorStage: "active" } })).toBeNull();
    }
  });
});
