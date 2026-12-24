#!/usr/bin/env bun
/**
 * ChartWarden - production compose policy gate (#855, #856), `bun run arch:compose-policy`.
 * ---------------------------------------------------------------------------
 * deploy/production/compose.yml runs patient data stores on one VPS. Two things drifted before this gate:
 *  1. Third-party images were pulled by mutable tag (`minio/minio:latest` later became unpullable): a pull could
 *     return different bytes with no source change. Every LITERAL image must be `repo:tag@sha256:<64 hex>` (the tag
 *     stays as the human-readable label). An image that is a `${VAR}` interpolation is the GHCR application image,
 *     whose immutable digest deploy.sh verifies (cosign) before it reaches compose, so it is exempt here.
 *  2. Nothing bounded memory/CPU, so one runaway service could starve Postgres. Every service must set `mem_limit`
 *     and `cpus` (the keys plain `docker compose up` honours, consistent with the clamav entry) or inherit them
 *     through `extends`; postgres must also set `mem_reservation` so its capacity is reserved.
 *  3. CW-RUST-M02 P1 topology (`checkRustTopology`): the Rust API's replay protection is per process and its only
 *     door is a Unix socket shared with `api`. So: at most one service runs the Rust image, it has no `ports`, no
 *     `scale`/`deploy.replicas` above 1, no `CW_RUST_TCP` (the loopback-TCP development listener), and the socket
 *     volume is mounted by `api` and `rust` only.
 *  4. CW-RUST-M02 P2 prerequisite 3 (`checkRustEnvScope`, `checkRustEnvExample`): the bridge settings (`RUST_ROUTES`,
 *     `RUST_ROUTE_MODE`, ...) are set as literals in `api`'s `environment:` and nowhere else. `.env.production` is
 *     read by the one-shot containers, so none of them may find a RUST_* there, and a service that `extends` api must
 *     `!reset` what it inherits.
 *  5. The backup image chain (`checkBackupImageChain`, `checkBackupOverlayImage`): backup-image.yml publishes
 *     deploy/production/backup/Dockerfile and the production overlay requires that digest-pinned GHCR image for both
 *     postgres and the sidecar (no host build). The Dockerfile's `POSTGRES_IMAGE` default must equal compose.yml's
 *     postgres image, and its pgBackRest build stage must use the postgres Dockerfile's wolfi-base digest and
 *     PG_VERSION (libpq and glibc must be the ones the cluster runs). Each is a hand-copied pin, so a bump of one that
 *     forgets the other would ship a backup toolchain on a different base.
 *  6. CW-MON-01 follow-up 2 (`checkAuditArchiveScope`, `checkAuditArchiveEnvExample`): the audit.archive login's password
 *     (CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD) is read by `provision` and `worker` only. It lives in the optional
 *     `.audit-archive.env`, which only those two list in `env_file` (`required: false`); no service, in compose.yml or any
 *     overlay, names it in its own configuration, and `.env.production`'s example does not carry it: the worker does
 *     not load that file (item 7), so a password left there would never reach the job.
 *  7. Application services take an allow-list, never the whole env file (`checkAppEnvIsolation`, `checkAppEnvCoverage`,
 *     `checkEnvTemplateDelivery`): api, worker, hl7-listener and the seed clone of api receive the names in the top-level
 *     `x-app-env` map and nothing else, so the credentials of the one-shot and overlay services (the Postgres superuser
 *     password, the object store's admin account and key-encryption key, the backup and object-copy keys) never reach a
 *     long-running process. Every variable the backend source reads must be on that list or excluded with a reason, and
 *     every key the production env template documents must reach a service or be consumed by compose or a deploy script.
 *  8. Every service on the application image pins the literal `NODE_ENV: production` (`checkNodeEnvPinned`): the code reads
 *     production as that exact string, and any other value skips every production requirement.
 *  9. Valkey authentication (`checkValkeyAuth`): the queue store starts with `--requirepass`, its healthcheck
 *     authenticates, every `redis://` URL any service is given carries `${VALKEY_PASSWORD}`, and only its clients
 *     (api, worker, hl7-listener, seed-api) share a network with it, so a service that handles untrusted input (the
 *     document converter) cannot reach it.
 *
 * 10. Every service that boots the backend meets the production env contract (`checkBackendEnvContract`): api, worker, hl7-listener
 *     and seed-api all boot the backend (apps/backend/src/index.ts, or worker.ts, which calls the same `bootChartWarden`), which calls
 *     `assertProductionEnv` before anything else, but deploy.sh evaluates
 *     only api's environment. The real `collectEnvProblems` is run against each such service's effective environment (literals plus
 *     `x-app-env` pass-throughs, resolved against the rendered env template), so an optional service nobody starts (the hl7-listener
 *     profile once lacked CLAMD_HOST) fails here, naming the service and the variable, and not on a host.
 *
 * Run:  bun run arch:compose-policy   (in `arch:fitness`)
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { collectEnvProblems } from "../apps/backend/src/bootstrap/env";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const COMPOSE_PATH = "deploy/production/compose.yml";
const BACKUP_COMPOSE_PATH = "deploy/production/compose.backup.yml";
const REPLICATION_COMPOSE_PATHS = [
  "deploy/production/compose.replication.yml",
  "deploy/production/db-replication/compose.standby.yml",
] as const;
/**
 * Every other compose file under deploy/production (an overlay such as compose.backup.yml, the standby project, the replica stack),
 * found by name, so a new one is covered without an edit here: none may hand a service the audit-archive password
 * (checkAuditArchiveScope). Repo-relative paths, sorted.
 */
export function composeOverlayPaths(root = REPO_ROOT): string[] {
  const dir = "deploy/production";
  return readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
    .filter(
      (rel) => /^compose[^/]*\.ya?ml$/.test(rel.split("/").pop() ?? "") && rel !== "compose.yml",
    )
    .map((rel) => `${dir}/${rel}`)
    .sort();
}
const ENV_EXAMPLE_PATH = "deploy/production/.env.production.example";
const BACKUP_DOCKERFILE_PATH = "deploy/production/backup/Dockerfile";
const POSTGRES_DOCKERFILE_PATH = "deploy/production/postgres/Dockerfile";
/** `repo[:port]/name:tag@sha256:<digest>` - a tag is required beside the digest so a human can read the version. */
const PINNED_IMAGE = /^[^\s@]+:[^\s@/]+@sha256:[0-9a-f]{64}$/;
/** Services that must reserve memory (capacity guaranteed against the other services on the host). */
const MUST_RESERVE = ["postgres"] as const;

interface ComposeService {
  readonly image?: unknown;
  readonly build?: unknown;
  readonly ports?: unknown;
  readonly scale?: unknown;
  readonly deploy?: { readonly replicas?: unknown };
  readonly environment?: unknown;
  readonly volumes?: unknown;
  readonly extends?: { readonly service?: string } | string;
  readonly mem_limit?: unknown;
  readonly cpus?: unknown;
  readonly mem_reservation?: unknown;
}
interface ComposeDoc {
  /** The application services' env allow-list: variable names mapped to null (compose passes each through from the env file). */
  readonly "x-app-env"?: unknown;
  readonly services?: Readonly<Record<string, ComposeService>>;
  readonly secrets?: unknown;
  readonly configs?: unknown;
  readonly networks?: Readonly<Record<string, { readonly internal?: unknown } | null>>;
}

export function checkCompose(doc: ComposeDoc): string[] {
  const failures: string[] = [];
  const services = doc.services ?? {};
  if (Object.keys(services).length === 0) return ["compose file declares no services"];

  const extendsBase = (svc: ComposeService): string | undefined =>
    typeof svc.extends === "string" ? svc.extends : svc.extends?.service;

  for (const [name, svc] of Object.entries(services)) {
    const base = extendsBase(svc);
    if (
      typeof svc.image === "string" &&
      !svc.image.includes("${") &&
      !PINNED_IMAGE.test(svc.image)
    ) {
      failures.push(
        `${name}: image "${svc.image}" must be pinned as repo:tag@sha256:<64 hex> (#855)`,
      );
    }
    if (svc.image !== undefined && typeof svc.image !== "string")
      failures.push(`${name}: image must be a string`);
    if (svc.image === undefined && base === undefined)
      failures.push(`${name}: no image and no extends`);

    // An extending service inherits limits from its base, which is checked on its own.
    if (base === undefined || svc.mem_limit !== undefined || svc.cpus !== undefined) {
      if (svc.mem_limit === undefined) failures.push(`${name}: missing mem_limit (#856)`);
      if (svc.cpus === undefined) failures.push(`${name}: missing cpus (#856)`);
    }
    if ((MUST_RESERVE as readonly string[]).includes(name) && svc.mem_reservation === undefined) {
      failures.push(`${name}: missing mem_reservation (capacity must be reserved for it) (#856)`);
    }
  }
  return [
    ...failures,
    ...checkRustTopology(doc),
    ...checkRustEnvScope(doc),
    ...checkValkeyAuth(doc),
  ];
}

/** The queue / cache store. Its data (BullMQ jobs, rate-limit counters, the FHIR replay guard) is reachable by whoever reaches the port. */
export const VALKEY_SERVICE = "valkey";
/** The services that use Valkey; no other service may share a network with it (a compromised sidecar must not reach the port). */
const VALKEY_CLIENTS = new Set(["api", "worker", "hl7-listener", "seed-api"]);
/** Any redis URL in compose must carry the password, taken (required, `:?`, never defaulted) from the one variable Valkey reads. */
const REDIS_URL = /rediss?:\/\//;
const REDIS_URL_WITH_PASSWORD = /^rediss?:\/\/:\$\{VALKEY_PASSWORD:\?[^}]*\}@/;
/** What follows `--requirepass`: the same required variable, so an empty default cannot switch the password off. */
const REQUIREPASS_VALUE = /^\$\{VALKEY_PASSWORD:\?[^}]*\}$/;
/** A healthcheck that authenticates names the password in the environment or on the command line. */
const AUTHENTICATED_HEALTHCHECK = /REDISCLI_AUTH|\s-a\s/;

/** `environment` as `[name, value]` pairs, whether written as a map or as a `K=V` list. */
function environmentEntries(svc: Svc): Array<[string, string]> {
  const env = svc.environment;
  if (Array.isArray(env)) {
    return env
      .filter((e): e is string => typeof e === "string")
      .map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]);
  }
  if (env !== null && typeof env === "object") {
    return Object.entries(env).map(([k, v]) => [k, String(v)]);
  }
  return [];
}

/**
 * Valkey runs with `--requirepass`, its healthcheck authenticates, every `redis://` URL in compose carries the password, and
 * only Valkey's own clients share a network with it (the docling worker, SeaweedFS and the rest sit on `default`; Valkey does not).
 */
export function checkValkeyAuth(doc: ComposeDoc): string[] {
  const raw = (doc.services ?? {}) as Readonly<Record<string, Svc>>;
  const valkey = raw[VALKEY_SERVICE];
  if (valkey === undefined) return [];
  const failures: string[] = [];
  const command = Array.isArray(valkey.command) ? valkey.command.map(String) : [];
  const requirepassAt = command.indexOf("--requirepass");
  if (requirepassAt < 0 || !REQUIREPASS_VALUE.test(command[requirepassAt + 1] ?? "")) {
    failures.push(
      `${VALKEY_SERVICE}: the command must set --requirepass to \${VALKEY_PASSWORD:?...} (queues, rate-limit counters and the replay guard live there)`,
    );
  }
  const healthcheck = JSON.stringify((valkey.healthcheck as { test?: unknown } | undefined)?.test);
  if (!AUTHENTICATED_HEALTHCHECK.test(healthcheck ?? "")) {
    failures.push(`${VALKEY_SERVICE}: the healthcheck must authenticate (REDISCLI_AUTH)`);
  }
  // A service that names no network is on `default`.
  const networksOrDefault = (svc: Svc): string[] => {
    const nets = networksOf(svc);
    return nets.length > 0 ? nets : ["default"];
  };
  const valkeyNetworks = new Set(networksOrDefault(valkey));
  for (const name of Object.keys(raw)) {
    if (name === VALKEY_SERVICE) continue;
    const svc = resolveService(raw, name);
    for (const [key, value] of environmentEntries(svc)) {
      if (REDIS_URL.test(value) && !REDIS_URL_WITH_PASSWORD.test(value)) {
        failures.push(
          `${name}: ${key} must carry the Valkey password (redis://:\${VALKEY_PASSWORD:?...}@valkey:6379)`,
        );
      }
    }
    // network_mode joins another service's network namespace. Joining Valkey's own is a way in; any other target is that
    // service's own business and is checked as that service.
    if (svc.network_mode !== undefined) {
      if (String(svc.network_mode).endsWith(`:${VALKEY_SERVICE}`)) {
        failures.push(`${name}: network_mode joins the ${VALKEY_SERVICE} network namespace`);
      }
      continue;
    }
    const shares = networksOrDefault(svc).some((n) => valkeyNetworks.has(n));
    if (shares && !VALKEY_CLIENTS.has(name)) {
      failures.push(
        `${name}: shares a network with ${VALKEY_SERVICE} but is not one of its clients (${[...VALKEY_CLIENTS].join(", ")})`,
      );
    }
  }
  return failures;
}

/** The service name and socket volume the Rust topology rules are written against. */
export const RUST_SERVICE = "rust";
export const RUST_SOCKET_VOLUME = "rust-sock";
const RUST_IMAGE_RE = /chartwarden-rust|CHARTWARDEN_RUST_IMAGE/;
const RUST_SOCKET_CONSUMERS = new Set(["api", RUST_SERVICE]);
export const RUST_NETWORK = "rust-db";
/** The only services allowed on the Rust network. */
const RUST_NETWORK_MEMBERS = new Set(["postgres", RUST_SERVICE]);
/** The Rust image (literal or the `${VAR:-default}` default) must carry a digest: no mutable tag can be started. */
const DIGEST_IN_IMAGE = /@sha256:[0-9a-f]{64}(\}|$)/;

function networksOf(svc: Svc): string[] {
  const n = (svc as { networks?: unknown }).networks;
  if (Array.isArray(n)) return n.map(String);
  if (n && typeof n === "object") return Object.keys(n);
  return [];
}
/** What `!reset` loads as, so `extends` resolution can tell "cleared" from "absent". */
export const RESET = Object.freeze({ __composeReset: true });
const isReset = (v: unknown): boolean => v === RESET;
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

type Svc = ComposeService & {
  readonly env_file?: unknown;
  readonly volumes_from?: unknown;
  readonly [k: string]: unknown;
};

/**
 * The service as compose runs it: `extends` applied (recursively), sequences from the base appended to the
 * service's own unless the service `!reset` them, scalars overridden. Enough fidelity for the topology rules.
 */
export function resolveService(
  services: Readonly<Record<string, Svc>>,
  name: string,
  seen = new Set<string>(),
): Svc {
  const svc = services[name] ?? {};
  const baseName = typeof svc.extends === "string" ? svc.extends : svc.extends?.service;
  if (!baseName || seen.has(name)) return svc;
  seen.add(name);
  const base = resolveService(services, baseName, seen);
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(svc)) {
    if (k === "extends") continue;
    if (isReset(v)) out[k] = undefined;
    // `env_file` takes a path or a list, and compose appends the derived service's files to the base's whichever form each uses.
    else if (k === "env_file" && base[k] !== undefined) out[k] = [...asList(base[k]), ...asList(v)];
    else if (Array.isArray(v) && Array.isArray(base[k])) out[k] = [...(base[k] as unknown[]), ...v];
    else out[k] = v;
  }
  return out as Svc;
}

function mentionsVolume(svc: Svc, volume: string): boolean {
  if (!Array.isArray(svc.volumes)) return false;
  return svc.volumes.some((v) =>
    typeof v === "string"
      ? v.split(":")[0] === volume
      : (v as { source?: unknown })?.source === volume,
  );
}

function envHas(svc: Svc, key: string): boolean {
  const env = svc.environment;
  if (Array.isArray(env)) return env.some((e) => typeof e === "string" && e.split("=")[0] === key);
  return env !== null && typeof env === "object" && key in env;
}

/** CW-RUST-M02 P1: exactly one Rust instance, reachable only through the socket shared with `api`. */
export function checkRustTopology(doc: ComposeDoc): string[] {
  const failures: string[] = [];
  const raw = (doc.services ?? {}) as Readonly<Record<string, Svc>>;
  const resolved = Object.fromEntries(Object.keys(raw).map((n) => [n, resolveService(raw, n)]));
  const isRust = (name: string, svc: Svc) =>
    name === RUST_SERVICE || (typeof svc.image === "string" && RUST_IMAGE_RE.test(svc.image));
  const rustServices = Object.entries(resolved).filter(([n, svc]) => isRust(n, svc));
  if (rustServices.length > 1) {
    failures.push(
      `more than one service runs the Rust image (${rustServices.map(([n]) => n).join(", ")}): its replay cache is per process`,
    );
  }
  for (const [name, svc] of rustServices) {
    if (name !== RUST_SERVICE)
      failures.push(`${name}: the Rust image must run as the "${RUST_SERVICE}" service`);
    if (svc.ports !== undefined && !(Array.isArray(svc.ports) && svc.ports.length === 0)) {
      failures.push(`${name}: the Rust service must not publish ports (Unix socket only)`);
    }
    if (svc.scale !== undefined && svc.scale !== 1)
      failures.push(`${name}: scale must be absent or 1`);
    if (svc.deploy?.replicas !== undefined && svc.deploy.replicas !== 1) {
      failures.push(`${name}: deploy.replicas must be absent or 1`);
    }
    if (envHas(svc, "CW_RUST_TCP")) {
      failures.push(`${name}: CW_RUST_TCP (development TCP listener) is not allowed in production`);
    }
    if (svc.env_file !== undefined) {
      failures.push(
        `${name}: the Rust service takes no env_file (it could carry CW_RUST_TCP or another service's secrets)`,
      );
    }
    if (!mentionsVolume(svc, RUST_SOCKET_VOLUME)) {
      failures.push(`${name}: must mount the "${RUST_SOCKET_VOLUME}" socket volume`);
    }
    const nets = networksOf(svc);
    if (nets.length !== 1 || nets[0] !== RUST_NETWORK) {
      failures.push(
        `${name}: must be on exactly the "${RUST_NETWORK}" network (not default: no peers, no egress)`,
      );
    }
    if (typeof svc.image !== "string" || !DIGEST_IN_IMAGE.test(svc.image)) {
      failures.push(
        `${name}: image (or its \${VAR:-default}) must be digest-pinned @sha256:<64 hex>`,
      );
    }
  }
  if (rustServices.length > 0) {
    const net = doc.networks?.[RUST_NETWORK];
    if (!net || net.internal !== true)
      failures.push(`network "${RUST_NETWORK}" must be declared internal: true`);
  }
  for (const [name, svc] of Object.entries(resolved)) {
    if (mentionsVolume(svc, RUST_SOCKET_VOLUME) && !RUST_SOCKET_CONSUMERS.has(name)) {
      failures.push(
        `${name}: only api and ${RUST_SERVICE} may mount the "${RUST_SOCKET_VOLUME}" socket volume`,
      );
    }
    if (networksOf(svc).includes(RUST_NETWORK) && !RUST_NETWORK_MEMBERS.has(name)) {
      failures.push(
        `${name}: only postgres and ${RUST_SERVICE} may join the "${RUST_NETWORK}" network`,
      );
    }
    const from = Array.isArray(svc.volumes_from) ? (svc.volumes_from as unknown[]).map(String) : [];
    for (const f of from) {
      const target = f.replace(/^(service|container):/, "").split(":")[0] ?? "";
      if (RUST_SOCKET_CONSUMERS.has(target) || rustServices.some(([n]) => n === target)) {
        failures.push(`${name}: volumes_from ${target} would share the Rust socket`);
      }
    }
  }
  return failures;
}

const RUST_ENV_KEY = /^RUST_/;
/** The one RUST_* that is not bridge config: the Rust service's own tracing filter. */
const RUST_LOG_OWNER = "rust";

/** `environment` as compose merges it through `extends`: maps and `K=V` lists, a `!reset` value drops the key. */
export function effectiveEnvKeys(
  services: Readonly<Record<string, Svc>>,
  name: string,
  seen = new Set<string>(),
): Map<string, string> {
  const svc = services[name] ?? {};
  const baseName = typeof svc.extends === "string" ? svc.extends : svc.extends?.service;
  const out =
    baseName && !seen.has(name) ? effectiveEnvKeys(services, baseName, seen.add(name)) : new Map();
  const env = svc.environment;
  if (isReset(env)) return new Map();
  const entries: [string, unknown][] = Array.isArray(env)
    ? env.map((e) => {
        const [k = "", ...v] = String(e).split("=");
        return [k, v.join("=")];
      })
    : env && typeof env === "object"
      ? Object.entries(env)
      : [];
  for (const [k, v] of entries) {
    if (isReset(v)) out.delete(k);
    else out.set(k, v === null || v === undefined ? "" : String(v));
  }
  return out;
}

/**
 * CW-RUST-M02 P2 prerequisite 3: RUST_* reaches `api` and nothing else, and as literals. A `${VAR}` there would be
 * resolved by `docker compose --env-file .env.production`, which puts the setting back in the file the one-shot containers read.
 */
export function checkRustEnvScope(doc: ComposeDoc): string[] {
  const failures: string[] = [];
  const raw = (doc.services ?? {}) as Readonly<Record<string, Svc>>;
  for (const name of Object.keys(raw)) {
    for (const [key, value] of effectiveEnvKeys(raw, name)) {
      if (!RUST_ENV_KEY.test(key)) continue;
      if (name === "api") {
        if (value.includes("${"))
          failures.push(
            `api: ${key} must be a literal, not a \${...} interpolation (it would be read from .env.production)`,
          );
      } else if (!(name === RUST_LOG_OWNER && key === "RUST_LOG")) {
        failures.push(
          `${name}: ${key} - RUST_* settings belong on api's environment only (a service that extends api must !reset them)`,
        );
      }
    }
  }
  return failures;
}

/** `.env.production` must not carry RUST_* (commented documentation is fine): it reaches every `env_file` service. */
export function checkRustEnvExample(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.match(/^\s*(?:export\s+)?(RUST_[A-Z0-9_]*)\s*=/)?.[1])
    .filter((k): k is string => k !== undefined)
    .map(
      (k) =>
        `.env.production example: ${k} is set; RUST_* belongs in api's environment in compose.yml`,
    );
}

/** The optional env file that carries the audit.archive login's password; the live file is never committed. */
export const AUDIT_ARCHIVE_ENV_FILE = ".audit-archive.env";
/** The only services that may read the archive login's password: the one that creates the login and the one that runs the job. */
export const AUDIT_ARCHIVE_CONSUMERS: ReadonlySet<string> = new Set(["provision", "worker"]);
const AUDIT_ARCHIVE_CREDENTIAL = /CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD|DATABASE_AUDIT_ARCHIVE_URL/;

/** `env_file` as compose accepts it: a path, `{ path, required }`, or a list of either. */
function envFileEntries(svc: Svc): { path: string; required: unknown }[] {
  return asList(svc.env_file).map((entry) =>
    typeof entry === "string"
      ? { path: entry, required: true }
      : {
          path: String((entry as { path?: unknown } | null)?.path ?? ""),
          required: (entry as { required?: unknown } | null)?.required ?? true,
        },
  );
}

/**
 * CW-MON-01 follow-up 2: the audit.archive login's password reaches `provision` and `worker` and nothing else. `.env.production` is
 * read whole by the one-shot containers, so the password lives in the optional `.audit-archive.env`, which only those two list in
 * `env_file`. No service may name the variable (or DATABASE_AUDIT_ARCHIVE_URL, the same credential spelled as a URL) in its own
 * configuration either: an `environment:` interpolation would be read from `.env.production` and put the password back there, and a
 * literal would put it in this file. The file must be `required: false`, or a host with the archive off (no file) fails every deploy.
 * Another way to the file counts too: a service other than the two that mentions it anywhere in its resolved configuration (a bind
 * mount, a `command`), or a top-level `secrets:` or `configs:` entry that points at it, which would hand it to whichever service lists
 * that secret. `requireConsumers` is for compose.yml itself; an overlay is only held to the "nobody else" half.
 */
export function checkAuditArchiveScope(doc: ComposeDoc, requireConsumers: boolean): string[] {
  const failures: string[] = [];
  const raw = (doc.services ?? {}) as Readonly<Record<string, Svc>>;
  for (const key of ["secrets", "configs"] as const) {
    if (JSON.stringify(doc[key] ?? {}).includes(AUDIT_ARCHIVE_ENV_FILE)) {
      failures.push(
        `top-level ${key} point at ${AUDIT_ARCHIVE_ENV_FILE}: any service listing that entry would receive the audit-archive password`,
      );
    }
  }
  for (const name of Object.keys(raw)) {
    const svc = resolveService(raw, name);
    const files = envFileEntries(svc).filter(
      (entry) => entry.path.split("/").pop() === AUDIT_ARCHIVE_ENV_FILE,
    );
    if (AUDIT_ARCHIVE_CREDENTIAL.test(JSON.stringify(svc))) {
      failures.push(
        `${name}: names the audit-archive credential in its configuration; it is delivered only through the ${AUDIT_ARCHIVE_ENV_FILE} env_file entry (an interpolation reads .env.production, a literal lands in compose.yml)`,
      );
    }
    if (files.length > 0 && !AUDIT_ARCHIVE_CONSUMERS.has(name)) {
      failures.push(
        `${name}: loads ${AUDIT_ARCHIVE_ENV_FILE}; only ${[...AUDIT_ARCHIVE_CONSUMERS].join(" and ")} may read the audit-archive password`,
      );
    } else if (
      files.length === 0 &&
      !AUDIT_ARCHIVE_CONSUMERS.has(name) &&
      JSON.stringify(svc).includes(AUDIT_ARCHIVE_ENV_FILE)
    ) {
      failures.push(
        `${name}: mentions ${AUDIT_ARCHIVE_ENV_FILE} outside env_file (a volume or command?); only ${[...AUDIT_ARCHIVE_CONSUMERS].join(" and ")} may read the audit-archive password`,
      );
    }
    if (!requireConsumers || !AUDIT_ARCHIVE_CONSUMERS.has(name)) continue;
    if (files.length === 0) {
      failures.push(`${name}: must load ${AUDIT_ARCHIVE_ENV_FILE} (the audit-archive password)`);
    } else if (files.some((entry) => entry.required !== false)) {
      failures.push(
        `${name}: ${AUDIT_ARCHIVE_ENV_FILE} must be \`required: false\` (a host with the archive off has no such file)`,
      );
    }
  }
  return failures;
}

/** `.env.production` must not carry the archive credential (commented documentation is fine): it reaches every `env_file` service. */
export function checkAuditArchiveEnvExample(text: string): string[] {
  return text
    .split("\n")
    .map(
      (l) =>
        l.match(
          /^\s*(?:export\s+)?(CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD|DATABASE_AUDIT_ARCHIVE_URL)\s*=/,
        )?.[1],
    )
    .filter((k): k is string => k !== undefined)
    .map(
      (k) =>
        `.env.production example: ${k} is set; the audit-archive password belongs in ${AUDIT_ARCHIVE_ENV_FILE} (provision and worker only)`,
    );
}

/** The long-running services that run the application image. They receive `x-app-env` and never the whole env file. */
export const APPLICATION_SERVICES: readonly string[] = [
  "api",
  "worker",
  "hl7-listener",
  "seed-api",
];
/** One-shot services that run the application image for one privileged job and exit: they read the whole env file on purpose. */
const PRIVILEGED_ONE_SHOTS: ReadonlySet<string> = new Set([
  "migrate",
  "provision",
  "tenant-buckets",
  "object-store-provision",
  "seed-runner",
]);
const APP_ENV_ANCHOR = "x-app-env";
const PRODUCTION_ENV_FILE = ".env.production";
/** Names that belong to one-shot or overlay services: no application service may receive one, even by name. */
const NOT_FOR_APPLICATION =
  /^(?:POSTGRES_PASSWORD|DATABASE_ADMIN_URL|PROVISION_DATABASE_URL|SEAWEEDFS_ADMIN_[A-Z0-9_]+|SEAWEEDFS_SSE_KEK|OBJECT_COPY_[A-Z0-9_]+|BACKUP_[A-Z0-9_]+|REPLICATION_[A-Z0-9_]+|STANDBY_[A-Z0-9_]+)$/;
/** The same credentials spelled as an interpolation inside a value, braced or bare (a connection string built from the superuser password). */
const PRIVILEGED_INTERPOLATION =
  /\$\{?(?:POSTGRES_PASSWORD|SEAWEEDFS_ADMIN_[A-Z0-9_]+|SEAWEEDFS_SSE_KEK|OBJECT_COPY_[A-Z0-9_]+|BACKUP_[A-Z0-9_]+)\b/;

function allowListOf(doc: ComposeDoc): string[] | undefined {
  const list = doc[APP_ENV_ANCHOR];
  return list !== null && typeof list === "object" && !Array.isArray(list)
    ? Object.keys(list)
    : undefined;
}

/**
 * `env_file: .env.production` injects EVERY key of the file into a container, and the file also holds what only the one-shot
 * and overlay services need (the Postgres superuser password, the object store's admin account and key-encryption key, the backup
 * and object-copy keys). The application architecture says the application never holds them, so api, worker, hl7-listener and the
 * seed clone of api take the explicit `x-app-env` allow-list (names only; compose passes each one through from the env file, and a
 * name with no value there is not set at all). Anything else that runs the application image must be a known privileged one-shot.
 */
export function checkAppEnvIsolation(doc: ComposeDoc): string[] {
  const failures: string[] = [];
  const raw = (doc.services ?? {}) as Readonly<Record<string, Svc>>;
  const allow = allowListOf(doc);
  if (allow === undefined) {
    failures.push(
      `top-level ${APP_ENV_ANCHOR} allow-list is missing: the application services have nothing to take in place of ${PRODUCTION_ENV_FILE}`,
    );
  }
  for (const key of allow ?? []) {
    if (NOT_FOR_APPLICATION.test(key)) {
      failures.push(
        `${APP_ENV_ANCHOR}: ${key} belongs to a one-shot or overlay service and may not be on the application allow-list`,
      );
    }
  }
  for (const name of APPLICATION_SERVICES) {
    if (raw[name] === undefined) {
      failures.push(`${name}: listed in APPLICATION_SERVICES but not declared in compose.yml`);
      continue;
    }
    const svc = resolveService(raw, name);
    if (envFileEntries(svc).some((entry) => entry.path.split("/").pop() === PRODUCTION_ENV_FILE)) {
      failures.push(
        `${name}: takes env_file ${PRODUCTION_ENV_FILE}, which injects every key of it (the superuser password, the object store's admin account) into a long-running process; list the names it needs in ${APP_ENV_ANCHOR} instead`,
      );
    }
    const env = effectiveEnvKeys(raw, name);
    for (const [key, value] of env) {
      const spliced = PRIVILEGED_INTERPOLATION.exec(value)?.[0];
      if (NOT_FOR_APPLICATION.test(key)) {
        failures.push(
          `${name}: ${key} is a credential of a one-shot or overlay service and may not reach an application service`,
        );
      } else if (spliced !== undefined) {
        failures.push(
          `${name}: ${key} interpolates ${spliced}}, a credential an application service may not hold`,
        );
      }
    }
    const missing = (allow ?? []).filter((key) => !env.has(key));
    if (missing.length > 0) {
      failures.push(
        `${name}: does not carry the ${APP_ENV_ANCHOR} name(s) ${missing.join(", ")} (merge the anchor into its environment:)`,
      );
    }
  }
  for (const name of Object.keys(raw)) {
    const image = resolveService(raw, name).image;
    const runsApplicationImage = typeof image === "string" && image.includes("CHARTWARDEN_IMAGE");
    if (
      runsApplicationImage &&
      !APPLICATION_SERVICES.includes(name) &&
      !PRIVILEGED_ONE_SHOTS.has(name)
    ) {
      failures.push(
        `${name}: runs the application image but is neither an application service nor a known privileged one-shot; decide which credentials it may hold (APPLICATION_SERVICES / PRIVILEGED_ONE_SHOTS)`,
      );
    }
  }
  return failures;
}

/**
 * Production is the exact string `production`, and every production requirement is skipped for any other value. A service
 * on the application image therefore sets `NODE_ENV: production` as a literal (an `environment:` entry beats an `env_file` line, and
 * `extends` carries it to seed-api), so neither the image nor an env file chooses the run mode.
 */
export function checkNodeEnvPinned(doc: ComposeDoc): string[] {
  const raw = (doc.services ?? {}) as Readonly<Record<string, Svc>>;
  return Object.keys(raw).flatMap((name) => {
    const image = resolveService(raw, name).image;
    if (typeof image !== "string" || !image.includes("CHARTWARDEN_IMAGE")) return [];
    const mode = effectiveEnvKeys(raw, name).get("NODE_ENV");
    if (mode === "production") return [];
    const got = mode === undefined ? "not set" : JSON.stringify(mode);
    return [
      `${name}: runs the application image but NODE_ENV is ${got}; pin the literal \`NODE_ENV: production\` (any other value skips every production requirement)`,
    ];
  });
}

/** The entry points that boot the backend: index.ts (api, hl7-listener, seed-api) and worker.ts (worker), which calls the same `bootChartWarden`. */
const BACKEND_ENTRY = /apps\/backend\/src\/(?:index|worker)\.ts/;

/**
 * What a host adds to the rendered template before a first boot: values the template documents only as a comment or not at all
 * (the in-memory-store reason line, the three clearinghouse/provisioning gateway origins). Synthetic, same as deploy-env-validation-step.test.ts.
 */
const OPERATOR_FILLED_ENV: Readonly<Record<string, string>> = {
  CHARTWARDEN_INMEM_ASSERT_REASON: "CHG-0002 synthetic standing exception",
  M23_X12_GATEWAY_URL: "https://x12.gateway.chartwarden.health",
  M23_MAC_GATEWAY_URL: "https://mac.gateway.chartwarden.health",
  M34_PROVISION_GATEWAY_URL: "https://provision.gateway.chartwarden.health",
};

/** What bootstrap-vps.sh does with the template: every placeholder becomes its own fresh synthetic secret; the host's own values are added. */
export function renderProductionEnvFile(template: string): Record<string, string> {
  const rendered = Object.fromEntries(
    template.split("\n").flatMap((line) => {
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
  return { ...rendered, ...OPERATOR_FILLED_ENV };
}

/** `${NAME}`, `${NAME:-default}` and `${NAME:?message}` resolved the way `docker compose --env-file .env.production` does (unset = empty). */
function interpolateFromEnvFile(value: string, file: Readonly<Record<string, string>>): string {
  return value.replace(
    /\$\{([A-Z][A-Z0-9_]*)(?:(:?-)([^}]*)|:?\?[^}]*)?\}/g,
    (_m, name: string, op: string | undefined, fallback: string | undefined) => {
      const set = file[name];
      if (op === undefined) return set ?? "";
      return op === ":-" ? set || (fallback ?? "") : (set ?? fallback ?? "");
    },
  );
}

/**
 * Every service that boots the backend (its command runs apps/backend/src/index.ts or worker.ts: api, worker, hl7-listener, and seed-api
 * through `extends`) runs `assertProductionEnv` first, and deploy.sh only ever evaluates api's. So the real contract (`collectEnvProblems`) is
 * evaluated here against each such service's effective environment: its literals and `x-app-env` pass-throughs, resolved against the
 * rendered `.env.production` template (what a host starts from). NODE_ENV is forced to production so a service that fails to pin it is
 * still judged, never skipped. An optional service nobody starts (a compose profile) fails here too: it would crash-loop at boot.
 */
export function checkBackendEnvContract(
  doc: ComposeDoc,
  envFile: Readonly<Record<string, string>>,
): string[] {
  const raw = (doc.services ?? {}) as Readonly<Record<string, Svc>>;
  return Object.keys(raw).flatMap((name) => {
    const command = resolveService(raw, name).command;
    const commandLine = Array.isArray(command) ? command.join(" ") : String(command ?? "");
    if (!BACKEND_ENTRY.test(commandLine)) return [];
    const env: Record<string, string> = {};
    for (const [key, value] of effectiveEnvKeys(raw, name)) {
      // A value-less entry (`NAME:`) is a pass-through from the env file; a name the file does not carry is not set at all.
      const resolved = value === "" ? envFile[key] : interpolateFromEnvFile(value, envFile);
      if (resolved !== undefined) env[key] = resolved;
    }
    return collectEnvProblems({ ...env, NODE_ENV: "production" }).map(
      ({ key, problem }) =>
        `${name}: boots the backend but the production env contract refuses its environment: ${key} ${problem}`,
    );
  });
}

/**
 * Names the backend reads that the application services deliberately do not receive from the env file, each with the reason. A
 * name the source reads that is on neither this list nor `x-app-env` fails `checkAppEnvCoverage`, so a new variable is a decision
 * and never a silent drop.
 */
export const APP_ENV_NOT_DELIVERED: Readonly<Record<string, string>> = {
  DEV: "Vite import.meta.env flag in shared UI code, not a process variable",
  MODE: "Vite import.meta.env flag in shared UI code, not a process variable",
  NODE_ENV:
    "pinned to the literal production on every service that runs the application image (checkNodeEnvPinned); an env file must not choose the run mode",
  APP_VERSION:
    "baked into the image at build time (Dockerfile ARG to ENV); an env file must not restate the build's identity",
  GIT_SHA:
    "baked into the image at build time (Dockerfile ARG to ENV); an env file must not restate the build's identity",
  BUILD_TIME:
    "baked into the image at build time (Dockerfile ARG to ENV); an env file must not restate the build's identity",
  PROCESS_ROLE: "set per service in its environment:",
  PORT: "set per service in its environment:",
  WORKER_PORT: "set per service in its environment:",
  LISTENER_HEALTH_PORT: "set per service in its environment:",
  DATABASE_URL:
    "built by compose from the role passwords, in every application service's environment:",
  DATABASE_PLATFORM_URL:
    "built by compose from the role passwords, in every application service's environment:",
  DATABASE_DESTRUCTION_URL:
    "built by compose from the role passwords, in every application service's environment:",
  REDIS_URL: "set to the valkey service in every application service's environment:",
  OBJECT_STORE_ENDPOINT: "set in every application service's environment:",
  OBJECT_STORE_PUBLIC_ENDPOINT: "set in every application service's environment:",
  OBJECT_STORE_ACCESS_KEY: "the scoped app key, set in every application service's environment:",
  OBJECT_STORE_SECRET_KEY: "the scoped app key, set in every application service's environment:",
  OBJECT_STORE_REGION: "set in every application service's environment:",
  OBJECT_STORE_REQUIRE_SSE: "set in every application service's environment:",
  OBJECT_STORE_AUDIT_WEBHOOK_TOKEN:
    "the access-log receiver runs in api only; api's environment: sets it",
  CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD:
    "delivered by .audit-archive.env to provision and worker only (checkAuditArchiveScope)",
  DATABASE_AUDIT_ARCHIVE_URL:
    "delivered by .audit-archive.env to provision and worker only (checkAuditArchiveScope)",
  CW_ACTOR_SIGNING_KEY:
    "refused in production; the Rust bridge key is a file secret mounted on api (CW-RUST-M02)",
  CW_ACTOR_SIGNING_KEY_FILE:
    "a file secret path, part of api's reviewed Rust bridge edit, not an env-file value",
  STEDI_TEST_API_KEY: "contract-test runner only (scripts/run-stedi-contract-test.ts)",
  M36_BODY_BACKFILL_ESCROW_DRILL_CONFIRMED:
    "operator shell only: set for a one-off backfill run after the escrow drill, never delivered to a long-running service",
  M24_CREDENTIAL_BACKFILL_ESCROW_DRILL_CONFIRMED:
    "operator shell only: set for a one-off backfill run after the escrow drill, never delivered to a long-running service",
  M23_SECRET_BACKFILL_ESCROW_DRILL_CONFIRMED:
    "operator shell only: set for a one-off backfill run after the escrow drill, never delivered to a long-running service",
  CHARTWARDEN_BIL_UAT_DATABASE_NAME:
    "task-owned offline Billing UAT identity; intentionally absent from production services",
  CHARTWARDEN_BIL_UAT_FIXTURE:
    "task-owned offline Billing UAT capability; intentionally absent from production services",
  CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD:
    "task-owned offline Claim.MD interceptor capability; production clearinghouse dispatch uses separate authorization",
  CHARTWARDEN_BIL_UAT_OPERATION_DATE:
    "task-owned offline Billing UAT clock; intentionally absent from production services",
  CHARTWARDEN_BIL_UAT_ORG_ID:
    "task-owned offline Billing UAT tenant binding; intentionally absent from production services",
  CHARTWARDEN_BIL_UAT_PROJECT:
    "task-owned offline Billing UAT Compose identity; intentionally absent from production services",
  CHARTWARDEN_BIL_UAT_REFERENCE_DATE:
    "task-owned offline Billing UAT clock; intentionally absent from production services",
  CHARTWARDEN_BIL_UAT_SYNTHETIC_CLAIMMD_ACCOUNT_KEY:
    "synthetic offline fixture key; production services must never receive or reuse it",
};
const APP_ENV_NOT_DELIVERED_PREFIXES: readonly (readonly [string, string])[] = [
  ["RUST_", "the Rust bridge settings are literals in api's environment: only (checkRustEnvScope)"],
  ["SYNTHETIC_", "development-only synthetic billing lanes; they require NODE_ENV=development"],
  ["STEDI_CONTRACT_", "contract-test runner settings, never application configuration"],
];
const notDeliveredReason = (name: string): string | undefined =>
  APP_ENV_NOT_DELIVERED[name] ??
  APP_ENV_NOT_DELIVERED_PREFIXES.find(([p]) => name.startsWith(p))?.[1];

/** Every variable the backend source reads is on `x-app-env` or excluded above with a reason (and never both). */
export function checkAppEnvCoverage(doc: ComposeDoc, read: ReadonlySet<string>): string[] {
  const allow = new Set(allowListOf(doc) ?? []);
  const failures: string[] = [];
  for (const name of [...read].sort()) {
    const reason = notDeliveredReason(name);
    if (allow.has(name) && reason !== undefined) {
      failures.push(`${name}: is both on ${APP_ENV_ANCHOR} and excluded (${reason}); pick one`);
    } else if (!allow.has(name) && reason === undefined) {
      failures.push(
        `${name}: the backend reads it but no application service would receive it; add it to ${APP_ENV_ANCHOR} in compose.yml, or to APP_ENV_NOT_DELIVERED with the reason`,
      );
    }
  }
  return failures;
}

/** Keys a deploy script reads from the env file itself (never delivered to a container). */
const SCRIPT_READ_ENV: ReadonlySet<string> = new Set([
  "CHARTWARDEN_SMOKE_APP_URL",
  "CHARTWARDEN_SMOKE_API_URL",
  "CHARTWARDEN_SMOKE_EMAIL",
  "CHARTWARDEN_SMOKE_PASSWORD",
]);

/**
 * Each key the production env template documents (commented examples included) reaches an application service through
 * `x-app-env`, is interpolated by a compose file, or is read by a deploy script: a documented key must not be silently dropped.
 */
export function checkEnvTemplateDelivery(
  doc: ComposeDoc,
  template: string,
  composeTexts: readonly string[],
): string[] {
  const allow = new Set(allowListOf(doc) ?? []);
  const interpolated = new Set(
    composeTexts.flatMap((text) =>
      [...text.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)].map((m) => m[1] ?? ""),
    ),
  );
  return documentedAssignments(template)
    .filter((key) => !allow.has(key) && !interpolated.has(key) && !SCRIPT_READ_ENV.has(key))
    .map(
      (key) =>
        `.env.production example: ${key} is delivered to no service, interpolated by no compose file and read by no deploy script; add it to ${APP_ENV_ANCHOR} (or SCRIPT_READ_ENV)`,
    );
}

/** `KEY=` assignments at the start of a line, commented-out examples included, in file order. */
function documentedAssignments(text: string): string[] {
  return [...text.matchAll(/^#?[ \t]*([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1] ?? "");
}

const SKIPPED_SOURCE_DIRS: ReadonlySet<string> = new Set(["node_modules", "__tests__", "dist"]);
function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (SKIPPED_SOURCE_DIRS.has(entry)) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(?:ts|tsx|mts|cjs|js)$/.test(entry) && !/\.test\.|\.d\.ts$/.test(entry) ? [path] : [];
  });
}

/** How the backend reads its environment: `process.env.X`, `env.X` and `readEnv["X"]` style accesses, and `FOO_ENV = "X"` constants. */
const ENV_READ_PATTERNS: readonly RegExp[] = [
  /process\.env\.([A-Z][A-Z0-9_]*)/g,
  /process\.env\[\s*["`]([A-Z][A-Z0-9_]*)["`]\s*\]/g,
  /\b[A-Za-z_]*[eE]nv[A-Za-z_]*\??\.([A-Z][A-Z0-9_]{2,})\b/g,
  /\b[A-Za-z_]*[eE]nv[A-Za-z_]*\??\[\s*["`]([A-Z][A-Z0-9_]{2,})["`]\s*\]/g,
  /const\s+[A-Za-z0-9_]*(?:ENV|_VAR)[A-Za-z0-9_]*\s*(?::[^=]+)?=\s*["`]([A-Z][A-Z0-9_]{2,})["`]/g,
  // a name handed to a local helper along with the env map: `val(env, "X")`
  /\b[A-Za-z_]\w*\(\s*(?:process\.env|[A-Za-z_]*[eE]nv[A-Za-z_]*)\s*,\s*["`]([A-Z][A-Z0-9_]{2,})["`]/g,
];
/** The list form of the same helper call: `need(env, ["X", "Y"])`; the capture is the bracketed list. */
const ENV_HELPER_LIST = /\(\s*(?:process\.env|[A-Za-z_]*[eE]nv[A-Za-z_]*)\s*,\s*\[([^\]]*)\]/g;
const UPPER_SNAKE_LITERAL = /["`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)["`]/g;

/**
 * The variable names the backend and its packages read. Direct accesses are matched by pattern, and so is a name handed to a
 * helper together with the env map (`val(env, "TWILIO_ACCOUNT_SID")`, `need(env, ["A", "B"])`). Any other string literal counts
 * when the dev or production env examples document it as an assignment. A helper that takes only the name
 * (`hours("M11_HELD_WARN_AFTER_HOURS")`) is not visible here: such a setting must be added to the allow-list by hand.
 */
export function scanEnvNamesRead(root = REPO_ROOT): Set<string> {
  const dirs = [
    join(root, "apps/backend/src"),
    ...readdirSync(join(root, "packages")).map((p) => join(root, "packages", p, "src")),
  ];
  const names = new Set<string>();
  const literals = new Set<string>();
  for (const file of dirs.flatMap(sourceFiles)) {
    const text = readFileSync(file, "utf8");
    for (const re of ENV_READ_PATTERNS) for (const m of text.matchAll(re)) names.add(m[1] ?? "");
    for (const list of text.matchAll(ENV_HELPER_LIST))
      for (const m of (list[1] ?? "").matchAll(UPPER_SNAKE_LITERAL)) names.add(m[1] ?? "");
    for (const m of text.matchAll(UPPER_SNAKE_LITERAL)) literals.add(m[1] ?? "");
  }
  const documented = new Set(
    [".env.example", ENV_EXAMPLE_PATH].flatMap((p) =>
      documentedAssignments(readFileSync(join(root, p), "utf8")),
    ),
  );
  for (const name of literals) if (documented.has(name)) names.add(name);
  return names;
}

/** The wolfi-base digest and PG_VERSION the postgres Dockerfile and the backup build stage each carry a copy of. */
const BACKUP_BASE_PINS: readonly (readonly [string, RegExp])[] = [
  ["wolfi-base digest", /^FROM\s+\S*wolfi-base@(sha256:[0-9a-f]{64})/gm],
  ["PG_VERSION", /^ARG PG_VERSION=(\S+)/gm],
];

/** The backup image must be built on the Postgres production runs, with the Postgres Dockerfile's libpq and glibc. */
export function checkBackupImageChain(
  doc: ComposeDoc,
  backupDockerfile: string,
  postgresDockerfile: string,
): string[] {
  const failures: string[] = [];
  const composeImage = doc.services?.postgres?.image;
  const defaultImage = /^ARG POSTGRES_IMAGE=(\S+)/m.exec(backupDockerfile)?.[1];
  if (defaultImage === undefined) {
    failures.push(`${BACKUP_DOCKERFILE_PATH}: no "ARG POSTGRES_IMAGE=<default>" line`);
  } else if (defaultImage !== composeImage) {
    failures.push(
      `${BACKUP_DOCKERFILE_PATH}: POSTGRES_IMAGE default "${defaultImage}" must equal compose.yml's postgres image "${String(composeImage)}"`,
    );
  }
  // Every copy in the backup Dockerfile (each build stage carries one) must equal the postgres Dockerfile's.
  for (const [label, re] of BACKUP_BASE_PINS) {
    const backups = [...backupDockerfile.matchAll(re)].map((m) => m[1]);
    const postgres = [...postgresDockerfile.matchAll(re)][0]?.[1];
    if (backups.length === 0 || postgres === undefined) {
      failures.push(
        `no ${label} found in ${backups.length === 0 ? BACKUP_DOCKERFILE_PATH : POSTGRES_DOCKERFILE_PATH}`,
      );
      continue;
    }
    for (const backup of backups.filter((b) => b !== postgres)) {
      failures.push(
        `${BACKUP_DOCKERFILE_PATH}: ${label} "${backup}" must equal ${POSTGRES_DOCKERFILE_PATH}'s "${postgres}"`,
      );
    }
  }
  return failures;
}

/** The production backup overlay consumes only the signed GHCR image, never a host-local build/tag. */
export function checkBackupOverlayImage(doc: ComposeDoc): string[] {
  const failures: string[] = [];
  const required = "${CHARTWARDEN_BACKUP_IMAGE:?set-digest-pinned-GHCR-reference}";
  for (const name of ["postgres", "backup"] as const) {
    const service = doc.services?.[name];
    if (service?.image !== required) {
      failures.push(
        `${BACKUP_COMPOSE_PATH}: ${name}.image must be the required CHARTWARDEN_BACKUP_IMAGE interpolation`,
      );
    }
    if (service?.build !== undefined) {
      failures.push(
        `${BACKUP_COMPOSE_PATH}: ${name} must pull the published backup image, not build on the host`,
      );
    }
  }
  return failures;
}

const BACKUP_IMAGE_REQUIRED = "${CHARTWARDEN_BACKUP_IMAGE:?set-digest-pinned-GHCR-reference}";

/**
 * CW-CP-01: the streaming-replication overlay and the standby project add services next to compose.yml's. Each one that
 * declares an image runs the signed backup image (or a digest-pinned literal) and is resource-bounded, like #855/#856 demand
 * of compose.yml. A service without `image` overrides one compose.yml already defines (postgres) and inherits both.
 */
export function checkReplicationServices(doc: ComposeDoc, path: string): string[] {
  const failures: string[] = [];
  const services = Object.entries(doc.services ?? {});
  if (services.length === 0) return [`${path}: declares no services`];
  for (const [name, svc] of services) {
    if (svc.image === undefined) continue;
    const pinned = typeof svc.image === "string" && PINNED_IMAGE.test(svc.image);
    if (svc.image !== BACKUP_IMAGE_REQUIRED && !pinned) {
      failures.push(
        `${path}: ${name}.image must be the required CHARTWARDEN_BACKUP_IMAGE interpolation or repo:tag@sha256:<64 hex>`,
      );
    }
    if (svc.mem_limit === undefined) failures.push(`${path}: ${name}: missing mem_limit (#856)`);
    if (svc.cpus === undefined) failures.push(`${path}: ${name}: missing cpus (#856)`);
  }
  return failures;
}

export function loadCompose(path = join(REPO_ROOT, COMPOSE_PATH)): ComposeDoc {
  // `!reset` (compose-specific tag) is not in the default schema: treat it as a plain empty value.
  // `!reset` loads as the RESET marker so `extends` resolution (checkRustTopology) can honour it.
  const resetTags = (["sequence", "scalar"] as const).map(
    (kind) => new yaml.Type("!reset", { kind, construct: () => RESET }),
  );
  const schema = yaml.DEFAULT_SCHEMA.extend(resetTags);
  return yaml.load(readFileSync(path, "utf8"), { schema }) as ComposeDoc;
}

if (import.meta.main) {
  const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");
  const compose = loadCompose();
  const failures = [
    ...checkCompose(compose),
    ...checkAppEnvIsolation(compose),
    ...checkNodeEnvPinned(compose),
    ...checkBackendEnvContract(compose, renderProductionEnvFile(read(ENV_EXAMPLE_PATH))),
    ...checkAppEnvCoverage(compose, scanEnvNamesRead()),
    ...checkEnvTemplateDelivery(
      compose,
      read(ENV_EXAMPLE_PATH),
      [COMPOSE_PATH, ...composeOverlayPaths()].map(read),
    ),
    ...checkRustEnvExample(read(ENV_EXAMPLE_PATH)),
    ...checkAuditArchiveScope(compose, true),
    ...checkAuditArchiveEnvExample(read(ENV_EXAMPLE_PATH)),
    ...composeOverlayPaths().flatMap((p) =>
      checkAuditArchiveScope(loadCompose(join(REPO_ROOT, p)), false).map((f) => `${p}: ${f}`),
    ),
    ...checkBackupImageChain(compose, read(BACKUP_DOCKERFILE_PATH), read(POSTGRES_DOCKERFILE_PATH)),
    ...checkBackupOverlayImage(loadCompose(join(REPO_ROOT, BACKUP_COMPOSE_PATH))),
    ...REPLICATION_COMPOSE_PATHS.flatMap((p) =>
      checkReplicationServices(loadCompose(join(REPO_ROOT, p)), p),
    ),
  ];
  if (failures.length > 0) {
    console.error(`arch:compose-policy FAILED (${COMPOSE_PATH}):`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(
    "arch:compose-policy OK: every literal image is digest-pinned, every service is resource-bounded, the Rust topology holds, the application services take an explicit env allow-list (never the whole env file) with NODE_ENV pinned, every service that boots the backend satisfies the production env contract, the audit-archive password reaches provision and worker only, Valkey requires its password and only its clients reach it, and the published backup image builds on the pinned Postgres.",
  );
}
