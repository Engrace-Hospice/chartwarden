import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AUDIT_ARCHIVE_ENV_FILE,
  RESET,
  checkAuditArchiveEnvExample,
  checkAuditArchiveScope,
  checkBackupImageChain,
  checkBackupOverlayImage,
  checkCompose,
  checkReplicationServices,
  checkRustEnvExample,
  checkRustEnvScope,
  checkRustTopology,
  checkValkeyAuth,
  composeOverlayPaths,
  loadCompose,
} from "../check-compose-policy";

const DIGEST = `sha256:${"a".repeat(64)}`;
const bounded = { mem_limit: "1g", cpus: 1 };

describe("arch:compose-policy", () => {
  it("accepts a pinned, bounded service and an interpolated app image", () => {
    const doc = {
      services: {
        postgres: { image: `pgvector/pgvector:pg18@${DIGEST}`, ...bounded, mem_reservation: "1g" },
        api: { image: "${CHARTWARDEN_IMAGE:?set}", ...bounded },
      },
    };
    expect(checkCompose(doc)).toEqual([]);
  });

  it("rejects a tag-only image, a digest without a tag, and :latest", () => {
    const doc = {
      services: {
        a: { image: "valkey/valkey:8-alpine", ...bounded },
        b: { image: `valkey/valkey@${DIGEST}`, ...bounded },
        c: { image: "minio/minio:latest", ...bounded },
      },
    };
    expect(checkCompose(doc)).toHaveLength(3);
  });

  it("rejects a service without mem_limit or cpus", () => {
    const doc = {
      services: {
        a: { image: `x/y:1@${DIGEST}`, mem_limit: "1g" },
        b: { image: `x/y:1@${DIGEST}` },
      },
    };
    expect(checkCompose(doc)).toEqual([
      "a: missing cpus (#856)",
      "b: missing mem_limit (#856)",
      "b: missing cpus (#856)",
    ]);
  });

  it("requires postgres to reserve memory", () => {
    const doc = { services: { postgres: { image: `x/y:1@${DIGEST}`, ...bounded } } };
    expect(checkCompose(doc)[0]).toContain("postgres: missing mem_reservation");
  });

  it("lets an extending service inherit limits from its base", () => {
    const doc = {
      services: { api: { image: "${I}", ...bounded }, seed: { extends: { service: "api" } } },
    };
    expect(checkCompose(doc)).toEqual([]);
  });

  it("passes on the real production compose file", () => {
    expect(checkCompose(loadCompose())).toEqual([]);
  });
});

describe("arch:compose-policy — CW-RUST-M02 Rust topology", () => {
  const rust = {
    image: `\${CHARTWARDEN_RUST_IMAGE:-ghcr.io/engrace-hospice/chartwarden-rust:unset@sha256:${"0".repeat(64)}}`,
    volumes: ["rust-sock:/run/cw-rust"],
    networks: ["rust-db"],
    ...bounded,
  };
  const networks = { "rust-db": { internal: true } };
  const api = {
    image: "${CHARTWARDEN_IMAGE:?set}",
    volumes: ["rust-sock:/run/cw-rust"],
    ...bounded,
  };

  it("accepts one rust service on the socket shared with api", () => {
    expect(checkRustTopology({ services: { api, rust }, networks })).toEqual([]);
  });

  it.each([
    [
      "published ports",
      { rust: { ...rust, ports: ["127.0.0.1:8080:8080"] } },
      "must not publish ports",
    ],
    ["scale 2", { rust: { ...rust, scale: 2 } }, "scale must be absent or 1"],
    ["deploy.replicas 3", { rust: { ...rust, deploy: { replicas: 3 } } }, "deploy.replicas"],
    [
      "CW_RUST_TCP (map)",
      { rust: { ...rust, environment: { CW_RUST_TCP: "127.0.0.1:9" } } },
      "CW_RUST_TCP",
    ],
    [
      "CW_RUST_TCP (list)",
      { rust: { ...rust, environment: ["CW_RUST_TCP=127.0.0.1:9"] } },
      "CW_RUST_TCP",
    ],
    ["a second rust service", { rust, "rust-2": rust }, "more than one service"],
    ["the wrong service name", { "rust-api": rust }, 'must run as the "rust" service'],
    ["no socket volume", { rust: { ...rust, volumes: [] } }, "must mount"],
    ["another service on the socket", { rust, worker: { ...api } }, "worker: only api and rust"],
    [
      "long-form volume on another service",
      {
        rust,
        web: {
          ...bounded,
          image: "${W}",
          volumes: [{ type: "volume", source: "rust-sock", target: "/x" }],
        },
      },
      "web: only api and rust",
    ],
    [
      "a service extending rust",
      { rust, shadow: { extends: { service: "rust" }, ports: ["9:9"] } },
      "more than one service",
    ],
    [
      "a rust-named service with another image",
      { rust: { ...rust, image: "${OTHER}", ports: ["1:1"] } },
      "must not publish ports",
    ],
    ["env_file on rust", { rust: { ...rust, env_file: [".env.production"] } }, "takes no env_file"],
    [
      "volumes_from api",
      { rust, sidecar: { ...bounded, image: "${S}", volumes_from: ["api"] } },
      "volumes_from api",
    ],
    [
      "volumes_from service:rust:ro",
      { rust, sidecar: { ...bounded, image: "${S}", volumes_from: ["service:rust:ro"] } },
      "volumes_from rust",
    ],
    [
      "a service inheriting api's socket mount",
      { rust, "seed-api": { extends: { service: "api" } } },
      "seed-api: only api and rust",
    ],
  ])("rejects %s", (_label, services, message) => {
    const failures = checkRustTopology({ services: { api, ...services } as never, networks });
    expect(failures.join("\n")).toContain(message);
  });

  it.each([
    [
      "rust on the default network",
      { rust: { ...rust, networks: ["default", "rust-db"] } },
      networks,
      'exactly the "rust-db" network',
    ],
    [
      "rust with no networks key",
      { rust: { ...rust, networks: undefined } },
      networks,
      'exactly the "rust-db" network',
    ],
    [
      "a mutable rust image tag",
      { rust: { ...rust, image: "${CHARTWARDEN_RUST_IMAGE:-ghcr.io/x/chartwarden-rust:latest}" } },
      networks,
      "digest-pinned",
    ],
    ["rust-db not internal", { rust }, { "rust-db": {} }, "internal: true"],
    [
      "another service on rust-db",
      { rust, worker: { image: "${W}", ...bounded, networks: ["default", "rust-db"] } },
      networks,
      "worker: only postgres and rust",
    ],
  ])("rejects %s", (_label, services, nets, message) => {
    const failures = checkRustTopology({
      services: { api, ...services } as never,
      networks: nets as never,
    });
    expect(failures.join("\n")).toContain(message);
  });

  it("honours !reset when a service extends api", () => {
    const failures = checkRustTopology({
      services: { api, rust, "seed-api": { extends: { service: "api" }, volumes: RESET } } as never,
      networks,
    });
    expect(failures).toEqual([]);
  });

  it("the real production compose file holds the topology", () => {
    expect(checkRustTopology(loadCompose())).toEqual([]);
  });
});

describe("arch:compose-policy — RUST_* settings reach api only (P2 prerequisite 3)", () => {
  const api = {
    image: "${CHARTWARDEN_IMAGE:?set}",
    ...bounded,
    environment: { RUST_ROUTES: "", RUST_ROUTE_MODE: "shadow", RUST_PARITY_SWEEP: "off" },
  };
  const worker = { image: "${CHARTWARDEN_IMAGE:?set}", ...bounded };

  it("accepts RUST_* literals on api and RUST_LOG on rust", () => {
    const services = { api, worker, rust: { ...worker, environment: { RUST_LOG: "info" } } };
    expect(checkRustEnvScope({ services } as never)).toEqual([]);
  });

  it.each([
    ["map", { environment: { RUST_ROUTES: "/api/v1/me/permissions" } }],
    ["list", { environment: ["RUST_ROUTES=/api/v1/me/permissions"] }],
    ["list, no value", { environment: ["RUST_PARITY_SWEEP"] }],
  ])("rejects RUST_* on worker (%s)", (_label, extra) => {
    const failures = checkRustEnvScope({
      services: { api, worker: { ...worker, ...extra } },
    } as never);
    expect(failures.join("\n")).toContain("worker: RUST_");
  });

  it("rejects RUST_LOG anywhere but rust", () => {
    const failures = checkRustEnvScope({
      services: { api, worker: { ...worker, environment: { RUST_LOG: "debug" } } },
    } as never);
    expect(failures.join("\n")).toContain("worker: RUST_LOG");
  });

  it("rejects a service that inherits api's RUST_* through extends", () => {
    const failures = checkRustEnvScope({
      services: { api, "seed-api": { extends: { service: "api" }, environment: { X: "1" } } },
    } as never);
    expect(failures.join("\n")).toContain("seed-api: RUST_ROUTES");
  });

  it("accepts an extending service that resets the inherited RUST_* keys", () => {
    const reset = { RUST_ROUTES: RESET, RUST_ROUTE_MODE: RESET, RUST_PARITY_SWEEP: RESET };
    const failures = checkRustEnvScope({
      services: { api, "seed-api": { extends: { service: "api" }, environment: reset } },
    } as never);
    expect(failures).toEqual([]);
  });

  it("rejects an interpolated RUST_* value on api (compose would read .env.production)", () => {
    const failures = checkRustEnvScope({
      services: { api: { ...api, environment: { RUST_ROUTES: "${RUST_ROUTES:-}" } } },
    } as never);
    expect(failures.join("\n")).toContain("api: RUST_ROUTES");
    expect(failures.join("\n")).toContain("literal");
  });

  it("the real production compose file keeps RUST_* on api, switched off", () => {
    const doc = loadCompose();
    expect(checkRustEnvScope(doc)).toEqual([]);
    const env = (doc.services?.api?.environment ?? {}) as Record<string, string>;
    expect(env).toMatchObject({
      RUST_ROUTES: "",
      RUST_ROUTE_MODE: "shadow",
      RUST_SOCKET: "/run/cw-rust/cw-rust.sock",
      RUST_TIMEOUT_MS: "300",
      RUST_PARITY_SWEEP: "off",
    });
  });

  it("flags an active RUST_* assignment in the env file example, not a comment", () => {
    expect(checkRustEnvExample("A=1\n# RUST_ROUTES=/x is set in compose.yml\n")).toEqual([]);
    expect(checkRustEnvExample("A=1\nRUST_ROUTES=/x\n").join("\n")).toContain("RUST_ROUTES");
  });
});

describe("arch:compose-policy — the audit-archive password reaches provision and worker only (CW-MON-01 follow-up 2)", () => {
  const optionalFile = { path: AUDIT_ARCHIVE_ENV_FILE, required: false };
  const app = { image: "${CHARTWARDEN_IMAGE:?set}", ...bounded };
  const consumers = {
    provision: { ...app, env_file: [".env.production", optionalFile] },
    worker: { ...app, env_file: [".env.production", optionalFile] },
  };
  const check = (services: Record<string, unknown>, requireConsumers = true) =>
    checkAuditArchiveScope({ services } as never, requireConsumers);

  it("accepts the two consumers loading the optional file and no other service", () => {
    const services = { ...consumers, api: { ...app, env_file: ".env.production" } };
    expect(check(services)).toEqual([]);
  });

  it.each([
    ["an object entry", [".env.production", optionalFile]],
    ["a bare path", [".env.production", AUDIT_ARCHIVE_ENV_FILE]],
    ["a relative path", [`./${AUDIT_ARCHIVE_ENV_FILE}`]],
    ["a single path", AUDIT_ARCHIVE_ENV_FILE],
    ["a single object", optionalFile],
  ])("rejects any other service that loads the file (%s)", (_label, env_file) => {
    const failures = check({ ...consumers, api: { ...app, env_file } });
    expect(failures.join("\n")).toContain(
      "api: loads .audit-archive.env; only provision and worker may",
    );
  });

  it("rejects a service that inherits the file through extends", () => {
    const failures = check({
      ...consumers,
      "seed-runner": { extends: { service: "worker" }, environment: { X: "1" } },
    });
    expect(failures.join("\n")).toContain("seed-runner: loads .audit-archive.env");
  });

  it.each([
    [
      "an interpolation",
      {
        environment: {
          CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD: "${CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD:-}",
        },
      },
    ],
    [
      "a literal in a list",
      { environment: ["CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD=0123456789abcdef"] },
    ],
    [
      "the URL form",
      { environment: { DATABASE_AUDIT_ARCHIVE_URL: "postgresql://x:y@postgres/db" } },
    ],
    [
      "a value that interpolates it",
      { environment: { X: "p=${CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD}" } },
    ],
  ])("rejects naming the credential in a service's own configuration (%s)", (_label, extra) => {
    for (const target of ["api", "worker", "provision"]) {
      const services: Record<string, unknown> = { ...consumers, api: app };
      services[target] = { ...(services[target] as object), ...extra };
      expect(check(services).join("\n"), target).toContain(
        `${target}: names the audit-archive credential`,
      );
    }
  });

  it("rejects a consumer that does not load the file, or loads it as required", () => {
    const missing = check({ ...consumers, worker: { ...app, env_file: ".env.production" } });
    const required = check({
      ...consumers,
      provision: { ...app, env_file: [".env.production", AUDIT_ARCHIVE_ENV_FILE] },
    });

    expect(missing.join("\n")).toContain("worker: must load .audit-archive.env");
    expect(required.join("\n")).toContain(
      "provision: .audit-archive.env must be `required: false`",
    );
  });

  it("holds an overlay to the 'nobody else' half only", () => {
    expect(check({ provision: { environment: { X: "1" } } }, false)).toEqual([]);
    expect(
      check(
        { worker: { env_file: [optionalFile] }, api: { env_file: [optionalFile] } },
        false,
      ).join("\n"),
    ).toContain("api: loads .audit-archive.env");
  });

  it("rejects a derived service that adds a plain-string env_file over a base that lists the file (compose appends both)", () => {
    const failures = check({
      ...consumers,
      child: { extends: { service: "worker" }, env_file: ".env.production" },
    });
    expect(failures.join("\n")).toContain("child: loads .audit-archive.env");
  });

  it("rejects a derived service whose own string env_file is the file, over a base with none", () => {
    const failures = check({
      ...consumers,
      base: { ...app },
      child: { extends: { service: "base" }, env_file: AUDIT_ARCHIVE_ENV_FILE },
    });
    expect(failures.join("\n")).toContain("child: loads .audit-archive.env");
  });

  it.each([
    ["a bind mount", { volumes: [`./${AUDIT_ARCHIVE_ENV_FILE}:/run/archive.env:ro`] }],
    [
      "a long-form bind mount",
      { volumes: [{ type: "bind", source: `./${AUDIT_ARCHIVE_ENV_FILE}`, target: "/x" }] },
    ],
    ["a command that reads it", { command: ["cat", `/deploy/${AUDIT_ARCHIVE_ENV_FILE}`] }],
  ])("rejects another service that reaches the file without env_file (%s)", (_label, extra) => {
    const failures = check({ ...consumers, api: { ...app, ...extra } });
    expect(failures.join("\n")).toContain("api: mentions .audit-archive.env outside env_file");
  });

  it.each(["secrets", "configs"])(
    "rejects a top-level %s entry that points at the file (whoever lists it would receive the password)",
    (key) => {
      const failures = checkAuditArchiveScope(
        {
          services: consumers,
          [key]: { archive: { file: `./${AUDIT_ARCHIVE_ENV_FILE}` } },
        } as never,
        true,
      );
      expect(failures.join("\n")).toContain(`top-level ${key} point at .audit-archive.env`);
    },
  );

  it("the real compose.yml and every compose file next to it or under deploy/production hold", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    expect(checkAuditArchiveScope(loadCompose(), true)).toEqual([]);
    const overlays = composeOverlayPaths(root);
    // found by name, so a new overlay is covered without an edit to the gate; these exist today
    expect(overlays).toEqual(
      expect.arrayContaining([
        "deploy/production/compose.backup.yml",
        "deploy/production/compose.m25-evaluator.yml",
        "deploy/production/compose.object-copy.yml",
        "deploy/production/compose.replication.yml",
        "deploy/production/db-replication/compose.standby.yml",
        "deploy/production/replica/compose.yml",
      ]),
    );
    expect(overlays).not.toContain("deploy/production/compose.yml");
    for (const p of overlays) {
      expect(checkAuditArchiveScope(loadCompose(join(root, p)), false), p).toEqual([]);
    }
  });

  it("in the real compose.yml only provision and worker load the file, and api does not", () => {
    const doc = loadCompose();
    const loaders = Object.entries(doc.services ?? {})
      .filter(([, svc]) =>
        JSON.stringify((svc as { env_file?: unknown }).env_file ?? "").includes(
          AUDIT_ARCHIVE_ENV_FILE,
        ),
      )
      .map(([name]) => name)
      .sort();
    expect(loaders).toEqual(["provision", "worker"]);
  });

  it("flags an active assignment in the .env.production example, not a comment", () => {
    expect(
      checkAuditArchiveEnvExample(
        "A=1\n# CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD=x is in the other file\n",
      ),
    ).toEqual([]);
    expect(
      checkAuditArchiveEnvExample("A=1\nCHARTWARDEN_AUDIT_ARCHIVE_PASSWORD=x\n").join("\n"),
    ).toContain("CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD");
    expect(checkAuditArchiveEnvExample("export DATABASE_AUDIT_ARCHIVE_URL=x\n")).toHaveLength(1);
  });

  it("the real .env.production example does not carry it", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const text = readFileSync(join(root, "deploy/production/.env.production.example"), "utf8");
    expect(checkAuditArchiveEnvExample(text)).toEqual([]);
  });
});

describe("arch:compose-policy — the backup image is built on the Postgres production runs", () => {
  const BASE = `sha256:${"b".repeat(64)}`;
  const image = `ghcr.io/x/chartwarden-postgres:18-sha-1@${DIGEST}`;
  const doc = { services: { postgres: { image, ...bounded } } };
  const backup = (opts: { image?: string; base?: string; pg?: string } = {}) =>
    [
      `ARG POSTGRES_IMAGE=${opts.image ?? image}`,
      `FROM cgr.dev/chainguard/wolfi-base@${opts.base ?? BASE} AS pgbackrest-build`,
      `ARG PG_VERSION=${opts.pg ?? "18.6-r7"}`,
    ].join("\n");
  const postgres = `FROM cgr.dev/chainguard/wolfi-base@${BASE}\nARG PG_VERSION=18.6-r7\n`;

  it("accepts equal pins", () => {
    expect(checkBackupImageChain(doc, backup(), postgres)).toEqual([]);
  });

  it("rejects a Postgres image, base digest or PG_VERSION that drifted, and a missing pin", () => {
    const drifted = checkBackupImageChain(
      doc,
      backup({ image: `${image}x`, base: `sha256:${"c".repeat(64)}`, pg: "18.7-r0" }),
      postgres,
    );
    expect(drifted).toHaveLength(3);
    expect(checkBackupImageChain(doc, "FROM scratch\n", postgres)).toHaveLength(3);
  });

  it("rejects a second build stage whose base digest drifted", () => {
    const twoStages = `${backup()}\nFROM cgr.dev/chainguard/wolfi-base@sha256:${"c".repeat(64)} AS mc-build\n`;
    expect(checkBackupImageChain(doc, twoStages, postgres)).toEqual([
      expect.stringContaining(`wolfi-base digest "sha256:${"c".repeat(64)}"`),
    ]);
  });

  it("holds on the real Dockerfiles and compose file", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const read = (p: string) => readFileSync(join(root, p), "utf8");
    expect(
      checkBackupImageChain(
        loadCompose(),
        read("deploy/production/backup/Dockerfile"),
        read("deploy/production/postgres/Dockerfile"),
      ),
    ).toEqual([]);
  });

  it("deploy.yml ships every file the backup Dockerfile COPYs (the host builds ./backup)", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const dockerfile = readFileSync(join(root, "deploy/production/backup/Dockerfile"), "utf8");
    const deployYml = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8");
    const sources = [...dockerfile.matchAll(/^COPY\s+(?!--from)(.+)$/gm)].flatMap((m) =>
      (m[1] ?? "")
        .split(/\s+/)
        .filter((t) => !t.startsWith("--"))
        .slice(0, -1),
    );
    expect(sources.length).toBeGreaterThan(0);
    const missing = sources.filter((s) => !deployYml.includes(`deploy/production/backup/${s}`));
    expect(missing).toEqual([]);
  });

  it("requires both backup-overlay services to pull one digest-pinned GHCR variable", () => {
    const image = "${CHARTWARDEN_BACKUP_IMAGE:?set-digest-pinned-GHCR-reference}";
    expect(
      checkBackupOverlayImage({ services: { postgres: { image }, backup: { image } } }),
    ).toEqual([]);
    expect(
      checkBackupOverlayImage({
        services: {
          postgres: { image: "chartwarden-backup:local", build: "./backup" },
          backup: { image },
        },
      }).join("\n"),
    ).toMatch(/postgres\.image.*CHARTWARDEN_BACKUP_IMAGE.*not build on the host/s);
  });

  it("holds on the real production backup overlay", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    expect(
      checkBackupOverlayImage(loadCompose(join(root, "deploy/production/compose.backup.yml"))),
    ).toEqual([]);
  });
});

describe("arch:compose-policy — the streaming-replication services (CW-CP-01)", () => {
  const image = "${CHARTWARDEN_BACKUP_IMAGE:?set-digest-pinned-GHCR-reference}";

  it("accepts bounded services on the required backup image and an image-less override", () => {
    const doc = {
      services: {
        postgres: { ports: ["x"] },
        monitor: { image, ...bounded },
        other: { image: `x/y:1@${DIGEST}`, ...bounded },
      },
    };
    expect(checkReplicationServices(doc, "o.yml")).toEqual([]);
  });

  it("rejects an unpinned literal, another interpolation and a missing limit", () => {
    const doc = {
      services: {
        a: { image: "x/y:latest", ...bounded },
        b: { image: "${SOME_OTHER_IMAGE}", ...bounded },
        c: { image, mem_limit: "1g" },
        d: { image, cpus: 1 },
      },
    };
    const out = checkReplicationServices(doc, "o.yml");
    expect(out).toHaveLength(4);
    expect(out.join("\n")).toMatch(
      /a\.image[\s\S]*b\.image[\s\S]*c: missing cpus[\s\S]*d: missing mem_limit/,
    );
  });

  it("refuses a file that declares no services", () => {
    expect(checkReplicationServices({ services: {} }, "o.yml")[0]).toMatch(/declares no services/);
  });

  it("holds on the real overlay and standby project", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    for (const p of [
      "deploy/production/compose.replication.yml",
      "deploy/production/db-replication/compose.standby.yml",
    ]) {
      expect(checkReplicationServices(loadCompose(join(root, p)), p)).toEqual([]);
    }
  });
});

describe("arch:compose-policy — Valkey requires its password and only its clients reach it", () => {
  const URL_WITH_PASSWORD = "redis://:${VALKEY_PASSWORD:?set in .env.production}@valkey:6379";
  const valkey = {
    image: `valkey/valkey:8-alpine@${DIGEST}`,
    ...bounded,
    command: ["valkey-server", "--appendonly", "yes", "--requirepass", "${VALKEY_PASSWORD:?x}"],
    healthcheck: { test: ["CMD-SHELL", 'REDISCLI_AUTH="$$VALKEY_PASSWORD" valkey-cli ping'] },
    networks: ["queue"],
  };
  const app = (extra: object = {}) => ({
    image: "${CHARTWARDEN_IMAGE:?set}",
    ...bounded,
    environment: { REDIS_URL: URL_WITH_PASSWORD },
    networks: ["default", "queue"],
    ...extra,
  });
  const doc = (services: Record<string, object>) => ({ services });

  it("accepts a password-protected valkey, authenticated clients and a client-only network", () => {
    const d = doc({
      valkey,
      api: app(),
      "docling-worker": { image: `x/y:1@${DIGEST}`, ...bounded },
    });
    expect(checkValkeyAuth(d as never)).toEqual([]);
  });

  it("rejects a valkey that sets no password", () => {
    const d = doc({ valkey: { ...valkey, command: ["valkey-server", "--appendonly", "yes"] } });
    expect(checkValkeyAuth(d as never)[0]).toMatch(/valkey: .*--requirepass/);
  });

  it.each([
    ["an empty default", ["--requirepass", "${VALKEY_PASSWORD:-}"]],
    ["a literal", ["--requirepass", "hunter2"]],
    ["no value", ["--requirepass"]],
  ])("rejects --requirepass with %s instead of the required variable", (_label, tail) => {
    const d = doc({ valkey: { ...valkey, command: ["valkey-server", ...tail] } });
    expect(checkValkeyAuth(d as never).join("\n")).toMatch(/--requirepass to \$\{VALKEY_PASSWORD/);
  });

  it.each([
    ["an empty default", "redis://:${VALKEY_PASSWORD:-}@valkey:6379"],
    ["a TLS URL with no password", "rediss://valkey:6379"],
    ["a literal password", "redis://:hunter2@valkey:6379"],
  ])("rejects a REDIS_URL with %s", (_label, url) => {
    const d = doc({ valkey, api: app({ environment: { REDIS_URL: url } }) });
    expect(checkValkeyAuth(d as never).join("\n")).toMatch(/api: REDIS_URL must carry/);
  });

  it("rejects a service that joins valkey's network namespace", () => {
    const d = doc({
      valkey,
      sidecar: { image: `x/y:1@${DIGEST}`, ...bounded, network_mode: "service:valkey" },
    });
    expect(checkValkeyAuth(d as never).join("\n")).toMatch(
      /sidecar: network_mode joins the valkey/,
    );
  });

  it("rejects a healthcheck that does not authenticate", () => {
    const d = doc({ valkey: { ...valkey, healthcheck: { test: ["CMD", "valkey-cli", "ping"] } } });
    expect(checkValkeyAuth(d as never).join("\n")).toMatch(/healthcheck must authenticate/);
  });

  it("rejects a redis:// URL without the password, in any service", () => {
    const d = doc({
      valkey,
      worker: app({ environment: { REDIS_URL: "redis://valkey:6379" } }),
      "seed-api": app({ environment: ["REDIS_URL=redis://valkey:6379"] }),
    });
    const out = checkValkeyAuth(d as never);
    expect(out).toHaveLength(2);
    expect(out.join("\n")).toMatch(/worker: .*password[\s\S]*seed-api: .*password/);
  });

  it("rejects a service that shares a network with valkey without being one of its clients", () => {
    const d = doc({
      valkey: { ...valkey, networks: ["default"] },
      "docling-worker": { image: `x/y:1@${DIGEST}`, ...bounded },
    });
    expect(checkValkeyAuth(d as never).join("\n")).toMatch(
      /docling-worker: shares a network with valkey/,
    );
  });

  it("counts a service with no networks key as being on default", () => {
    const d = doc({
      valkey: { ...valkey, networks: ["default"] },
      other: { image: `x/y:1@${DIGEST}`, ...bounded },
    });
    expect(checkValkeyAuth(d as never).join("\n")).toMatch(/other: shares a network with valkey/);
  });

  it("holds on the real production compose file", () => {
    expect(checkValkeyAuth(loadCompose())).toEqual([]);
  });
});
