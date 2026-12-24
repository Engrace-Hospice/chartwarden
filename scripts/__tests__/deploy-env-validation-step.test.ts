import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// deploy.sh runs one `bun -e` one-liner inside the NEW api image before it touches the schema: it must refuse a configuration
// the production contract would refuse, and it must never print "validated" for a run mode that is not production (the contract
// itself is a no-op outside production, so an unchecked mode would pass vacuously).
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEPLOY = readFileSync(join(ROOT, "deploy/production/deploy.sh"), "utf8");
const TEMPLATE = readFileSync(join(ROOT, "deploy/production/.env.production.example"), "utf8");
const STEP = /^\s*bun -e '([^']*assertProductionEnv[^']*)'; then$/m.exec(DEPLOY)?.[1] ?? "";

const run = (env: Record<string, string>) => {
  // The deploy command runs inside the built image, which does not receive the checkout's local .env.
  // Keep this contract test deterministic and prevent host-only clearinghouse settings from leaking in.
  const r = spawnSync("bun", ["--no-env-file", "-e", STEP], {
    cwd: ROOT,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
  });
  // stdout alone says whether the step reported success: a thrown error prints the source line, which contains the success text.
  return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
};

/** What bootstrap-vps.sh does with the template: every placeholder becomes its own fresh synthetic secret. */
const renderedTemplate = (): Record<string, string> =>
  Object.fromEntries(
    TEMPLATE.split("\n").flatMap((line) => {
      const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
      if (!m?.[1]) return [];
      const value = (m[2] ?? "").replace(/REPLACE_WITH_[A-Z0-9_]+/g, (token) =>
        token === "REPLACE_WITH_BASE64_32_BYTES"
          ? randomBytes(32).toString("base64")
          : randomBytes(32).toString("hex"),
      );
      return [[m[1], value]];
    }),
  );

const validProduction = (): Record<string, string> => ({
  ...renderedTemplate(),
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://chartwarden_app:x@postgres:5432/chartwarden",
  DATABASE_PLATFORM_URL: "postgresql://chartwarden_platform_login:x@postgres:5432/chartwarden",
  REDIS_URL: `redis://:${"v".repeat(32)}@valkey:6379`,
  CLAMD_HOST: "clamav",
  CLAMD_PORT: "3310",
  // the template ships its reason line commented out, so a host fills it in
  CHARTWARDEN_INMEM_ASSERT_REASON: "CHG-0002 synthetic standing exception",
  M23_X12_GATEWAY_URL: "https://x12.gateway.chartwarden.health",
  M23_MAC_GATEWAY_URL: "https://mac.gateway.chartwarden.health",
  M34_PROVISION_GATEWAY_URL: "https://provision.gateway.chartwarden.health",
});

describe("deploy.sh env-validation step", () => {
  it("is found in deploy.sh", () => {
    expect(STEP).toContain("assertProductionEnv");
  });

  it("validates a complete production environment", () => {
    const r = run(validProduction());
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("production environment contract validated");
  });

  it("refuses an incomplete production environment", () => {
    const r = run({ NODE_ENV: "production" });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/Production environment validation failed/);
    expect(r.stdout).not.toContain("production environment contract validated");
  });

  it.each([
    ["unset", undefined],
    ["a near miss", "Production"],
    ["a trailing space", "production "],
    ["another run mode", "development"],
    ["empty", ""],
  ])("never reports success when NODE_ENV is %s", (_label, value) => {
    const env = validProduction();
    if (value === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = value;
    const r = run(env);
    expect(r.code).not.toBe(0);
    expect(r.stdout).not.toContain("production environment contract validated");
    expect(r.out).toContain("must be exactly production");
  });
});
