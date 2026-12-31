import { randomBytes } from "node:crypto";
// packages/auth/__tests__/totp-verifier.test.ts — M2 §4.4 TOTP step-up verifier.
//
// THE GAP THIS CLOSES. Step-up qualifies on WebAuthn or TOTP (SMS never, D9). The WebAuthn half has had
// a real verifier since `webauthn-verifier.ts` landed; the TOTP half had only `createCodeVerifier`, a
// slice adapter that accepts one hard-coded string. So there was no production TOTP verification
// anywhere in the platform — which did not show, because the step-up ROUTE was never mounted either and
// nothing ever asked.
//
// WHAT MAKES THESE TESTS REAL. The secret is written through TWO encryption layers — Better Auth's own
// `symmetricEncrypt` envelope, then the repo's ADR-0034 at-rest seal over that — and the fixtures below
// build the stored value the same way the write path does, with the same primitives, rather than
// hand-rolling a shape that happens to decrypt. A test that constructed the ciphertext with the
// verifier's own logic would prove only that the function is self-consistent.
//
// The generated code comes from `createOTP(...).totp()` — the vendor's own generator, which is what a
// real authenticator app implements. So the pass case exercises the actual algorithm, not a stub.
import { createOTP } from "@better-auth/utils/otp";
import { symmetricEncrypt } from "better-auth/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { TotpEnrolmentStore } from "../src/identity/totp-verifier";
import { createTotpStepUpVerifier } from "../src/identity/totp-verifier";
import { seal } from "../src/identity/two-factor-crypto";
import {
  TWO_FACTOR_ACTIVE_KEY_ENV,
  TWO_FACTOR_RETIRED_KEYS_ENV,
  loadTwoFactorKeySet,
} from "../src/identity/two-factor-key-set";
import {
  type TwoFactorResealEvent,
  classifyTwoFactorValue,
  openTwoFactorValue,
  sealTwoFactorValue,
} from "../src/identity/two-factor-ring-seal";

const USER = "user_1";
const SECRET = "JBSWY3DPEHPK3PXP"; // a base32 TOTP secret, the shape enrolment produces
const BETTER_AUTH_SECRET = "better-auth-instance-secret";
const KEK = randomBytes(32);

/** The value that actually lands in `two_factor.secret_encrypted`: seal(symmetricEncrypt(secret)). */
let storedValue: string;
/** The Better-Auth-encrypted value WITHOUT the repo's outer seal (a pre-ADR-0034 row). */
let unsealedValue: string;

beforeAll(async () => {
  unsealedValue = await symmetricEncrypt({ key: BETTER_AUTH_SECRET, data: SECRET });
  storedValue = seal(unsealedValue, KEK);
});

const storeOf = (secretEncrypted: string | null): TotpEnrolmentStore => ({
  findEnrolment: () => (secretEncrypted === null ? null : { secretEncrypted }),
});

const verifierOver = (secretEncrypted: string | null) =>
  createTotpStepUpVerifier(storeOf(secretEncrypted), {
    betterAuthSecret: BETTER_AUTH_SECRET,
    encryptionKey: KEK,
  });

/** The code a real authenticator app would show right now. */
const currentCode = () => createOTP(SECRET, { digits: 6, period: 30 }).totp();

describe("createTotpStepUpVerifier (M2 §4.4)", () => {
  it("accepts the current code, unwrapping BOTH encryption layers", async () => {
    const verifier = verifierOver(storedValue);
    expect(await verifier.verify({ userId: USER, totpCode: await currentCode() })).toEqual({
      ok: true,
    });
  });

  it("accepts a row written before the ADR-0034 seal existed", async () => {
    // `isSealed` decides per row rather than assuming, so a deployment that enabled the encrypting
    // adapter after some enrolments still verifies the older ones instead of reading them as corrupt.
    const verifier = verifierOver(unsealedValue);
    expect(await verifier.verify({ userId: USER, totpCode: await currentCode() })).toEqual({
      ok: true,
    });
  });

  it("refuses a wrong code", async () => {
    const verifier = verifierOver(storedValue);
    const wrong = String((Number(await currentCode()) + 1) % 1_000_000).padStart(6, "0");
    expect(await verifier.verify({ userId: USER, totpCode: wrong })).toEqual({
      ok: false,
      reason: "totp_code_invalid",
    });
  });

  it("refuses a malformed code without touching the store", async () => {
    let reads = 0;
    const verifier = createTotpStepUpVerifier(
      {
        findEnrolment: () => {
          reads++;
          return { secretEncrypted: storedValue };
        },
      },
      { betterAuthSecret: BETTER_AUTH_SECRET, encryptionKey: KEK },
    );
    for (const code of ["", "12345", "1234567", "abcdef", "12 34 56"]) {
      expect(await verifier.verify({ userId: USER, totpCode: code })).toEqual({
        ok: false,
        reason: "totp_code_malformed",
      });
    }
    expect(reads).toBe(0); // shape first, decrypt second — no point unwrapping for a non-code
  });

  it("refuses when the user has no TOTP enrolment", async () => {
    expect(
      await verifierOver(null).verify({ userId: USER, totpCode: await currentCode() }),
    ).toEqual({ ok: false, reason: "totp_not_enrolled" });
  });

  it("refuses — never throws — when the secret cannot be decrypted", async () => {
    // The branch that fires if the vendor changes its at-rest format, or a key is rotated without
    // re-wrapping. A throw here would surface as a 500; the route's contract needs a false so the
    // failure lands on the lockout counter instead of the error handler.
    const wrongKek = createTotpStepUpVerifier(storeOf(storedValue), {
      betterAuthSecret: BETTER_AUTH_SECRET,
      encryptionKey: randomBytes(32),
    });
    // a legacy row that no configured key opens is the rotated-out-too-early case: its own reason routes to recovery
    expect(await wrongKek.verify({ userId: USER, totpCode: await currentCode() })).toEqual({
      ok: false,
      reason: "totp_key_unavailable",
    });

    const wrongAuthSecret = createTotpStepUpVerifier(storeOf(storedValue), {
      betterAuthSecret: "not-the-instance-secret",
      encryptionKey: KEK,
    });
    expect(await wrongAuthSecret.verify({ userId: USER, totpCode: await currentCode() })).toEqual({
      ok: false,
      reason: "totp_secret_unreadable",
    });

    const garbage = verifierOver("not-encrypted-anything");
    expect(await garbage.verify({ userId: USER, totpCode: await currentCode() })).toEqual({
      ok: false,
      reason: "totp_secret_unreadable",
    });
  });

  it("refuses when no Better Auth secret is configured, rather than skipping that layer", async () => {
    const unconfigured = createTotpStepUpVerifier(storeOf(storedValue), {
      betterAuthSecret: "",
      encryptionKey: KEK,
    });
    expect(await unconfigured.verify({ userId: USER, totpCode: await currentCode() })).toEqual({
      ok: false,
      reason: "totp_secret_unreadable",
    });
  });

  it("verifies one user's code against ONE user's secret — the store is the only lookup", async () => {
    // The verifier holds no user state: it asks the store for THIS user's enrolment and verifies
    // against that alone. A second user's code cannot pass because a different secret produces a
    // different code, and the store never returns anyone else's row.
    const otherSecret = "MFRGGZDFMZTWQ2LK";
    const otherStored = seal(
      await symmetricEncrypt({ key: BETTER_AUTH_SECRET, data: otherSecret }),
      KEK,
    );
    const verifier = verifierOver(otherStored);
    expect(await verifier.verify({ userId: USER, totpCode: await currentCode() })).toEqual({
      ok: false,
      reason: "totp_code_invalid",
    });
    const otherCode = await createOTP(otherSecret, { digits: 6, period: 30 }).totp();
    expect(await verifier.verify({ userId: USER, totpCode: otherCode })).toEqual({ ok: true });
  });
});

// ADR-0034 §3 — the key set, the ring envelope bound to the user, and the re-seal on a successful verification.
describe("createTotpStepUpVerifier — key rotation and the ring envelope", () => {
  const KEY_A = Buffer.alloc(32, 0xa1);
  const KEY_B = Buffer.alloc(32, 0xb2);
  const SET_A = loadTwoFactorKeySet({ [TWO_FACTOR_ACTIVE_KEY_ENV]: KEY_A.toString("base64") });
  const SET_B_RETIRING_A = loadTwoFactorKeySet({
    [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B.toString("base64")}`,
    [TWO_FACTOR_RETIRED_KEYS_ENV]: `legacy:${KEY_A.toString("base64")}`,
  });
  const SET_B_ALONE = loadTwoFactorKeySet({
    [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B.toString("base64")}`,
  });

  /** A store that holds one value and records every compare-and-set the verifier asks for. */
  const mutableStore = (initial: string, over: { failWrites?: boolean } = {}) => {
    const state = { value: initial, writes: 0 };
    const store: TotpEnrolmentStore = {
      findEnrolment: () => ({ secretEncrypted: state.value }),
      resealSecret: (_userId, expected, next) => {
        state.writes += 1;
        if (over.failWrites) throw new Error("connection reset");
        if (state.value !== expected) return false;
        state.value = next;
        return true;
      },
    };
    return { state, store };
  };

  const verifierFor = (
    store: TotpEnrolmentStore,
    keySet: typeof SET_A,
    scheme: "legacy" | "ring",
    events: TwoFactorResealEvent[] = [],
  ) =>
    createTotpStepUpVerifier(store, {
      betterAuthSecret: BETTER_AUTH_SECRET,
      keySet,
      scheme,
      onReseal: (event) => events.push(event),
    });

  it("verifies a row sealed in the ring envelope, bound to this user", async () => {
    const ringValue = sealTwoFactorValue(unsealedValue, {
      keySet: SET_A,
      scheme: "ring",
      userId: USER,
      field: "secret",
    });
    const { store } = mutableStore(ringValue);

    expect(
      await verifierFor(store, SET_A, "legacy").verify({
        userId: USER,
        totpCode: await currentCode(),
      }),
    ).toEqual({ ok: true });
  });

  it("refuses a ring row copied to ANOTHER USER's enrolment", async () => {
    const ringValue = sealTwoFactorValue(unsealedValue, {
      keySet: SET_A,
      scheme: "ring",
      userId: USER,
      field: "secret",
    });
    const { store } = mutableStore(ringValue);

    expect(
      await verifierFor(store, SET_A, "ring").verify({
        userId: "user_2",
        totpCode: await currentCode(),
      }),
    ).toEqual({ ok: false, reason: "totp_secret_unreadable" });
  });

  it("verifies a LEGACY row through a rotation (B active, A retired) and re-seals it under B", async () => {
    // Arrange: the row was sealed by the current format under A; the flag is on and B is now active
    const { state, store } = mutableStore(seal(unsealedValue, KEY_A));
    const events: TwoFactorResealEvent[] = [];

    // Act
    const result = await verifierFor(store, SET_B_RETIRING_A, "ring", events).verify({
      userId: USER,
      totpCode: await currentCode(),
    });

    // Assert: verified, moved to the ring envelope under k2, still verifies with A gone
    expect(result).toEqual({ ok: true });
    expect(state.value.startsWith("k2:")).toBe(true);
    expect(
      openTwoFactorValue(state.value, { keySet: SET_B_ALONE, userId: USER, field: "secret" })
        .plaintext,
    ).toBe(unsealedValue);
    expect(events).toEqual([{ outcome: "resealed", fields: ["secret"], toKeyId: "k2" }]);
    expect(
      await verifierFor(store, SET_B_ALONE, "ring").verify({
        userId: USER,
        totpCode: await currentCode(),
      }),
    ).toEqual({ ok: true });
  });

  it("is idempotent: a second verification of a re-sealed row writes nothing", async () => {
    const { state, store } = mutableStore(seal(unsealedValue, KEY_A));
    const verifier = verifierFor(store, SET_B_RETIRING_A, "ring");

    await verifier.verify({ userId: USER, totpCode: await currentCode() });
    await verifier.verify({ userId: USER, totpCode: await currentCode() });

    expect(state.writes).toBe(1);
  });

  it("does not re-seal while the flag is off (scheme legacy), and not on a wrong code", async () => {
    const legacy = seal(unsealedValue, KEY_A);
    const flagOff = mutableStore(legacy);
    await verifierFor(flagOff.store, SET_A, "legacy").verify({
      userId: USER,
      totpCode: await currentCode(),
    });
    expect(flagOff.state.writes).toBe(0);

    const wrongCode = mutableStore(legacy);
    const wrong = String((Number(await currentCode()) + 1) % 1_000_000).padStart(6, "0");
    expect(
      await verifierFor(wrongCode.store, SET_A, "ring").verify({ userId: USER, totpCode: wrong }),
    ).toEqual({ ok: false, reason: "totp_code_invalid" });
    expect(wrongCode.state.writes).toBe(0);
  });

  it("never fails the verification because the re-seal failed (reported, not thrown)", async () => {
    const { state, store } = mutableStore(seal(unsealedValue, KEK), { failWrites: true });
    const events: TwoFactorResealEvent[] = [];
    const verifier = verifierFor(
      store,
      loadTwoFactorKeySet({ [TWO_FACTOR_ACTIVE_KEY_ENV]: KEK.toString("base64") }),
      "ring",
      events,
    );

    const result = await verifier.verify({ userId: USER, totpCode: await currentCode() });

    expect(result).toEqual({ ok: true });
    expect(classifyTwoFactorValue(state.value)).toBe("legacy"); // the failed write changed nothing
    expect(events).toEqual([{ outcome: "failed", fields: ["secret"], toKeyId: "legacy" }]);
  });

  it("reports a lost compare-and-set as a conflict and leaves the row as the other writer left it", async () => {
    const { state, store } = mutableStore(seal(unsealedValue, KEY_A));
    const racing: TotpEnrolmentStore = {
      findEnrolment: store.findEnrolment,
      resealSecret: () => false,
    };
    const events: TwoFactorResealEvent[] = [];

    const result = await verifierFor(racing, SET_A, "ring", events).verify({
      userId: USER,
      totpCode: await currentCode(),
    });

    expect(result).toEqual({ ok: true });
    expect(events).toEqual([{ outcome: "conflict", fields: ["secret"], toKeyId: "legacy" }]);
    expect(classifyTwoFactorValue(state.value)).toBe("legacy");
  });

  it("works with a store that cannot re-seal (no resealSecret): verifies, writes nothing", async () => {
    const result = await verifierFor(storeOf(seal(unsealedValue, KEY_A)), SET_A, "ring").verify({
      userId: USER,
      totpCode: await currentCode(),
    });

    expect(result).toEqual({ ok: true });
  });

  it("refuses with a DISTINCT reason that carries no key material when the row names a key this host no longer holds", async () => {
    // Arrange: sealed under k2, read by a host that holds only the legacy-id key A (k2 was removed, or never added)
    const ringUnderB = sealTwoFactorValue(unsealedValue, {
      keySet: SET_B_ALONE,
      scheme: "ring",
      userId: USER,
      field: "secret",
    });

    // Act
    const result = await verifierFor(storeOf(ringUnderB), SET_A, "ring").verify({
      userId: USER,
      totpCode: await currentCode(),
    });

    // Assert: a refusal (the lockout path), not a throw, with a reason the operator can route to recovery
    expect(result).toEqual({ ok: false, reason: "totp_key_unavailable" });
  });

  it("rotation rehearsal: legacy row → rotate → verify re-seals → A removed → re-sealed user verifies, the other is refused", async () => {
    const resealedUser = mutableStore(seal(unsealedValue, KEY_A));
    const untouchedUser = mutableStore(seal(unsealedValue, KEY_A));

    await verifierFor(resealedUser.store, SET_B_RETIRING_A, "ring").verify({
      userId: USER,
      totpCode: await currentCode(),
    });

    const afterRemoval = (store: TotpEnrolmentStore) => verifierFor(store, SET_B_ALONE, "ring");
    expect(
      await afterRemoval(resealedUser.store).verify({
        userId: USER,
        totpCode: await currentCode(),
      }),
    ).toEqual({ ok: true });
    expect(
      await afterRemoval(untouchedUser.store).verify({
        userId: "user_2",
        totpCode: await currentCode(),
      }),
    ).toEqual({ ok: false, reason: "totp_key_unavailable" });
  });
});
