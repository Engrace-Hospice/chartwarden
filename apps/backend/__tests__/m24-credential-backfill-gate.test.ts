// apps/backend/__tests__/m24-credential-backfill-gate.test.ts — the operator gate on the M24 credential backfill (runbook §8.3.3),
// the sibling of m36-body-backfill-gate.test.ts. A real run needs the ring scheme (a legacy scheme keeps writing legacy rows, so
// the backfill could never converge, and a rollback would then meet rows the old release cannot read) and the recorded escrow-drill
// confirmation everywhere except where NODE_ENV says development or test (it fails closed: an operator's shell often has no
// NODE_ENV). A dry run changes nothing and is always allowed. Infra-free.
import { describe, expect, it } from "vitest";
import {
  CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV,
  CredentialBackfillRefusedError,
  assertCredentialBackfillAllowed,
} from "../src/modules/24-billing-medicaid/jobs/credential-backfill";

const RING = { M24_CREDENTIAL_SEAL_SCHEME: "ring" };
const PRODUCTION_RING = { ...RING, NODE_ENV: "production" };
const CONFIRMED = { [CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV]: "true" };

describe("credential backfill gate", () => {
  it("names the confirmation variable consistently with the M36 one", () => {
    expect(CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV).toBe(
      "M24_CREDENTIAL_BACKFILL_ESCROW_DRILL_CONFIRMED",
    );
  });

  it.each([
    ["unset", {}],
    ["legacy", { M24_CREDENTIAL_SEAL_SCHEME: "legacy" }],
    [
      "legacy in production with the drill confirmed",
      { M24_CREDENTIAL_SEAL_SCHEME: "legacy", NODE_ENV: "production", ...CONFIRMED },
    ],
  ])("refuses a real run while the seal scheme is %s", (_name, env) => {
    expect(() => assertCredentialBackfillAllowed(env, false)).toThrow(
      CredentialBackfillRefusedError,
    );
    expect(() => assertCredentialBackfillAllowed(env, false)).toThrow(/M24_CREDENTIAL_SEAL_SCHEME/);
  });

  it("refuses a real run in production without the escrow-drill confirmation", () => {
    expect(() => assertCredentialBackfillAllowed(PRODUCTION_RING, false)).toThrow(
      CredentialBackfillRefusedError,
    );
    expect(() => assertCredentialBackfillAllowed(PRODUCTION_RING, false)).toThrow(
      new RegExp(CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV),
    );
  });

  it.each(["false", "1", "yes", "", " "])(
    "refuses a production real run when the confirmation is %j",
    (value) => {
      expect(() =>
        assertCredentialBackfillAllowed(
          { ...PRODUCTION_RING, [CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV]: value },
          false,
        ),
      ).toThrow(CredentialBackfillRefusedError);
    },
  );

  it("allows a production real run on the ring scheme once the drill is confirmed", () => {
    expect(() =>
      assertCredentialBackfillAllowed({ ...PRODUCTION_RING, ...CONFIRMED }, false),
    ).not.toThrow();
    expect(() =>
      assertCredentialBackfillAllowed(
        { ...PRODUCTION_RING, [CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV]: " TRUE " },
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

      expect(() => assertCredentialBackfillAllowed(env, false)).toThrow(
        new RegExp(CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV),
      );
      expect(() => assertCredentialBackfillAllowed({ ...env, ...CONFIRMED }, false)).not.toThrow();
    },
  );

  it.each(["development", "test", " Test ", "DEVELOPMENT"])(
    "waives the confirmation only where NODE_ENV says development or test (%j)",
    (nodeEnv) => {
      expect(() =>
        assertCredentialBackfillAllowed({ ...RING, NODE_ENV: nodeEnv }, false),
      ).not.toThrow();
    },
  );

  it("always allows a dry run: it writes nothing, whatever the scheme or environment", () => {
    expect(() => assertCredentialBackfillAllowed({}, true)).not.toThrow();
    expect(() =>
      assertCredentialBackfillAllowed({ M24_CREDENTIAL_SEAL_SCHEME: "legacy" }, true),
    ).not.toThrow();
    expect(() => assertCredentialBackfillAllowed(PRODUCTION_RING, true)).not.toThrow();
  });

  it("refuses a mistyped scheme rather than reading it as legacy", () => {
    expect(() =>
      assertCredentialBackfillAllowed({ M24_CREDENTIAL_SEAL_SCHEME: "rign" }, false),
    ).toThrow(/must be 'legacy' or 'ring'/);
  });
});
