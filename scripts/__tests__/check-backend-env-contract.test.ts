import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkBackendEnvContract,
  loadCompose,
  renderProductionEnvFile,
} from "../check-compose-policy";

// Every compose service that boots the backend runs assertProductionEnv first, and deploy.sh evaluates only api's environment. The
// real contract (collectEnvProblems) is run against each such service's effective environment, so an optional profile nobody
// starts cannot ship an environment the boot refuses (the hl7-listener once lacked CLAMD_HOST and crash-looped when started).
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const envFile = () =>
  renderProductionEnvFile(
    readFileSync(join(ROOT, "deploy/production/.env.production.example"), "utf8"),
  );

// The x-app-env allow-list stand-in: every name the template documents is passed through, as the real services do for their secrets.
const PASS_THROUGH: Record<string, null> = Object.fromEntries(
  Object.keys(envFile()).map((name) => [name, null]),
);
const BACKEND_COMMAND = ["bun", "run", "apps/backend/src/index.ts"];
const APP_IMAGE = "${CHARTWARDEN_IMAGE:?set}";
// What the contract needs that the rendered template does not carry, as the api service sets it.
const API_LITERALS: Record<string, string> = {
  DATABASE_URL:
    "postgresql://chartwarden_app:${CHARTWARDEN_APP_PASSWORD}@postgres:5432/chartwarden",
  DATABASE_PLATFORM_URL:
    "postgresql://chartwarden_platform_login:${CHARTWARDEN_PLATFORM_PASSWORD}@postgres:5432/chartwarden",
  REDIS_URL: "redis://:${VALKEY_PASSWORD:?set}@valkey:6379",
  CLAMD_HOST: "clamav",
  CLAMD_PORT: "3310",
};
const service = (environment: Record<string, string | null>) => ({
  image: APP_IMAGE,
  command: BACKEND_COMMAND,
  environment: { ...PASS_THROUGH, NODE_ENV: "production", ...environment },
});
const withoutClamdHost = (): Record<string, string> => {
  const { CLAMD_HOST: _dropped, ...rest } = API_LITERALS;
  return rest;
};

describe("checkBackendEnvContract", () => {
  it("passes every service that boots the backend in the committed compose.yml", () => {
    expect(checkBackendEnvContract(loadCompose(), envFile())).toEqual([]);
  });

  it("accepts a service whose environment satisfies the contract", () => {
    const doc = { services: { api: service(API_LITERALS) } };
    expect(checkBackendEnvContract(doc, envFile())).toEqual([]);
  });

  it("fails naming the service and the variable when the scanner host is missing", () => {
    const doc = {
      services: { api: service(API_LITERALS), "hl7-listener": service(withoutClamdHost()) },
    };
    const failures = checkBackendEnvContract(doc, envFile());
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/^hl7-listener: .*CLAMD_HOST is required in production/);
  });

  it("also judges the worker, which boots the backend through worker.ts", () => {
    const worker = {
      ...service(withoutClamdHost()),
      command: ["bun", "run", "apps/backend/src/worker.ts"],
    };
    const failures = checkBackendEnvContract({ services: { worker } }, envFile());
    expect(failures).toEqual([expect.stringMatching(/^worker: .*CLAMD_HOST is required/)]);
  });

  it("takes a value-less name from the env file, and a name the file lacks is not set", () => {
    const doc = { services: { api: service({ ...API_LITERALS, CLAMD_HOST: null }) } };
    expect(checkBackendEnvContract(doc, envFile())[0]).toMatch(/^api: .*CLAMD_HOST is required/);
    expect(checkBackendEnvContract(doc, { ...envFile(), CLAMD_HOST: "clamav" })).toEqual([]);
  });

  it("evaluates a service that extends api, with api's environment inherited", () => {
    const doc = {
      services: {
        api: service(API_LITERALS),
        "seed-api": { extends: { service: "api" }, environment: { CLAMD_HOST: "" } },
      },
    };
    // `CLAMD_HOST: ""` is a pass-through and the file carries none: the derived service lost the host its base had.
    expect(checkBackendEnvContract(doc, envFile())).toEqual([
      expect.stringMatching(/^seed-api: .*CLAMD_HOST is required/),
    ]);
  });

  it("judges a service as production even when it fails to pin NODE_ENV", () => {
    const worker = {
      ...service(withoutClamdHost()),
      environment: { ...PASS_THROUGH, NODE_ENV: "development", ...withoutClamdHost() },
    };
    expect(checkBackendEnvContract({ services: { worker } }, envFile())[0]).toMatch(
      /^worker: .*CLAMD_HOST/,
    );
  });

  it("ignores services that do not run the backend entry point", () => {
    const doc = {
      services: { clamav: { image: `clamav:1@sha256:${"0".repeat(64)}`, environment: {} } },
    };
    expect(checkBackendEnvContract(doc, envFile())).toEqual([]);
  });
});
