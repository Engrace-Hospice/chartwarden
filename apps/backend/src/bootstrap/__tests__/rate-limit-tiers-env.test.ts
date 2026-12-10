// The per-minute rate-limit settings are positive whole numbers or the boot refuses, in production through the env contract
// and in every environment through the parser the composition root uses (a value that is not a number must never reach the limiter).
import { describe, expect, it } from "vitest";
import { collectEnvProblems, rateLimitEnvProblems, rateLimitTiersFromEnv } from "../env";

const UNAUTH = "RATE_LIMIT_UNAUTHENTICATED_PER_MINUTE";
const AUTH = "RATE_LIMIT_AUTHENTICATED_PER_MINUTE";
const DEFAULTS = { unauthenticatedPerMinute: 30, authenticatedPerMinute: 600 };

const INVALID = [
  ["non-numeric", "abc"],
  ["not-a-number literal", "NaN"],
  ["infinity", "Infinity"],
  ["zero", "0"],
  ["zero with leading zeros", "00"],
  ["negative", "-5"],
  ["negative zero", "-0"],
  ["fractional", "1.5"],
  ["fraction below one", "0.5"],
  ["exponent form", "1e3"],
  ["hexadecimal", "0x10"],
  ["explicit plus sign", "+5"],
  ["number with a unit", "300/min"],
  ["thousands separator", "1,000"],
  ["beyond the safe integer range", "99999999999999999999"],
] as const;

describe("rateLimitEnvProblems", () => {
  it.each(["1", "30", "300", "3000", " 300 "])("accepts %j for both settings", (value) => {
    expect(rateLimitEnvProblems({ [UNAUTH]: value, [AUTH]: value })).toEqual([]);
  });

  it("treats unset, empty and blank values as not configured", () => {
    expect(rateLimitEnvProblems({})).toEqual([]);
    expect(rateLimitEnvProblems({ [UNAUTH]: "", [AUTH]: "   " })).toEqual([]);
  });

  it.each(INVALID)("refuses a %s value, naming the setting and what is required", (_label, bad) => {
    for (const key of [UNAUTH, AUTH]) {
      const problems = rateLimitEnvProblems({ [key]: bad });
      expect(problems.map((p) => p.key)).toEqual([key]);
      expect(problems[0]?.problem).toMatch(/positive whole number/);
    }
  });

  it("reports both settings when both are wrong", () => {
    expect(rateLimitEnvProblems({ [UNAUTH]: "abc", [AUTH]: "0" }).map((p) => p.key)).toEqual([
      UNAUTH,
      AUTH,
    ]);
  });
});

describe("the production env contract", () => {
  const keys = (env: Record<string, string>) =>
    collectEnvProblems({ NODE_ENV: "production", ...env })
      .map((p) => p.key)
      .filter((k) => k === UNAUTH || k === AUTH);

  it("refuses an invalid setting at boot", () => {
    expect(keys({ [UNAUTH]: "abc" })).toEqual([UNAUTH]);
    expect(keys({ [AUTH]: "-1" })).toEqual([AUTH]);
  });

  it("accepts valid and absent settings", () => {
    expect(keys({ [UNAUTH]: "300", [AUTH]: "3000" })).toEqual([]);
    expect(keys({})).toEqual([]);
  });
});

describe("rateLimitTiersFromEnv", () => {
  it("returns undefined (the shipped defaults) when the unauthenticated override is not configured", () => {
    expect(rateLimitTiersFromEnv({}, DEFAULTS)).toBeUndefined();
    expect(rateLimitTiersFromEnv({ [UNAUTH]: "  " }, DEFAULTS)).toBeUndefined();
  });

  it("parses the override and keeps the default for the authenticated tier when it is unset", () => {
    expect(rateLimitTiersFromEnv({ [UNAUTH]: "300" }, DEFAULTS)).toEqual({
      unauthenticatedPerMinute: 300,
      authenticatedPerMinute: 600,
    });
    expect(rateLimitTiersFromEnv({ [UNAUTH]: " 300 ", [AUTH]: "3000" }, DEFAULTS)).toEqual({
      unauthenticatedPerMinute: 300,
      authenticatedPerMinute: 3000,
    });
  });

  it.each(INVALID)(
    "refuses a %s value in any environment instead of handing the limiter a bad number",
    (_label, bad) => {
      for (const nodeEnv of ["production", "development", "test", undefined]) {
        const base = nodeEnv ? { NODE_ENV: nodeEnv } : {};
        expect(() => rateLimitTiersFromEnv({ ...base, [UNAUTH]: bad }, DEFAULTS)).toThrow(
          new RegExp(`${UNAUTH}.*positive whole number`),
        );
        expect(() =>
          rateLimitTiersFromEnv({ ...base, [UNAUTH]: "300", [AUTH]: bad }, DEFAULTS),
        ).toThrow(new RegExp(`${AUTH}.*positive whole number`));
      }
    },
  );
});
