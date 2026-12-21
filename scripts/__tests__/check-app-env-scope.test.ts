import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  APPLICATION_SERVICES,
  APP_ENV_NOT_DELIVERED,
  RESET,
  checkAppEnvCoverage,
  checkAppEnvIsolation,
  checkEnvTemplateDelivery,
  checkNodeEnvPinned,
  composeOverlayPaths,
  loadCompose,
  scanEnvNamesRead,
} from "../check-compose-policy";

// The long-running application services (api, worker, hl7-listener and the seed clone of api) must receive an explicit list of
// variables, never the whole .env.production: the file also carries the credentials of the one-shot and overlay services.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const APP_IMAGE = "${CHARTWARDEN_IMAGE:?set}";
const bounded = { mem_limit: "1g", cpus: 1 };
const ALLOW = { ALPHA: null, BETA: null };

const doc = (services: Record<string, object>, allow: object | null = ALLOW) => ({
  "x-app-env": allow,
  services,
});
const app = (extra: object = {}) => ({
  image: APP_IMAGE,
  ...bounded,
  environment: { ...ALLOW, PORT: "3000" },
  ...extra,
});
const wellFormed = () =>
  doc({
    api: app(),
    worker: app(),
    "hl7-listener": app(),
    "seed-api": { extends: { service: "api" } },
    migrate: { image: APP_IMAGE, ...bounded, env_file: ".env.production" },
  });

describe("arch:compose-policy — application services hold no privileged credential", () => {
  it("accepts services that carry the allow-list and one-shot services that read the whole file", () => {
    expect(checkAppEnvIsolation(wellFormed())).toEqual([]);
  });

  it.each([
    ["a string", ".env.production"],
    ["a list entry", [".env.production", { path: ".audit-archive.env", required: false }]],
    ["a path object", { path: "./.env.production", required: true }],
  ])("rejects an application service whose env_file is .env.production (%s)", (_label, envFile) => {
    const out = checkAppEnvIsolation(
      doc({ ...wellFormed().services, api: app({ env_file: envFile }) }),
    );
    expect(out.join("\n")).toMatch(/api: .*env_file.*\.env\.production/);
  });

  it("rejects the file reaching an application service through extends", () => {
    const services = {
      ...wellFormed().services,
      "seed-api": { extends: { service: "api" }, env_file: ".env.production" },
    };
    expect(checkAppEnvIsolation(doc(services)).join("\n")).toMatch(/seed-api: .*env_file/);
  });

  it.each([
    "POSTGRES_PASSWORD",
    "SEAWEEDFS_ADMIN_ACCESS_KEY",
    "SEAWEEDFS_ADMIN_SECRET_KEY",
    "SEAWEEDFS_SSE_KEK",
    "OBJECT_COPY_TARGET_SECRET_KEY",
    "BACKUP_OFFSITE_S3_ACCESS_KEY",
    "DATABASE_ADMIN_URL",
    "PROVISION_DATABASE_URL",
  ])("rejects %s among an application service's variables", (key) => {
    const worker = app({ environment: { ...ALLOW, [key]: null } });
    const out = checkAppEnvIsolation(doc({ ...wellFormed().services, worker }));
    expect(out.join("\n")).toContain(`worker: ${key}`);
  });

  it.each([
    ["braced", "postgresql://postgres:${POSTGRES_PASSWORD}@postgres:5432/db"],
    ["bare", "postgresql://postgres:$POSTGRES_PASSWORD@postgres:5432/db"],
  ])(
    "rejects the superuser password spliced into a value, %s (a connection string is the same credential)",
    (_form, url) => {
      const environment = { ...ALLOW, DATABASE_URL: url };
      const out = checkAppEnvIsolation(
        doc({ ...wellFormed().services, api: app({ environment }) }),
      );
      expect(out.join("\n")).toMatch(/api: DATABASE_URL.*POSTGRES_PASSWORD/);
    },
  );

  it("requires the allow-list, and keeps privileged names out of it", () => {
    expect(checkAppEnvIsolation(doc(wellFormed().services, null)).join("\n")).toMatch(
      /x-app-env.*missing/,
    );
    const polluted = doc(wellFormed().services, { ...ALLOW, POSTGRES_PASSWORD: null });
    expect(checkAppEnvIsolation(polluted).join("\n")).toMatch(/x-app-env: POSTGRES_PASSWORD/);
  });

  it("requires every application service to carry every allow-listed name", () => {
    const worker = app({ environment: { ALPHA: null } });
    expect(checkAppEnvIsolation(doc({ ...wellFormed().services, worker })).join("\n")).toMatch(
      /worker: .*BETA/,
    );
  });

  it("respects a variable a service clears with !reset", () => {
    const services = {
      ...wellFormed().services,
      "seed-api": { extends: { service: "api" }, environment: { BETA: RESET } },
    };
    expect(checkAppEnvIsolation(doc(services)).join("\n")).toMatch(/seed-api: .*BETA/);
  });

  it("rejects a service that runs the application image and is neither an application service nor a known one-shot", () => {
    const out = checkAppEnvIsolation(
      doc({ ...wellFormed().services, reporter: { image: APP_IMAGE, ...bounded } }),
    );
    expect(out.join("\n")).toMatch(/reporter: runs the application image/);
  });

  it("names the services it covers", () => {
    expect([...APPLICATION_SERVICES]).toEqual(["api", "worker", "hl7-listener", "seed-api"]);
  });

  it("holds on the real production compose file", () => {
    expect(checkAppEnvIsolation(loadCompose())).toEqual([]);
  });
});

describe("arch:compose-policy — every variable the backend reads is delivered or reasoned away", () => {
  const allowed = (...names: string[]) => doc({}, Object.fromEntries(names.map((n) => [n, null])));

  it("flags a variable the source reads that is neither allow-listed nor excluded with a reason", () => {
    const out = checkAppEnvCoverage(allowed("ALPHA"), new Set(["ALPHA", "NEW_FLAG"]));
    expect(out).toEqual([expect.stringContaining("NEW_FLAG")]);
  });

  it("accepts a name that is excluded with a reason", () => {
    const excluded = Object.keys(APP_ENV_NOT_DELIVERED)[0] ?? "";
    expect(excluded).not.toBe("");
    expect(checkAppEnvCoverage(allowed("ALPHA"), new Set(["ALPHA", excluded]))).toEqual([]);
  });

  it("refuses a name that is both allow-listed and excluded", () => {
    const excluded = Object.keys(APP_ENV_NOT_DELIVERED)[0] ?? "";
    const out = checkAppEnvCoverage(allowed(excluded), new Set([excluded]));
    expect(out.join("\n")).toMatch(/both/);
  });

  it("holds on the real source tree and compose file", () => {
    const read = scanEnvNamesRead(ROOT);
    expect(read.size).toBeGreaterThan(150);
    expect(checkAppEnvCoverage(loadCompose(), read)).toEqual([]);
  });

  it("finds the variables operators set and the app reads through helpers", () => {
    const read = scanEnvNamesRead(ROOT);
    for (const name of [
      "BETTER_AUTH_SECRET",
      "PLATFORM_CONSOLE_ALLOWED_CIDRS",
      "CHARTWARDEN_INMEM_ASSERT",
      "TWILIO_ACCOUNT_SID",
      "VAPID_PRIVATE_KEY",
      "POSTMARK_SERVER_TOKEN",
      // named only as a literal argument to a local helper (`val(env, "X")`), and absent from both examples as an assignment
      "TWILIO_MESSAGING_SERVICE_SID",
    ]) {
      expect(read.has(name), name).toBe(true);
    }
  });

  it("delivers the settings the backend reads through its own helpers, documented or not", () => {
    const delivered = Object.keys(
      (loadCompose() as { "x-app-env"?: Record<string, unknown> | null })["x-app-env"] ?? {},
    );
    for (const name of [
      "TWILIO_MESSAGING_SERVICE_SID",
      "M11_HELD_WARN_AFTER_HOURS",
      "M11_HELD_CRITICAL_AFTER_HOURS",
    ]) {
      expect(delivered, name).toContain(name);
    }
  });
});

describe("arch:compose-policy — every documented .env.production key is delivered or consumed", () => {
  const compose = (extra = "") => [`image: x\n  environment: \${USED_BY_COMPOSE}\n${extra}`];

  it("accepts an allow-listed key, a key compose interpolates and a key a deploy script reads", () => {
    const template = "ALPHA=1\nUSED_BY_COMPOSE=2\nCHARTWARDEN_SMOKE_EMAIL=\n";
    expect(checkEnvTemplateDelivery(doc({}), template, compose())).toEqual([]);
  });

  it("flags a key that no service receives and nothing interpolates, commented or not", () => {
    const out = checkEnvTemplateDelivery(
      doc({}),
      "ALPHA=1\nDROPPED=1\n# ALSO_DROPPED=\n",
      compose(),
    );
    expect(out).toEqual([
      expect.stringContaining("DROPPED"),
      expect.stringContaining("ALSO_DROPPED"),
    ]);
  });

  it("holds on the real template, compose file and overlays", () => {
    const template = readFileSync(join(ROOT, "deploy/production/.env.production.example"), "utf8");
    const files = ["deploy/production/compose.yml", ...composeOverlayPaths(ROOT)];
    const texts = files.map((p) => readFileSync(join(ROOT, p), "utf8"));
    expect(checkEnvTemplateDelivery(loadCompose(), template, texts)).toEqual([]);
  });
});

// The code reads production as the exact string "production": a service on the application image that does not pin it runs in
// whatever mode the image or an env file happens to give it, and every production requirement is skipped for any other value.
describe("arch:compose-policy — every service on the application image pins NODE_ENV: production", () => {
  const pinned = (extra: object = {}) => ({
    ...app(),
    environment: { ...ALLOW, NODE_ENV: "production" },
    ...extra,
  });
  const services = () => ({
    api: pinned(),
    worker: pinned(),
    "seed-api": { extends: { service: "api" } },
    migrate: pinned({ env_file: ".env.production" }),
    postgres: { image: "postgres:18@sha256:abc", ...bounded },
  });

  it("accepts pinned services, inherited pins, and services on other images", () => {
    expect(checkNodeEnvPinned(doc(services()))).toEqual([]);
  });

  it.each([
    ["absent", { ...ALLOW }],
    ["a pass-through with no literal", { ...ALLOW, NODE_ENV: null }],
    ["a near miss", { ...ALLOW, NODE_ENV: "Production" }],
    ["another run mode", { ...ALLOW, NODE_ENV: "development" }],
  ])("rejects an application service whose NODE_ENV is %s", (_label, environment) => {
    const out = checkNodeEnvPinned(doc({ ...services(), worker: pinned({ environment }) }));
    expect(out).toEqual([expect.stringMatching(/^worker: .*NODE_ENV/)]);
  });

  it("rejects an inheriting service that clears the pin with !reset", () => {
    const seed = { extends: { service: "api" }, environment: { NODE_ENV: RESET } };
    const out = checkNodeEnvPinned(doc({ ...services(), "seed-api": seed }));
    expect(out).toEqual([expect.stringMatching(/^seed-api: .*NODE_ENV/)]);
  });

  it("holds on the real production compose file", () => {
    expect(checkNodeEnvPinned(loadCompose())).toEqual([]);
  });
});
