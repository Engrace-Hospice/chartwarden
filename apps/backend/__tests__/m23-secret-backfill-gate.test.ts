// apps/backend/__tests__/m23-secret-backfill-gate.test.ts — the operator gate on the M23 secret backfill (runbook §8.3.3, "M23 secrets:
// operator steps"), the sibling of m24-credential-backfill-gate.test.ts. A real run needs the ring scheme (a legacy scheme keeps writing
// legacy values, so the backfill could never converge, and a rollback would then meet values the previous release cannot read) and the
// recorded escrow-drill confirmation everywhere except where NODE_ENV says development or test (it fails closed: an operator's shell
// often has no NODE_ENV). A dry run changes nothing and is always allowed. Infra-free.
import { describe, expect, it } from "vitest";
import {
  BACKFILL_ESCROW_DRILL_ENV,
  SecretBackfillRefusedError,
  assertSecretBackfillAllowed,
} from "../src/modules/23-billing-medicare/jobs/secret-backfill";

const RING = { M23_SECRET_SEAL_SCHEME: "ring" };
const PRODUCTION_RING = { ...RING, NODE_ENV: "production" };
const CONFIRMED = { [BACKFILL_ESCROW_DRILL_ENV]: "true" };

describe("secret backfill gate", () => {
  it("names the confirmation variable consistently with the M24 one", () => {
    expect(BACKFILL_ESCROW_DRILL_ENV).toBe("M23_SECRET_BACKFILL_ESCROW_DRILL_CONFIRMED");
  });

  it.each([
    ["unset", {}],
    ["legacy", { M23_SECRET_SEAL_SCHEME: "legacy" }],
    [
      "legacy in production with the drill confirmed",
      { M23_SECRET_SEAL_SCHEME: "legacy", NODE_ENV: "production", ...CONFIRMED },
    ],
  ])("refuses a real run while the seal scheme is %s", (_name, env) => {
    expect(() => assertSecretBackfillAllowed(env, false)).toThrow(SecretBackfillRefusedError);
    expect(() => assertSecretBackfillAllowed(env, false)).toThrow(/M23_SECRET_SEAL_SCHEME/);
  });

  it("refuses a real run in production without the escrow-drill confirmation", () => {
    expect(() => assertSecretBackfillAllowed(PRODUCTION_RING, false)).toThrow(
      SecretBackfillRefusedError,
    );
    expect(() => assertSecretBackfillAllowed(PRODUCTION_RING, false)).toThrow(
      new RegExp(BACKFILL_ESCROW_DRILL_ENV),
    );
  });

  it.each(["false", "1", "yes", "", " "])(
    "refuses a production real run when the confirmation is %j",
    (value) => {
      expect(() =>
        assertSecretBackfillAllowed(
          { ...PRODUCTION_RING, [BACKFILL_ESCROW_DRILL_ENV]: value },
          false,
        ),
      ).toThrow(SecretBackfillRefusedError);
    },
  );

  it("allows a production real run on the ring scheme once the drill is confirmed", () => {
    expect(() =>
      assertSecretBackfillAllowed({ ...PRODUCTION_RING, ...CONFIRMED }, false),
    ).not.toThrow();
    expect(() =>
      assertSecretBackfillAllowed(
        { ...PRODUCTION_RING, [BACKFILL_ESCROW_DRILL_ENV]: " TRUE " },
        false,
      ),
    ).not.toThrow();
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["Production", "Production"],
    ["prod", "prod"],
    ["staging", "staging"],
  ])(
    "fails closed when NODE_ENV is %s: an operator shell is often not set to production",
    (_name, nodeEnv) => {
      const env = { ...RING, ...(nodeEnv === undefined ? {} : { NODE_ENV: nodeEnv }) };

      expect(() => assertSecretBackfillAllowed(env, false)).toThrow(
        new RegExp(BACKFILL_ESCROW_DRILL_ENV),
      );
      expect(() => assertSecretBackfillAllowed({ ...env, ...CONFIRMED }, false)).not.toThrow();
    },
  );

  it.each(["development", "test", " Test ", "DEVELOPMENT"])(
    "waives the confirmation only where NODE_ENV says development or test (%j)",
    (nodeEnv) => {
      expect(() =>
        assertSecretBackfillAllowed({ ...RING, NODE_ENV: nodeEnv }, false),
      ).not.toThrow();
    },
  );

  it("always allows a dry run: it writes nothing, whatever the scheme or environment", () => {
    expect(() => assertSecretBackfillAllowed({}, true)).not.toThrow();
    expect(() =>
      assertSecretBackfillAllowed({ M23_SECRET_SEAL_SCHEME: "legacy" }, true),
    ).not.toThrow();
    expect(() => assertSecretBackfillAllowed(PRODUCTION_RING, true)).not.toThrow();
  });

  it("refuses a mistyped scheme rather than reading it as legacy", () => {
    expect(() => assertSecretBackfillAllowed({ M23_SECRET_SEAL_SCHEME: "rign" }, false)).toThrow(
      /must be 'legacy' or 'ring'/,
    );
  });
});
