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
 *     injected into seven containers, so none of them may find a RUST_* there, and a service that `extends` api must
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
 *     overlay, names it in its own configuration, and `.env.production`'s example does not carry it, because that file
 *     reaches seven containers.
 *
 * Run:  bun run arch:compose-policy   (in `arch:fitness`)
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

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
  return [...failures, ...checkRustTopology(doc), ...checkRustEnvScope(doc)];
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
function effectiveEnvKeys(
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
 * resolved by `docker compose --env-file .env.production`, which puts the setting back in the file seven containers read.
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
 * injected into seven containers, so the password lives in the optional `.audit-archive.env`, which only those two list in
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
    "arch:compose-policy OK: every literal image is digest-pinned, every service is resource-bounded, the Rust topology holds, the audit-archive password reaches provision and worker only, and the published backup image builds on the pinned Postgres.",
  );
}
