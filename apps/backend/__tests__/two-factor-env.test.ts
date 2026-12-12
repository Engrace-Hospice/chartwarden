// M2 / ADR-0034 §3 - the 2FA key-set environment: the production rules in bootstrap/two-factor-env.ts and the runtime reader in
// packages/auth (`assertTwoFactorBootEnv`) must accept and refuse the SAME configurations, because the first runs at deploy time
// and the second at boot; a configuration one accepts and the other refuses is either a deploy that cannot boot or a boot that
// quietly drops a retired key. Every key below is a synthetic constant.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertTwoFactorBootEnv } from "@chartwarden/auth";
import { describe, expect, it } from "vitest";
import {
  twoFactorActiveKeyProblem,
  twoFactorRetiredKeysProblem,
  twoFactorSealSchemeProblem,
} from "../src/bootstrap/two-factor-env";

const key = (fill: number): string => Buffer.alloc(32, fill).toString("base64");
const A = key(0x11);
const B = key(0x22);
const C = key(0x33);
const SHORT = Buffer.alloc(16, 0x44).toString("base64");

interface Case {
  readonly name: string;
  readonly active: string;
  readonly retired?: string;
  readonly scheme?: string;
  readonly accepted: boolean;
}

const CASES: readonly Case[] = [
  { name: "a bare active key (what every host runs today)", active: A, accepted: true },
  { name: "an active key with an id", active: `k2026-12:${A}`, accepted: true },
  { name: "a bare active key of the wrong length", active: SHORT, accepted: false },
  { name: "an active key with an id of the wrong length", active: `k1:${SHORT}`, accepted: false },
  {
    name: "an active key whose id has an illegal character",
    active: `bad id:${A}`,
    accepted: false,
  },
  { name: "an active key with an empty id", active: `:${A}`, accepted: false },
  {
    name: "one retired key beside a bare active key",
    active: A,
    retired: `old:${B}`,
    accepted: true,
  },
  {
    name: "the old bare key retired under the legacy id beside a new active key",
    active: `k2:${B}`,
    retired: `legacy:${A}`,
    accepted: true,
  },
  {
    name: "two retired keys, with a trailing comma and blanks",
    active: `k3:${C}`,
    retired: ` old:${A} ,, old2:${B},`,
    accepted: true,
  },
  { name: "a retired entry with no id", active: A, retired: B, accepted: false },
  {
    name: "a retired key of the wrong length",
    active: A,
    retired: `old:${SHORT}`,
    accepted: false,
  },
  { name: "a retired id declared twice", active: A, retired: `old:${B},old:${C}`, accepted: false },
  {
    name: "a retired id equal to the active id",
    active: `k1:${A}`,
    retired: `k1:${B}`,
    accepted: false,
  },
  {
    name: "a retired legacy id beside a bare active key (which is the legacy id)",
    active: A,
    retired: `legacy:${B}`,
    accepted: false,
  },
  {
    name: "the active key listed again under another id",
    active: `k1:${A}`,
    retired: `old:${A}`,
    accepted: false,
  },
  { name: "the legacy scheme", active: A, scheme: "legacy", accepted: true },
  {
    name: "the ring scheme, in any case and with spaces",
    active: A,
    scheme: " RING ",
    accepted: true,
  },
  { name: "a misspelt scheme", active: A, scheme: "rign", accepted: false },
];

function envOf(entry: Case): Record<string, string> {
  return {
    TWO_FACTOR_ENCRYPTION_KEY: entry.active,
    ...(entry.retired === undefined ? {} : { TWO_FACTOR_ENCRYPTION_KEY_RETIRED: entry.retired }),
    ...(entry.scheme === undefined ? {} : { TWO_FACTOR_SEAL_SCHEME: entry.scheme }),
  };
}

function productionRuleProblem(entry: Case): string | null {
  return (
    twoFactorActiveKeyProblem(entry.active) ??
    (entry.retired?.trim() ? twoFactorRetiredKeysProblem(entry.retired, entry.active) : null) ??
    (entry.scheme?.trim() ? twoFactorSealSchemeProblem(entry.scheme) : null)
  );
}

/** The boot reader's refusal message, or null when it accepts. */
function bootRefusal(entry: Case): string | null {
  try {
    assertTwoFactorBootEnv(envOf(entry));
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("the production env rules and the boot reader agree", () => {
  it.each(CASES)("$name", (entry) => {
    // Act
    const problem = productionRuleProblem(entry);
    const refusal = bootRefusal(entry);

    // Assert
    expect(problem === null).toBe(entry.accepted);
    expect(refusal === null).toBe(entry.accepted);
  });
});

describe("a refusal never repeats a key or the scheme that was configured", () => {
  const FORBIDDEN = [A, B, C, SHORT, "rign"];

  it.each(CASES.filter((entry) => !entry.accepted))("$name", (entry) => {
    // Act
    const problem = productionRuleProblem(entry);
    const refusal = bootRefusal(entry);

    // Assert
    expect(problem).not.toBeNull();
    expect(refusal).not.toBeNull();
    for (const text of [problem ?? "", refusal ?? ""]) {
      for (const value of FORBIDDEN) expect(text).not.toContain(value);
    }
  });
});

describe("wiring: the boot check is called where it must be (source-level regression guard)", () => {
  it("index.ts validates the 2FA key set and scheme at boot", () => {
    const index = readFileSync(join(__dirname, "..", "src/index.ts"), "utf8");

    // a statement of its own on a line that is not a comment, so a commented-out call does not satisfy the guard
    expect(index).toMatch(/^[ \t]*assertTwoFactorBootEnv\(process\.env\);/m);
  });
});
