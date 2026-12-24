import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { type AddressInfo, type Socket, createConnection, createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { QueueEvents } from "bullmq";

type RuntimeState = {
  readonly format: 1;
  readonly suffix: string;
  readonly project: string;
  readonly database: string;
  readonly envFile: string;
  readonly credentialsFile: string;
  readonly createdAt: string;
  readonly ports: {
    readonly postgres: number;
    readonly redis: number;
    readonly storage: number;
    readonly storageConsole: number;
    readonly api: number;
    readonly worker: number;
    readonly web: number;
  };
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PRIVATE_ROOT = join(homedir(), ".local/share/chartwarden/private");
const RUNTIME_INSTANCE = process.env.CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE ?? "default";
if (!/^(?:default|[a-z0-9][a-z0-9-]{0,31})$/.test(RUNTIME_INSTANCE)) {
  throw new Error(
    "CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE must be 'default' or a lowercase task slug",
  );
}
const PRIVATE_DIR = join(
  PRIVATE_ROOT,
  RUNTIME_INSTANCE === "default" ? "billing-uat1d" : `billing-uat1d-${RUNTIME_INSTANCE}`,
);
const STATE_FILE = join(PRIVATE_DIR, "runtime.json");
const PROXY_PID_FILE = join(PRIVATE_DIR, "loopback-proxy.json");
const COMPOSE = [
  "-f",
  join(ROOT, "docker-compose.yml"),
  "-f",
  join(ROOT, "docker-compose.billing-uat1d.yml"),
];
const SERVICES = new Set([
  "postgres",
  "redis",
  "rustfs",
  "rustfs-init",
  "clamav",
  "migrate",
  "api",
  "worker",
  "docling-worker",
  "provision-gateway",
  "claimmd-interceptor",
  "web",
]);
const UAT_ORG_SLUG = "juniper-valley-hospice-uat";

async function bunDependencyCacheScope(): Promise<string> {
  const rootDockerfile = await readFile(join(ROOT, "Dockerfile"), "utf8");
  const webDockerfile = await readFile(join(ROOT, "apps/web/Dockerfile.uat"), "utf8");
  const versions = [...rootDockerfile.matchAll(/^FROM oven\/bun:(\d+\.\d+\.\d+)-/gm)].map(
    (match) => match[1]!,
  );
  const webVersion = webDockerfile.match(/^FROM oven\/bun:(\d+\.\d+\.\d+)-/m)?.[1];
  if (!versions.length || new Set(versions).size !== 1 || webVersion !== versions[0]) {
    fail("UAT Bun Dockerfiles must use one exact shared Bun version before caching dependencies");
  }
  const dockerPlatform = run("docker", ["version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"]);
  if (dockerPlatform.status !== 0) fail("Docker server platform could not be verified");
  const platform = process.env.DOCKER_DEFAULT_PLATFORM?.trim() || dockerPlatform.stdout.trim();
  if (!/^linux\/(amd64|arm64)$/.test(platform)) {
    fail("UAT dependency cache requires a recognized Linux Docker target platform");
  }
  const lockfile = await readFile(join(ROOT, "bun.lock"));
  const lockHash = createHash("sha256").update(lockfile).digest("hex");
  return `uat1d-bun-${versions[0]}-${platform.replace("/", "-")}-${lockHash.slice(0, 24)}`;
}

function fail(message: string): never {
  throw new Error(message);
}

function latestBillingUatOperatorEmail(credentials: string): string | undefined {
  // The isolated fixture keeps the clinical actor passwords alongside successive billing-only
  // passkey users. Each browser phase provisions a fresh billing actor; selecting the first table
  // row can pick the base seed account (which has no provider binding) and then correctly fail an
  // M23 object-level provider ABAC check. The newest appended row is the actor just created for
  // this phase and is bound to the exact provider loaded from the private domain identity.
  return [...credentials.matchAll(/\| Billing UAT Operator \| `([^`]+)` \|/g)].at(-1)?.[1];
}

function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    env: options.env ?? process.env,
    encoding: "utf8",
    maxBuffer: 12 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function runInherit(command: string, args: string[], env = process.env): void {
  const result = spawnSync(command, args, { cwd: ROOT, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) fail(`${command} exited with status ${result.status ?? "unknown"}`);
}

function composeProcessEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(CHARTWARDEN_|OBJECT_STORE_|M24_|M34_TENANT_KEK$|M35_PSEUDONYM_|MESSAGING_|POSTMARK_|TWILIO_|VAPID_|FCM_|APNS_|SYNTHETIC_BILLING_TEST_|STEDI_|CLAIM.?MD_|CLEARINGHOUSE_)/.test(
        key,
      ) ||
      /^(DATABASE_URL|DATABASE_PLATFORM_URL|DATABASE_DESTRUCTION_URL|BETTER_AUTH_SECRET|REDIS_URL|DOCLING_WORKER_TOKEN)$/.test(
        key,
      )
    ) {
      delete env[key];
    }
  }
  // A child proxy process must reopen the same private state directory as its parent. The
  // validated instance slug is launcher routing metadata, never an application credential.
  env.CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE = RUNTIME_INSTANCE;
  return env;
}

function dockerCompose(state: RuntimeState, args: string[], inherit = false) {
  const base = ["compose", "-p", state.project, "--env-file", state.envFile, ...COMPOSE, ...args];
  if (inherit) {
    runInherit("docker", base, composeProcessEnv());
    return "";
  }
  const result = run("docker", base, { env: composeProcessEnv() });
  if (result.status !== 0) {
    const details = `${result.stdout}\n${result.stderr}`
      .replace(/postgres:\/\/[^\s]+/g, "postgres://[redacted]")
      .trim();
    fail(`docker compose failed (${args[0] ?? "command"})${details ? `: ${details}` : ""}`);
  }
  return result.stdout.trim();
}

function parseEnv(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const equals = line.indexOf("=");
    if (equals <= 0) fail("private runtime environment has an invalid line");
    result[line.slice(0, equals)] = line.slice(equals + 1);
  }
  return result;
}

async function privateDirectoryReady(): Promise<void> {
  await mkdir(PRIVATE_ROOT, { recursive: true, mode: 0o700 });
  await chmod(PRIVATE_ROOT, 0o700);
  await mkdir(PRIVATE_DIR, { recursive: true, mode: 0o700 });
  await chmod(PRIVATE_DIR, 0o700);
  const dir = await stat(PRIVATE_DIR);
  if (!dir.isDirectory() || (dir.mode & 0o077) !== 0)
    fail("private runtime directory is not owner-only");
}

function interceptorStateDirectory(suffix: string): string {
  return join(PRIVATE_DIR, `interceptor-${suffix}`);
}

async function ensureInterceptorStateDirectory(path: string): Promise<void> {
  if (!path.startsWith(`${PRIVATE_DIR}/`)) {
    fail("interceptor state must remain inside the private task runtime directory");
  }
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = await lstat(path).catch(() => null);
  const currentUid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (
    !info?.isDirectory() ||
    info.isSymbolicLink() ||
    (info.mode & 0o077) !== 0 ||
    (currentUid !== undefined && info.uid !== currentUid)
  ) {
    fail("task-private interceptor state directory failed its ownership or permission check");
  }
}

async function removeInterceptorStateDirectory(state: RuntimeState): Promise<void> {
  const expected = interceptorStateDirectory(state.suffix);
  const env = parseEnv(await readFile(state.envFile, "utf8"));
  if (env.CHARTWARDEN_BIL_UAT_INTERCEPTOR_STATE_HOST_DIR !== expected) {
    fail("refusing to remove an interceptor state directory with an unrecognized identity");
  }
  const info = await lstat(expected).catch(() => null);
  if (!info) return;
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) {
    fail("refusing to remove an unrecognized interceptor state path");
  }
  for (const name of await readdir(expected)) {
    if (
      name !== "claimmd-interceptor-state.json" &&
      !/^claimmd-interceptor-state\.json\.[a-f0-9]{16}\.tmp$/.test(name)
    ) {
      fail("refusing to remove an interceptor state directory containing an unknown file");
    }
    const entry = join(expected, name);
    const entryInfo = await lstat(entry);
    if (!entryInfo.isFile() || entryInfo.isSymbolicLink() || (entryInfo.mode & 0o077) !== 0) {
      fail("refusing to remove an unsafe interceptor state file");
    }
    await rm(entry);
  }
  await rmdir(expected);
}

async function allocatePort(used: Set<number>): Promise<number> {
  while (true) {
    const server = createServer();
    await new Promise<void>((resolvePromise, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolvePromise());
    });
    const address = server.address() as AddressInfo;
    await new Promise<void>((resolvePromise, reject) =>
      server.close((error) => (error ? reject(error) : resolvePromise())),
    );
    if (!used.has(address.port)) {
      used.add(address.port);
      return address.port;
    }
  }
}

function secret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

async function initializeState(): Promise<RuntimeState> {
  await privateDirectoryReady();
  try {
    await lstat(STATE_FILE);
    fail("a Billing UAT1D runtime state already exists; use its launcher commands or down --purge");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const suffix = randomBytes(4).toString("hex");
  const project = `chartwarden-bil-uat1d-${suffix}`;
  const database = `chartwarden_biluat1c_${suffix}`;
  const credentialsFile = join(PRIVATE_ROOT, `bil-uat1d-${suffix}-credentials.md`);
  const used = new Set<number>();
  const ports = {
    postgres: await allocatePort(used),
    redis: await allocatePort(used),
    storage: await allocatePort(used),
    storageConsole: await allocatePort(used),
    api: await allocatePort(used),
    worker: await allocatePort(used),
    web: await allocatePort(used),
  };
  const cacheScope = await bunDependencyCacheScope();
  const m34 = `kek-bil-uat1d:${randomBytes(32).toString("base64")}`;
  const m35 = `m35-bil-uat1d:${randomBytes(32).toString("base64")}`;
  const adminPassword = secret();
  const objectStoreAppSecret = secret();
  const betterAuthSecret = secret();
  const env: Record<string, string> = {
    CHARTWARDEN_BIL_UAT_FIXTURE: "1",
    CHARTWARDEN_BIL_UAT_BUN_CACHE_SCOPE: cacheScope,
    CHARTWARDEN_BIL_UAT_IMAGE_PREFIX: project,
    CHARTWARDEN_DB_NAME: database,
    CHARTWARDEN_BIL_UAT_DATABASE_NAME: database,
    // Fixed fictional admission timeline; clinical setup begins on the election date and the
    // isolated transport clock advances to the fifth calendar day for a timely simulated NOE.
    CHARTWARDEN_BIL_UAT_REFERENCE_DATE:
      process.env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE?.trim() || "2026-10-01",
    CHARTWARDEN_BIL_UAT_OPERATION_DATE:
      process.env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE?.trim() || "2026-10-01",
    CHARTWARDEN_BIL_UAT_INTERCEPTOR_STATE_HOST_DIR: interceptorStateDirectory(suffix),
    CHARTWARDEN_BIL_UAT_ORG_ID: "",
    CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD: "0",
    CHARTWARDEN_BIL_UAT_SYNTHETIC_CLAIMMD_ACCOUNT_KEY: `biluat1f:${suffix}:${randomBytes(32).toString("hex")}`,
    CHARTWARDEN_SEED_CREDENTIALS_FILE: credentialsFile,
    CHARTWARDEN_POSTGRES_ADMIN_PASSWORD: adminPassword,
    CHARTWARDEN_APP_PASSWORD: secret(),
    CHARTWARDEN_PLATFORM_PASSWORD: secret(),
    CHARTWARDEN_DESTRUCTION_PASSWORD: secret(),
    CHARTWARDEN_REDIS_PASSWORD: secret(),
    CHARTWARDEN_OBJECT_STORE_ROOT_ACCESS_KEY: `uatdroot${suffix}`,
    CHARTWARDEN_OBJECT_STORE_ROOT_SECRET_KEY: secret(),
    CHARTWARDEN_OBJECT_STORE_APP_ACCESS_KEY: `uatdapp${suffix}`,
    CHARTWARDEN_OBJECT_STORE_APP_SECRET_KEY: objectStoreAppSecret,
    CHARTWARDEN_OBJECT_STORE_KMS_KEY: randomBytes(32).toString("base64"),
    CHARTWARDEN_M34_TENANT_KEK: m34,
    CHARTWARDEN_M35_PSEUDONYM_KEY_KEK: m35,
    M24_CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    // Used by the actual M23 preview and notice renderers to bind builder inputs without
    // persisting their PHI-bearing contents. Keep it unique to this disposable runtime.
    CLAIM_PREVIEW_INTEGRITY_KEY: secret(48),
    CHARTWARDEN_BETTER_AUTH_SECRET: betterAuthSecret,
    M24_LAUNCH_GATEWAY_ENABLED: "false",
    MESSAGING_ATTACHMENT_SCANNER: "clamd",
    ALLOW_BUILTIN_ATTACHMENT_SCANNER: "",
    CHARTWARDEN_POSTGRES_HOST_PORT: String(ports.postgres),
    CHARTWARDEN_REDIS_HOST_PORT: String(ports.redis),
    CHARTWARDEN_OBJECT_STORE_HOST_PORT: String(ports.storage),
    CHARTWARDEN_OBJECT_STORE_CONSOLE_HOST_PORT: String(ports.storageConsole),
    CHARTWARDEN_API_HOST_PORT: String(ports.api),
    CHARTWARDEN_WORKER_HOST_PORT: String(ports.worker),
    CHARTWARDEN_WEB_HOST_PORT: String(ports.web),
    OBJECT_STORE_ENDPOINT: `http://127.0.0.1:${ports.storage}`,
    OBJECT_STORE_PUBLIC_ENDPOINT: `http://127.0.0.1:${ports.storage}`,
    OBJECT_STORE_ACCESS_KEY: `uatdapp${suffix}`,
    OBJECT_STORE_SECRET_KEY: objectStoreAppSecret,
    OBJECT_STORE_REGION: "us-east-1",
    OBJECT_STORE_REQUIRE_SSE: "true",
    DATABASE_ADMIN_URL: `postgres://postgres:${adminPassword}@127.0.0.1:${ports.postgres}/${database}`,
    BETTER_AUTH_URL: `http://127.0.0.1:${ports.api}`,
  };
  await ensureInterceptorStateDirectory(interceptorStateDirectory(suffix));
  const envFile = join(PRIVATE_DIR, "compose.env");
  const state: RuntimeState = {
    format: 1,
    suffix,
    project,
    database,
    envFile,
    credentialsFile,
    createdAt: new Date().toISOString(),
    ports,
  };
  const lines = Object.entries(env).map(([key, value]) => `${key}=${value}`);
  await writeFile(envFile, `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" });
  await chmod(envFile, 0o600);
  await writeFile(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await chmod(STATE_FILE, 0o600);
  return state;
}

async function loadState(): Promise<RuntimeState> {
  const stateStat = await lstat(STATE_FILE).catch(() => null);
  if (!stateStat?.isFile() || stateStat.isSymbolicLink() || (stateStat.mode & 0o077) !== 0) {
    fail("Billing UAT1D is not initialized; run `bun run billing:uat1d -- up`");
  }
  const parsed = JSON.parse(await readFile(STATE_FILE, "utf8")) as RuntimeState;
  if (
    parsed.format !== 1 ||
    !/^chartwarden-bil-uat1d-[a-f0-9]{8}$/.test(parsed.project) ||
    !/^chartwarden_biluat1c_[a-f0-9]{8}$/.test(parsed.database) ||
    !/^[a-f0-9]{8}$/.test(parsed.suffix) ||
    parsed.project !== `chartwarden-bil-uat1d-${parsed.suffix}` ||
    parsed.database !== `chartwarden_biluat1c_${parsed.suffix}` ||
    parsed.envFile !== join(PRIVATE_DIR, "compose.env") ||
    dirname(parsed.credentialsFile) !== PRIVATE_ROOT ||
    !/bil-uat1d-[a-f0-9]{8}-credentials\.md$/.test(parsed.credentialsFile)
  ) {
    fail("Billing UAT1D private state failed its identity check");
  }
  const envStat = await lstat(parsed.envFile).catch(() => null);
  if (!envStat?.isFile() || envStat.isSymbolicLink() || (envStat.mode & 0o077) !== 0) {
    fail("Billing UAT1D private Compose environment is missing or not owner-only");
  }
  const env = parseEnv(await readFile(parsed.envFile, "utf8"));
  let envUpdated = false;
  const expectedInterceptorStateDirectory = interceptorStateDirectory(parsed.suffix);
  if (
    env.CHARTWARDEN_BIL_UAT_INTERCEPTOR_STATE_HOST_DIR &&
    env.CHARTWARDEN_BIL_UAT_INTERCEPTOR_STATE_HOST_DIR !== expectedInterceptorStateDirectory
  ) {
    fail("interceptor state directory does not match the task-owned runtime identity");
  }
  await ensureInterceptorStateDirectory(expectedInterceptorStateDirectory);
  if (!env.CHARTWARDEN_BIL_UAT_INTERCEPTOR_STATE_HOST_DIR) {
    env.CHARTWARDEN_BIL_UAT_INTERCEPTOR_STATE_HOST_DIR = expectedInterceptorStateDirectory;
    envUpdated = true;
  }
  const cacheScope = await bunDependencyCacheScope();
  if (env.CHARTWARDEN_BIL_UAT_BUN_CACHE_SCOPE !== cacheScope) {
    env.CHARTWARDEN_BIL_UAT_BUN_CACHE_SCOPE = cacheScope;
    envUpdated = true;
  }
  if (!env.CHARTWARDEN_BIL_UAT_IMAGE_PREFIX) {
    env.CHARTWARDEN_BIL_UAT_IMAGE_PREFIX = parsed.project;
    envUpdated = true;
  } else if (env.CHARTWARDEN_BIL_UAT_IMAGE_PREFIX !== parsed.project) {
    fail("task image prefix does not match the reserved Compose project");
  }
  if (!env.CHARTWARDEN_BETTER_AUTH_SECRET) {
    env.CHARTWARDEN_BETTER_AUTH_SECRET = secret();
    envUpdated = true;
  }
  if (!env.CLAIM_PREVIEW_INTEGRITY_KEY) {
    env.CLAIM_PREVIEW_INTEGRITY_KEY = secret(48);
    envUpdated = true;
  }
  // Older task-owned environments may predate the deterministic clinical fixture clock.
  // Backfill only this non-secret runtime setting after the state and private-file identities
  // above have been verified, so status/restart do not lose the pinned admission timeline.
  if (!env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE) {
    env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE = "2026-10-01";
    envUpdated = true;
  }
  if (!env.CHARTWARDEN_BIL_UAT_OPERATION_DATE) {
    env.CHARTWARDEN_BIL_UAT_OPERATION_DATE = env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE;
    envUpdated = true;
  }
  if (envUpdated) {
    await writeFile(
      parsed.envFile,
      `${Object.entries(env)
        .map(([key, value]) => `${key}=${value}`)
        .join("\n")}\n`,
      { mode: 0o600 },
    );
    await chmod(parsed.envFile, 0o600);
  }
  return parsed;
}

async function privatePasskeyDirectory(state: RuntimeState): Promise<string> {
  const taskDirectory = join(PRIVATE_DIR, state.suffix);
  const passkeyDirectory = join(taskDirectory, "playwright-private");
  for (const path of [taskDirectory, passkeyDirectory]) {
    let metadata = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!metadata) {
      await mkdir(path, { mode: 0o700 });
      metadata = await lstat(path);
    }
    if (!metadata.isDirectory() || metadata.isSymbolicLink() || (metadata.mode & 0o077) !== 0) {
      fail("task-local Playwright credential directory is not an owner-only directory");
    }
    await chmod(path, 0o700);
  }
  return passkeyDirectory;
}

async function removePrivateBrowserArtifacts(state: RuntimeState): Promise<void> {
  const domainFile = `${state.credentialsFile}.domain.json`;
  const domainMetadata = await lstat(domainFile).catch(() => null);
  if (domainMetadata) {
    if (
      !domainMetadata.isFile() ||
      domainMetadata.isSymbolicLink() ||
      dirname(domainFile) !== PRIVATE_ROOT ||
      (domainMetadata.mode & 0o077) !== 0
    ) {
      fail("refusing to remove an unrecognized domain identity file");
    }
    await rm(domainFile);
  }

  const taskDirectory = join(PRIVATE_DIR, state.suffix);
  const passkeyDirectory = join(taskDirectory, "playwright-private");
  const taskMetadata = await lstat(taskDirectory).catch(() => null);
  const passkeyMetadata = await lstat(passkeyDirectory).catch(() => null);
  if (passkeyMetadata) {
    if (
      !passkeyMetadata.isDirectory() ||
      passkeyMetadata.isSymbolicLink() ||
      (passkeyMetadata.mode & 0o077) !== 0
    ) {
      fail("refusing to remove an unrecognized Playwright credential directory");
    }
    for (const name of await readdir(passkeyDirectory)) {
      const recognizedVirtualPasskey = /^virtual-passkey-[A-Za-z0-9%._-]+\.json$/.test(name);
      const recognizedSanitizedUatEvidence = /^uat1f2-(?:noe-)?evidence\.json$/.test(name);
      const recognizedCustomerJourneyEvidence = name === "uat1g-evidence.json";
      if (
        !recognizedVirtualPasskey &&
        !recognizedSanitizedUatEvidence &&
        !recognizedCustomerJourneyEvidence
      ) {
        fail("refusing to remove an unknown file from the Playwright credential directory");
      }
      const path = join(passkeyDirectory, name);
      const metadata = await lstat(path);
      if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o077) !== 0) {
        fail("refusing to remove an unrecognized Playwright credential file");
      }
      await rm(path);
    }
    await rmdir(passkeyDirectory);
  }
  if (taskMetadata) {
    if (
      !taskMetadata.isDirectory() ||
      taskMetadata.isSymbolicLink() ||
      (taskMetadata.mode & 0o077) !== 0
    ) {
      fail("refusing to remove an unrecognized task-private browser directory");
    }
    const remaining = await readdir(taskDirectory);
    if (remaining.length !== 0) {
      fail("refusing to remove a task-private directory with unrecognized contents");
    }
    await rmdir(taskDirectory);
  }
}

async function envFor(state: RuntimeState): Promise<Record<string, string>> {
  return parseEnv(await readFile(state.envFile, "utf8"));
}

async function composeConfig(state: RuntimeState): Promise<Record<string, unknown>> {
  const raw = dockerCompose(state, ["config", "--format", "json"]);
  const config = JSON.parse(raw) as Record<string, unknown>;
  const networks = config.networks as
    | Record<string, { internal?: boolean; external?: boolean }>
    | undefined;
  if (!networks?.default?.internal || networks.default.external)
    fail("Compose default network is not isolated");
  if (!networks.scan?.internal || networks.scan.external)
    fail("Compose scanner network is not isolated");
  const services = config.services as
    | Record<
        string,
        {
          environment?: Record<string, string>;
          build?: { args?: Record<string, string | number | null> };
          image?: string;
          network_mode?: string;
          networks?: Record<string, unknown> | string[];
        }
      >
    | undefined;
  if (!services?.api || !services.worker || !services.web)
    fail("Compose application services are incomplete");
  for (const [name, service] of Object.entries(services)) {
    if (!SERVICES.has(name)) fail(`unexpected Compose service: ${name}`);
    if (service.network_mode)
      fail(`${name} requests a network mode outside the isolated Compose networks`);
    const networkNames = Array.isArray(service.networks)
      ? service.networks
      : Object.keys(service.networks ?? {});
    if (
      !networkNames.length ||
      networkNames.some((network) => network !== "default" && network !== "scan")
    ) {
      fail(`${name} is not confined to the task-owned internal networks`);
    }
  }
  const runtimeEnv = parseEnv(await readFile(state.envFile, "utf8"));
  const cacheScope = runtimeEnv.CHARTWARDEN_BIL_UAT_BUN_CACHE_SCOPE;
  if (!cacheScope) fail("task-owned Bun dependency cache scope is missing");
  for (const name of ["migrate", "api", "worker", "provision-gateway"] as const) {
    if (services[name]?.build?.args?.BUN_CACHE_SCOPE !== cacheScope) {
      fail(
        `${name} dependency cache is not bound to the current lockfile, Bun version, and target platform`,
      );
    }
  }
  const externalCredentials = [
    "MESSAGING_ENCRYPTION_KEY",
    "POSTMARK_SERVER_TOKEN",
    "POSTMARK_WEBHOOK_TOKEN",
    "TWILIO_ACCOUNT_SID",
    "TWILIO_AUTH_TOKEN",
    "FCM_SERVICE_ACCOUNT_JSON",
    "APNS_KEY_P8",
    "VAPID_PRIVATE_KEY",
    "DOCLING_WORKER_TOKEN",
  ];
  for (const name of ["api", "worker"] as const) {
    const environment = services[name]?.environment ?? {};
    if (environment.BETTER_AUTH_SECRET !== runtimeEnv.CHARTWARDEN_BETTER_AUTH_SECRET) {
      fail(`${name} is not using the task-generated Better Auth signing secret`);
    }
    if (
      environment.M24_CREDENTIAL_ENCRYPTION_KEY !== runtimeEnv.M24_CREDENTIAL_ENCRYPTION_KEY ||
      !runtimeEnv.M24_CREDENTIAL_ENCRYPTION_KEY
    ) {
      fail(`${name} is not using the exact task-local clearinghouse credential encryption key`);
    }
    if (externalCredentials.some((key) => Boolean(environment[key]))) {
      fail(`${name} received a non-empty external integration credential in the UAT runtime`);
    }
  }
  if (services.api?.environment?.M24_LAUNCH_GATEWAY_ENABLED !== "false") {
    fail("the Oregon Medicaid launch gateway must remain disabled in Billing UAT");
  }
  const postgres = services.postgres as
    | {
        image?: string;
        environment?: Record<string, string>;
        ports?: Array<{ host_ip?: string; published?: string }>;
      }
    | undefined;
  const web = services.web as { ports?: Array<{ host_ip?: string; published?: string }> };
  if (postgres?.environment?.POSTGRES_DB !== state.database)
    fail("Compose database name differs from the task reservation");
  if (postgres?.image !== `${state.project}-postgres:dev`)
    fail("PostgreSQL image is not isolated to the task project");
  const clamav = services.clamav as { image?: string } | undefined;
  if (clamav?.image !== `${state.project}-clamav:dev`)
    fail("ClamAV image is not isolated to the task project");
  for (const service of ["postgres", "redis", "rustfs", "api", "worker", "web"] as const) {
    const ports = (services[service] as { ports?: Array<{ host_ip?: string }> }).ports ?? [];
    if (ports.length)
      fail(
        `${service} has a direct host port mapping; the launcher loopback proxy is the only host ingress`,
      );
  }
  if (web.ports?.length) fail("web must not bypass the task loopback proxy");
  return config;
}

function composeResourceNames(state: RuntimeState) {
  return {
    defaultNetwork: `${state.project}_default`,
    scanNetwork: `${state.project}_scan`,
  };
}

async function verifyOwnedResources(state: RuntimeState, allowMissing = true): Promise<void> {
  const listed = run("docker", [
    "ps",
    "-aq",
    "--filter",
    `label=com.docker.compose.project=${state.project}`,
  ]);
  if (listed.status !== 0)
    fail("Docker is unavailable; start the Docker Engine before using this runtime");
  const containerIds = listed.stdout.split(/\s+/).filter(Boolean);
  if (!containerIds.length && !allowMissing) fail("task-owned runtime containers are not present");
  for (const id of containerIds) {
    const inspect = run("docker", ["inspect", "--format", "{{json .Config.Labels}}", id]);
    if (inspect.status !== 0)
      fail("could not verify a task-owned container before operating on it");
    const labels = JSON.parse(inspect.stdout) as Record<string, string>;
    if (labels["com.docker.compose.project"] !== state.project)
      fail("container project identity mismatch");
    const service = labels["com.docker.compose.service"];
    if (!service || !SERVICES.has(service))
      fail("unrecognized container found in the task Compose project");
    const name = run("docker", ["inspect", "--format", "{{.Name}}", id]).stdout.trim();
    if (!name.startsWith(`/${state.project}-${service}-`))
      fail("container name does not match the task Compose project identity");
    if (service === "postgres") {
      const containerEnv = run("docker", ["inspect", "--format", "{{json .Config.Env}}", id]);
      const values = JSON.parse(containerEnv.stdout) as string[];
      if (!values.includes(`POSTGRES_DB=${state.database}`))
        fail("running PostgreSQL database identity differs from the task reservation");
    }
    if (service === "claimmd-interceptor") {
      const mountsResult = run("docker", ["inspect", "--format", "{{json .Mounts}}", id]);
      if (mountsResult.status !== 0) fail("could not verify interceptor state containment");
      const mounts = JSON.parse(mountsResult.stdout) as Array<{
        Type?: string;
        Source?: string;
        Destination?: string;
        RW?: boolean;
      }>;
      const expectedStateDirectory = interceptorStateDirectory(state.suffix);
      if (
        !mounts.some(
          (mount) =>
            mount.Type === "bind" &&
            mount.Source === expectedStateDirectory &&
            mount.Destination === "/task-state" &&
            mount.RW === true,
        )
      ) {
        fail("interceptor state is not mounted from its exact private task-owned directory");
      }
    }
    const networksResult = run("docker", [
      "inspect",
      "--format",
      "{{json .NetworkSettings.Networks}}",
      id,
    ]);
    if (networksResult.status !== 0) fail("could not verify container network identity");
    const attached = Object.keys(JSON.parse(networksResult.stdout) as Record<string, unknown>);
    if (
      !attached.length ||
      attached.some((name) => ![`${state.project}_default`, `${state.project}_scan`].includes(name))
    ) {
      fail("container is attached to a network outside the task-owned internal runtime");
    }
  }
  const networks = run("docker", [
    "network",
    "ls",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${state.project}`,
  ]);
  if (networks.status !== 0) fail("could not enumerate task-owned Docker networks");
  for (const id of networks.stdout.split(/\s+/).filter(Boolean)) {
    const inspect = run("docker", [
      "network",
      "inspect",
      "--format",
      '{{.Name}}|{{.Internal}}|{{index .Labels "com.docker.compose.project"}}',
      id,
    ]);
    const [name, internal, project] = inspect.stdout.trim().split("|");
    if (
      project !== state.project ||
      !name?.startsWith(`${state.project}_`) ||
      internal !== "true"
    ) {
      fail("Docker network identity or internal-egress policy mismatch");
    }
  }
  const volumes = run("docker", [
    "volume",
    "ls",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${state.project}`,
  ]);
  if (volumes.status !== 0) fail("could not enumerate task-owned Docker volumes");
  for (const name of volumes.stdout.split(/\s+/).filter(Boolean)) {
    if (!name.startsWith(`${state.project}_`))
      fail("unrecognized Docker volume found in task project");
    const inspect = run("docker", [
      "volume",
      "inspect",
      "--format",
      '{{index .Labels "com.docker.compose.project"}}',
      name,
    ]);
    if (inspect.stdout.trim() !== state.project) fail("Docker volume project identity mismatch");
  }
}

async function inspectIsolation(
  state: RuntimeState,
): Promise<{ readonly networks: string[]; readonly egressDenied: boolean }> {
  await composeConfig(state);
  await verifyOwnedResources(state);
  const names = composeResourceNames(state);
  const observed: string[] = [];
  for (const name of [names.defaultNetwork, names.scanNetwork]) {
    const result = run("docker", [
      "network",
      "inspect",
      "--format",
      '{{.Name}}|{{.Internal}}|{{index .Labels "com.docker.compose.project"}}',
      name,
    ]);
    if (result.status !== 0) continue;
    const [actualName, internal, project] = result.stdout.trim().split("|");
    if (actualName !== name || internal !== "true" || project !== state.project)
      fail("task Docker network failed internal isolation verification");
    observed.push(actualName);
  }
  if (observed.length > 0 && observed.length !== 2)
    fail("only part of the task network isolation is present");
  return { networks: observed, egressDenied: observed.length === 2 };
}

function containerIp(state: RuntimeState, service: string): string {
  const name = `${state.project}-${service}-1`;
  const result = run("docker", [
    "inspect",
    "--format",
    "{{json .Config.Labels}}|{{json .NetworkSettings.Networks}}",
    name,
  ]);
  if (result.status !== 0)
    fail(`task-owned ${service} container is unavailable for the loopback proxy`);
  const [labelsRaw, networksRaw] = result.stdout.trim().split("|");
  const labels = JSON.parse(labelsRaw ?? "{}") as Record<string, string>;
  const networks = JSON.parse(networksRaw ?? "{}") as Record<string, { IPAddress?: string }>;
  if (
    labels["com.docker.compose.project"] !== state.project ||
    labels["com.docker.compose.service"] !== service
  ) {
    fail(`loopback proxy refused an unrecognized ${service} container`);
  }
  const ip = networks[`${state.project}_default`]?.IPAddress;
  if (!ip || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip))
    fail(`task-owned ${service} has no verified internal IPv4 address`);
  return ip;
}

async function readProxyPid(state: RuntimeState): Promise<number | null> {
  try {
    const metadata = await lstat(PROXY_PID_FILE);
    if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o077) !== 0) {
      fail("loopback proxy PID record is not a private regular file");
    }
    const raw = await readFile(PROXY_PID_FILE, "utf8");
    const value = JSON.parse(raw) as { pid?: number; project?: string };
    if (!Number.isSafeInteger(value.pid) || value.project !== state.project)
      fail("loopback proxy PID record failed its task identity check");
    return value.pid as number;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function recognizedProxyCommand(pid: number, state: RuntimeState): Promise<boolean> {
  try {
    const command = await readFile(`/proc/${pid}/cmdline`, "utf8");
    return (
      command.includes(join(ROOT, "scripts/bil-uat1d/runtime.ts")) &&
      command.includes("\0proxy\0") &&
      command.includes(`\0${state.project}\0`)
    );
  } catch {
    return false;
  }
}

async function waitForLocalPort(port: number): Promise<boolean> {
  return await new Promise((resolvePromise) => {
    const socket: Socket = createConnection({ host: "127.0.0.1", port });
    const timer = setTimeout(() => {
      socket.destroy();
      resolvePromise(false);
    }, 500);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolvePromise(true);
    });
    socket.once("error", () => {
      clearTimeout(timer);
      resolvePromise(false);
    });
  });
}

async function ensureProxy(state: RuntimeState): Promise<void> {
  const existing = await readProxyPid(state);
  if (existing !== null) {
    try {
      process.kill(existing, 0);
      if (!(await recognizedProxyCommand(existing, state)))
        fail("loopback proxy PID belongs to an unrecognized process; refusing to adopt or stop it");
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      await rm(PROXY_PID_FILE);
    }
  }
  await verifyOwnedResources(state, false);
  const child = spawn(
    process.execPath,
    ["run", join(ROOT, "scripts/bil-uat1d/runtime.ts"), "proxy", state.project],
    {
      cwd: ROOT,
      env: composeProcessEnv(),
      detached: true,
      stdio: "ignore",
    },
  );
  await new Promise<void>((resolvePromise, reject) => {
    child.once("spawn", () => resolvePromise());
    child.once("error", reject);
  });
  if (!child.pid) fail("could not start the task-owned local browser ingress proxy");
  await writeFile(
    PROXY_PID_FILE,
    `${JSON.stringify({ pid: child.pid, project: state.project })}\n`,
    { mode: 0o600, flag: "wx" },
  );
  await chmod(PROXY_PID_FILE, 0o600);
  child.unref();
  const ports = [
    state.ports.api,
    state.ports.worker,
    state.ports.storage,
    state.ports.web,
    state.ports.redis,
    state.ports.postgres,
  ];
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const ready = await Promise.all(ports.map(waitForLocalPort));
    if (ready.every(Boolean)) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  await stopProxy(state);
  fail("task loopback proxy did not bind all reserved local client ports");
}

async function stopProxy(state: RuntimeState): Promise<void> {
  const pid = await readProxyPid(state);
  if (pid === null) return;
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") alive = false;
    else throw error;
  }
  if (alive) {
    if (!(await recognizedProxyCommand(pid, state)))
      fail("refusing to stop a process not identified as this task's loopback proxy");
    process.kill(pid, "SIGTERM");
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          alive = false;
          break;
        }
        throw error;
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    }
    if (alive) {
      if (!(await recognizedProxyCommand(pid, state)))
        fail("loopback proxy did not stop and its process identity changed");
      process.kill(pid, "SIGKILL");
    }
  }
  await rm(PROXY_PID_FILE);
}

async function serveProxy(state: RuntimeState, requestedProject: string): Promise<void> {
  if (requestedProject !== state.project) fail("internal loopback proxy project identity mismatch");
  await verifyOwnedResources(state, false);
  const routes = [
    { service: "api", localPort: state.ports.api, containerPort: 3000 },
    { service: "worker", localPort: state.ports.worker, containerPort: 3001 },
    { service: "rustfs", localPort: state.ports.storage, containerPort: 9000 },
    { service: "web", localPort: state.ports.web, containerPort: 5173 },
    { service: "redis", localPort: state.ports.redis, containerPort: 6379 },
    { service: "postgres", localPort: state.ports.postgres, containerPort: 5432 },
  ];
  const servers = routes.map(({ service, localPort, containerPort }) => {
    const target = containerIp(state, service);
    const server = createServer((client) => {
      const upstream = createConnection({ host: target, port: containerPort });
      client.pipe(upstream);
      upstream.pipe(client);
      client.once("error", () => upstream.destroy());
      upstream.once("error", () => client.destroy());
    });
    server.listen(localPort, "127.0.0.1");
    return server;
  });
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolvePromise, reject) => {
          if (server.listening) return resolvePromise();
          server.once("listening", () => resolvePromise());
          server.once("error", reject);
        }),
    ),
  );
  await new Promise<void>((resolvePromise) => {
    process.once("SIGTERM", () => {
      for (const server of servers) server.close();
      resolvePromise();
    });
  });
}

async function verifyDatabase(
  state: RuntimeState,
  env: Record<string, string>,
): Promise<Record<string, unknown>> {
  const query = `SELECT current_database(), current_user, r.rolbypassrls, EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid WHERE m.member=r.oid AND (g.rolname LIKE 'm23_staging%' OR g.rolname LIKE 'm23_s2q%')) FROM pg_roles r WHERE r.rolname='chartwarden_app';`;
  const result = dockerCompose(state, [
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    "postgres",
    "-d",
    state.database,
    "-At",
    "-F",
    "|",
    "-c",
    query,
  ]);
  const [database, login, bypass, stagingMembership] = result.trim().split("|");
  if (
    database !== state.database ||
    login !== "postgres" ||
    bypass !== "f" ||
    stagingMembership !== "f"
  ) {
    fail(
      "database identity, chartwarden_app NOBYPASSRLS, or restricted-role membership check failed",
    );
  }
  const appResult = run("docker", [
    "compose",
    "-p",
    state.project,
    "--env-file",
    state.envFile,
    ...COMPOSE,
    "exec",
    "-T",
    "-e",
    `PGPASSWORD=${env.CHARTWARDEN_APP_PASSWORD}`,
    "postgres",
    "psql",
    "-U",
    "chartwarden_app",
    "-d",
    state.database,
    "-At",
    "-F",
    "|",
    "-c",
    "SELECT current_database(),current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
  ]);
  if (appResult.status !== 0)
    fail("restricted chartwarden_app could not establish its own database connection");
  const [appDatabase, appLogin, appSuper, appBypass] = appResult.stdout.trim().split("|");
  if (
    appDatabase !== state.database ||
    appLogin !== "chartwarden_app" ||
    appSuper !== "f" ||
    appBypass !== "f"
  ) {
    fail(
      "actual application database connection did not use the task database and NOBYPASSRLS role",
    );
  }
  return {
    database,
    adminRole: login,
    applicationRole: appLogin,
    applicationRoleNoBypassRls: true,
    appHasNoStagingCapabilityMembership: true,
    applicationRoleConnectionVerified: true,
  };
}

async function verifyPlatformDatabase(
  state: RuntimeState,
  env: Record<string, string>,
): Promise<Record<string, unknown>> {
  const result = run("docker", [
    "compose",
    "-p",
    state.project,
    "--env-file",
    state.envFile,
    ...COMPOSE,
    "exec",
    "-T",
    "-e",
    `PGPASSWORD=${env.CHARTWARDEN_PLATFORM_PASSWORD}`,
    "postgres",
    "psql",
    "-U",
    "chartwarden_platform_login",
    "-d",
    state.database,
    "-At",
    "-F",
    "|",
    "-c",
    "SELECT current_user, r.rolbypassrls FROM pg_roles r WHERE r.rolname=current_user",
  ]);
  if (result.status !== 0) fail("restricted platform database connection is unavailable");
  const [login, bypass] = result.stdout.trim().split("|");
  if (login !== "chartwarden_platform_login" || bypass !== "t")
    fail("platform connection identity is not the dedicated platform role");
  return { login, separateFromApplicationRole: true, platformBypassRls: true };
}

function parseRuntimeEnvironment(raw: string): Map<string, string> {
  return new Map(
    raw
      .split(/\r?\n/)
      .map((entry) => {
        const separator = entry.indexOf("=");
        return separator > 0 ? [entry.slice(0, separator), entry.slice(separator + 1)] : null;
      })
      .filter((entry): entry is [string, string] => entry !== null),
  );
}

async function verifyApplicationContainerEnvironment(
  state: RuntimeState,
  env: Record<string, string>,
): Promise<Record<string, boolean>> {
  const forbiddenCredentials = [
    "MESSAGING_ENCRYPTION_KEY",
    "POSTMARK_SERVER_TOKEN",
    "POSTMARK_WEBHOOK_TOKEN",
    "TWILIO_ACCOUNT_SID",
    "TWILIO_AUTH_TOKEN",
    "FCM_SERVICE_ACCOUNT_JSON",
    "APNS_KEY_P8",
    "VAPID_PRIVATE_KEY",
    "DOCLING_WORKER_TOKEN",
    "STEDI_API_KEY",
    "CLAIM_MD_API_KEY",
    "CLEARINGHOUSE_API_KEY",
  ];
  for (const service of ["api", "worker"] as const) {
    const name = `${state.project}-${service}-1`;
    const inspected = run("docker", ["inspect", "--format", "{{json .Config.Env}}", name]);
    if (inspected.status !== 0) fail(`could not verify the task ${service} environment identity`);
    const entries = JSON.parse(inspected.stdout) as string[];
    const values = parseRuntimeEnvironment(entries.join("\n"));
    if (values.get("PROCESS_ROLE") !== service) {
      fail(`task ${service} container is not composed with the matching application process role`);
    }
    if (
      values.get("BETTER_AUTH_SECRET") !== env.CHARTWARDEN_BETTER_AUTH_SECRET ||
      values.get("M34_TENANT_KEK") !== env.CHARTWARDEN_M34_TENANT_KEK ||
      values.get("M35_PSEUDONYM_KEY_KEK") !== env.CHARTWARDEN_M35_PSEUDONYM_KEY_KEK ||
      values.get("M24_CREDENTIAL_ENCRYPTION_KEY") !== env.M24_CREDENTIAL_ENCRYPTION_KEY ||
      values.get("CLAIM_PREVIEW_INTEGRITY_KEY") !== env.CLAIM_PREVIEW_INTEGRITY_KEY ||
      (values.get("CLAIM_PREVIEW_INTEGRITY_KEY")?.length ?? 0) < 32 ||
      values.get("M35_PSEUDONYM_SEAL_SCHEME") !== "bound"
    ) {
      fail(
        `${service} did not start with task-generated authentication and platform cryptographic keys`,
      );
    }
    if (forbiddenCredentials.some((key) => Boolean(values.get(key)))) {
      fail(`${service} contains a non-empty external integration credential`);
    }
    if (
      service === "api" &&
      (values.get("M24_LAUNCH_GATEWAY_ENABLED") !== "false" ||
        values.get("CHARTWARDEN_MFA_ENFORCEMENT") !== "true")
    ) {
      fail("API UAT dispatch or MFA safety settings are not fail-closed");
    }
    for (const [key, expectedUser, expectedPassword] of [
      ["DATABASE_URL", "chartwarden_app", env.CHARTWARDEN_APP_PASSWORD],
      ["DATABASE_PLATFORM_URL", "chartwarden_platform_login", env.CHARTWARDEN_PLATFORM_PASSWORD],
      [
        "DATABASE_DESTRUCTION_URL",
        "chartwarden_destruction_login",
        env.CHARTWARDEN_DESTRUCTION_PASSWORD,
      ],
    ] as const) {
      const value = values.get(key);
      if (!value) fail(`${service} is missing its ${key} connection`);
      const parsed = new URL(value);
      if (
        parsed.protocol !== "postgres:" ||
        parsed.hostname !== "postgres" ||
        parsed.pathname !== `/${state.database}` ||
        decodeURIComponent(parsed.username) !== expectedUser ||
        decodeURIComponent(parsed.password) !== expectedPassword
      ) {
        fail(`${service} ${key} does not bind to the task database and expected restricted role`);
      }
    }
    const redisUrl = values.get("REDIS_URL");
    if (!redisUrl) fail(`${service} is missing its task Redis connection`);
    const redis = new URL(redisUrl);
    if (
      redis.protocol !== "redis:" ||
      redis.hostname !== "redis" ||
      redis.port !== "6379" ||
      decodeURIComponent(redis.password) !== env.CHARTWARDEN_REDIS_PASSWORD
    ) {
      fail(`${service} Redis connection does not bind to the task-owned authenticated service`);
    }
    if (
      values.get("OBJECT_STORE_ENDPOINT") !== "http://rustfs:9000" ||
      values.get("OBJECT_STORE_ACCESS_KEY") !== env.CHARTWARDEN_OBJECT_STORE_APP_ACCESS_KEY ||
      values.get("OBJECT_STORE_SECRET_KEY") !== env.CHARTWARDEN_OBJECT_STORE_APP_SECRET_KEY
    ) {
      fail(
        `${service} object-store configuration does not use the task-restricted RustFS identity`,
      );
    }
  }
  return {
    matchingApiAndWorkerProcessRolesVerified: true,
    taskKeysAndRestrictedConnectionsVerified: true,
    externalCredentialsAbsent: true,
  };
}

async function checkRedis(
  state: RuntimeState,
  env: Record<string, string>,
): Promise<Record<string, unknown>> {
  const output = dockerCompose(state, [
    "exec",
    "-T",
    "-e",
    `REDISCLI_AUTH=${env.CHARTWARDEN_REDIS_PASSWORD}`,
    "redis",
    "valkey-cli",
    "ping",
  ]);
  if (output.trim() !== "PONG") fail("task Redis did not answer authenticated PING");
  const info = dockerCompose(state, [
    "exec",
    "-T",
    "-e",
    `REDISCLI_AUTH=${env.CHARTWARDEN_REDIS_PASSWORD}`,
    "redis",
    "valkey-cli",
    "INFO",
    "server",
  ]);
  const runId = info.match(/^run_id:([a-f0-9]+)$/m)?.[1];
  if (!runId) fail("task Redis identity could not be read");
  return { authenticatedPing: true, runId };
}

async function checkHttp(url: string, label: string): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
  } catch {
    fail(`${label} is unreachable at the task-owned loopback endpoint`);
  }
  if (!response!.ok) fail(`${label} returned HTTP ${response!.status}`);
  const body = await response!.json().catch(() => null);
  return { status: response!.status, response: body };
}

async function probeContainerEgress(
  state: RuntimeState,
  service: "api" | "worker" | "web",
): Promise<void> {
  const script = `try { await fetch('http://192.0.2.1:9/', { signal: AbortSignal.timeout(1200) }); process.exit(1); } catch { process.exit(0); }`;
  const result = run(
    "docker",
    [
      "compose",
      "-p",
      state.project,
      "--env-file",
      state.envFile,
      ...COMPOSE,
      "exec",
      "-T",
      service,
      "bun",
      "-e",
      script,
    ],
    { env: composeProcessEnv() },
  );
  if (result.status !== 0) fail(`${service} external-egress probe did not fail closed`);
}

async function databaseQuery(state: RuntimeState, sql: string): Promise<string> {
  return dockerCompose(state, [
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    "postgres",
    "-d",
    state.database,
    "-At",
    "-F",
    "|",
    "-c",
    sql,
  ]);
}

async function verifyM2Consumer(state: RuntimeState): Promise<Record<string, unknown>> {
  const sql = `WITH tenant AS (SELECT id FROM organization WHERE slug='${UAT_ORG_SLUG}') SELECT (SELECT count(*) FROM outbox_event e JOIN tenant t ON t.id=e.organization_id WHERE e.event_type='m2.session.created' AND e.status='dispatched' AND e.created_at >= '${state.createdAt}'::timestamptz), (SELECT count(*) FROM user_active_period p JOIN tenant t ON t.id=p.organization_id WHERE p.last_session_at >= '${state.createdAt}'::timestamptz), (SELECT count(*) FROM patient_pseudonym_key k WHERE k.is_active=true);`;
  const until = Date.now() + 25_000;
  while (Date.now() < until) {
    const result = await databaseQuery(state, sql);
    const [delivered, processed, key] = result.trim().split("|").map(Number);
    if (
      delivered !== undefined &&
      processed !== undefined &&
      key !== undefined &&
      delivered > 0 &&
      processed > 0 &&
      key > 0
    ) {
      return {
        m2SessionCreatedOutboxDispatched: delivered,
        m35ActivePeriodRows: processed,
        activePseudonymKeyPresent: true,
      };
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
  fail(
    "M2 session-created outbox event did not reach the M35 pseudonym consumer within 25 seconds",
  );
}

async function observeScheduledFormRenderWorker(
  env: Record<string, string>,
  operation: () => Promise<void>,
): Promise<Record<string, unknown>> {
  const events = new QueueEvents("documents.form_render", {
    connection: {
      host: "127.0.0.1",
      port: Number(env.CHARTWARDEN_REDIS_HOST_PORT),
      password: env.CHARTWARDEN_REDIS_PASSWORD,
      maxRetriesPerRequest: null,
    },
  });
  await events.waitUntilReady();
  let settle!: (value: Record<string, unknown>) => void;
  let reject!: (error: Error) => void;
  const completed = new Promise<Record<string, unknown>>((resolvePromise, rejectPromise) => {
    settle = resolvePromise;
    reject = rejectPromise;
  });
  const listener = ({ jobId, returnvalue }: { jobId: string; returnvalue?: string }) => {
    if (!jobId.startsWith("repeat:m22-form-render-every-minute:")) return;
    let result: unknown;
    try {
      result = returnvalue ? JSON.parse(returnvalue) : null;
    } catch {
      result = null;
    }
    settle({
      queue: "documents.form_render",
      scheduledJobId: jobId,
      queueCompletionObserved: true,
      returnValue: result,
      persistedBusinessOutcome: false,
    });
  };
  events.on("completed", listener);
  const timer = setTimeout(
    () =>
      reject(
        new Error(
          "registered BullMQ form-render worker did not complete its scheduled tick within 90 seconds",
        ),
      ),
    90_000,
  );
  try {
    await operation();
    return await completed;
  } finally {
    clearTimeout(timer);
    events.off("completed", listener);
    await events.close();
  }
}

async function waitHealthy(state: RuntimeState): Promise<void> {
  const required = [
    "postgres",
    "redis",
    "rustfs",
    "rustfs-init",
    "migrate",
    "api",
    "worker",
    "claimmd-interceptor",
    "web",
    "provision-gateway",
  ];
  const healthChecked = new Set([
    "postgres",
    "redis",
    "rustfs",
    "api",
    "worker",
    "claimmd-interceptor",
    "web",
    "provision-gateway",
  ]);
  const deadline = Date.now() + 120_000;
  let lastProblem = "Compose has no containers for the task runtime";
  while (Date.now() < deadline) {
    const result = dockerCompose(state, ["ps", "--all", "--format", "json"]);
    const rows = result
      ? result
          .split("\n")
          .filter(Boolean)
          .map(
            (line) =>
              JSON.parse(line) as {
                Service?: string;
                State?: string;
                Health?: string;
                ExitCode?: number;
              },
          )
      : [];
    const byService = new Map(rows.map((row) => [row.Service, row]));
    let ready = true;
    lastProblem = "";
    for (const service of required) {
      const row = byService.get(service);
      if (!row) {
        ready = false;
        lastProblem = `required service ${service} is absent from the task Compose project`;
        break;
      }
      if (service === "rustfs-init" || service === "migrate") {
        if (row.State !== "exited" || row.ExitCode !== 0) {
          ready = false;
          lastProblem = `one-shot service ${service} has not completed successfully`;
          break;
        }
        continue;
      }
      if (row.State !== "running") {
        ready = false;
        lastProblem = `required service ${service} is not running (state=${row.State ?? "missing"})`;
        break;
      }
      if (healthChecked.has(service) && row.Health !== "healthy") {
        ready = false;
        lastProblem = `required service ${service} is not functionally healthy (health=${row.Health ?? "missing"})`;
        break;
      }
    }
    if (ready) return;
    const failed = rows.find((row) => row.State === "exited" && row.ExitCode !== 0);
    if (failed)
      fail(
        `required service ${failed.Service ?? "unknown"} exited with status ${failed.ExitCode ?? "unknown"}`,
      );
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_000));
  }
  fail(`runtime did not become healthy within 120 seconds: ${lastProblem}`);
}

async function waitHealthyWithWorkerRecovery(state: RuntimeState): Promise<void> {
  try {
    await waitHealthy(state);
    return;
  } catch (initialError) {
    const result = dockerCompose(state, ["ps", "--all", "--format", "json"]);
    const rows = result
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { Service?: string; State?: string; ExitCode?: number });
    const worker = rows.find((row) => row.Service === "worker");
    const requiredServices = ["api", "web", "claimmd-interceptor"];
    if (
      worker?.State !== "exited" ||
      worker.ExitCode !== 1 ||
      requiredServices.some(
        (service) => rows.find((row) => row.Service === service)?.State !== "running",
      )
    ) {
      throw initialError;
    }
    console.warn(
      "The task-owned worker exited during an application reconfiguration; restarting that worker once and rechecking readiness.",
    );
    dockerCompose(state, ["up", "-d", "--no-deps", "worker"], true);
    await waitHealthy(state);
  }
}

async function verifyRuntime(
  state: RuntimeState,
  requireBrowserEvidence: boolean,
): Promise<Record<string, unknown>> {
  await ensureProxy(state);
  await waitHealthy(state);
  const env = await envFor(state);
  const isolation = await inspectIsolation(state);
  if (!isolation.egressDenied)
    fail("task-owned internal Docker networks are not present for every runtime service");
  const database = await verifyDatabase(state, env);
  const redis = await checkRedis(state, env);
  const platformDatabase = await verifyPlatformDatabase(state, env);
  const applicationEnvironment = await verifyApplicationContainerEnvironment(state, env);
  const keyConfigured =
    /^kek-bil-uat1d:[A-Za-z0-9+/]{43}=?$/.test(env.CHARTWARDEN_M34_TENANT_KEK ?? "") &&
    /^m35-bil-uat1d:[A-Za-z0-9+/]{43}=?$/.test(env.CHARTWARDEN_M35_PSEUDONYM_KEY_KEK ?? "") &&
    (env.CLAIM_PREVIEW_INTEGRITY_KEY?.length ?? 0) >= 32;
  if (!keyConfigured)
    fail("task-local M34 or M35 cryptographic configuration is missing or malformed");
  const api = await checkHttp(`http://127.0.0.1:${state.ports.api}/ready`, "API readiness");
  const worker = await checkHttp(
    `http://127.0.0.1:${state.ports.worker}/ready`,
    "worker readiness",
  );
  const web = await checkHttp(`http://127.0.0.1:${state.ports.web}/`, "web application");
  for (const service of ["api", "worker", "web"] as const)
    await probeContainerEgress(state, service);
  const fictionalTenantAvailable = await hasUatTenant(state);
  if (fictionalTenantAvailable) {
    runInherit("bun", ["run", "scripts/bil-uat1d/verify-storage.ts"], {
      ...composeProcessEnv(),
      ...env,
    });
  }
  const report: Record<string, unknown> = {
    runtime: "billing-uat1d",
    optionalDocumentExtraction:
      "disabled in this Billing runtime; GHCR denied the pinned uv build source and document extraction is outside this lot",
    project: state.project,
    hostEndpoints: {
      api: `http://127.0.0.1:${state.ports.api}`,
      worker: `http://127.0.0.1:${state.ports.worker}`,
      web: `http://127.0.0.1:${state.ports.web}`,
      storage: `http://127.0.0.1:${state.ports.storage}`,
    },
    database,
    migrations: "repository migration runner completed before API/worker startup",
    redis,
    platformDatabase,
    applicationEnvironment,
    cryptographicDependencies: { taskLocalM34TenantKek: true, taskLocalM35PseudonymKek: true },
    storage: fictionalTenantAvailable
      ? "protected write/read, server-side encryption, and anonymous refusal passed through the ChartWarden S3 adapter"
      : "RustFS application policy provisioned; run seed before functional tenant-scoped storage verification",
    apiReady: api.status === 200,
    workerReady: worker.status === 200,
    webReady: web.status === 200,
    isolation,
    loopbackIngress:
      "six fixed 127.0.0.1 TCP forwards to verified task-container IPs; no container port is directly published",
    appWorkerWebEgressProbe:
      "denied on reserved TEST-NET endpoint; all attached networks verified internal",
    fictionalTenantAvailable,
    browserQualificationReady: await credentialsAvailable(state),
  };
  if (requireBrowserEvidence) report.m2SessionConsumer = await verifyM2Consumer(state);
  return report;
}

async function hasUatTenant(state: RuntimeState): Promise<boolean> {
  const result = await databaseQuery(
    state,
    `SELECT count(*) FROM organization WHERE slug='${UAT_ORG_SLUG}'`,
  );
  return Number(result.trim()) === 1;
}

async function credentialsAvailable(state: RuntimeState): Promise<boolean> {
  const target = await lstat(state.credentialsFile).catch(() => null);
  return !!target && target.isFile() && !target.isSymbolicLink() && (target.mode & 0o077) === 0;
}

async function runSeed(state: RuntimeState): Promise<void> {
  await verifyOwnedResources(state);
  const env = await envFor(state);
  await verifyDatabase(state, env);
  const existing = await hasUatTenant(state);
  if (existing)
    fail("the UAT fixture already exists; refusing a destructive reseed; use a fresh task runtime");
  runInherit("bun", ["run", "scripts/db/seed.ts"], {
    ...composeProcessEnv(),
    ...env,
    NODE_ENV: "development",
    CHARTWARDEN_BIL_UAT_FIXTURE: "1",
    CHARTWARDEN_BIL_UAT_DATABASE_NAME: state.database,
    CHARTWARDEN_SEED_CREDENTIALS_FILE: state.credentialsFile,
    M34_TENANT_KEK: env.CHARTWARDEN_M34_TENANT_KEK,
    DATABASE_ADMIN_URL: env.DATABASE_ADMIN_URL,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL,
  });
  // The base seed creates the fictional tenant using the supported disposable initialization
  // contract. Provision its M22-owned tenant bucket before any M5/M6 operation can request a
  // rendered document; otherwise the real renderer fails closed on the first protected object PUT.
  await verifyRuntime(state, false);
}

async function runDomainFixture(
  state: RuntimeState,
  command: "seed-domain" | "verify-domain",
): Promise<void> {
  await verifyOwnedResources(state);
  const env = await envFor(state);
  await verifyDatabase(state, env);
  if (command === "seed-domain") await loadPinnedIcd10cmCatalog(state, env);
  const appUrl = new URL(
    `postgres://chartwarden_app:${encodeURIComponent(env.CHARTWARDEN_APP_PASSWORD ?? "")}@127.0.0.1:${state.ports.postgres}/${state.database}`,
  );
  const platformUrl = new URL(
    `postgres://chartwarden_platform_login:${encodeURIComponent(env.CHARTWARDEN_PLATFORM_PASSWORD ?? "")}@127.0.0.1:${state.ports.postgres}/${state.database}`,
  );
  if (!env.CHARTWARDEN_APP_PASSWORD)
    fail("task-owned application database credential is unavailable");
  if (!env.CHARTWARDEN_PLATFORM_PASSWORD)
    fail("task-owned platform database credential is unavailable");
  runInherit("bun", ["run", "scripts/bil-uat1d/domain-fixture.ts", command], {
    ...composeProcessEnv(),
    ...env,
    DATABASE_URL: appUrl.toString(),
    DATABASE_PLATFORM_URL: platformUrl.toString(),
    DATABASE_ADMIN_URL: env.DATABASE_ADMIN_URL,
    CHARTWARDEN_BIL_UAT_FIXTURE: "1",
    CHARTWARDEN_BIL_UAT_DATABASE_NAME: state.database,
    CHARTWARDEN_BIL_UAT_PROJECT: state.project,
    CHARTWARDEN_BIL_UAT_REFERENCE_DATE: env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE,
    M34_TENANT_KEK: env.CHARTWARDEN_M34_TENANT_KEK,
  });
}

async function loadPinnedIcd10cmCatalog(
  state: RuntimeState,
  env: Record<string, string>,
): Promise<void> {
  const cache = join(ROOT, ".cache", "terminology", "icd10cm");
  const cacheStat = await lstat(cache).catch(() => null);
  if (!cacheStat?.isDirectory() || cacheStat.isSymbolicLink()) {
    fail(
      "the pinned CMS ICD-10-CM release cache is unavailable; run the verified catalog acquisition first",
    );
  }
  const cachePath = await realpath(cache);
  if (dirname(cachePath) !== join(ROOT, ".cache", "terminology")) {
    fail("the ICD-10-CM source cache is outside the task-owned repository cache");
  }
  const releases = [
    "icd10cm-code-descriptions-2026.zip",
    "icd10cm-table-and-index-2026.zip",
    "icd10cm-code-descriptions-2027.zip",
    "icd10cm-table-and-index-2027.zip",
  ];
  for (const release of releases) {
    const file = join(cachePath, release);
    const fileStat = await lstat(file).catch(() => null);
    if (!fileStat?.isFile() || fileStat.isSymbolicLink()) {
      fail(`the pinned ICD-10-CM release file ${release} is missing or not a regular file`);
    }
  }
  runInherit("bun", ["run", "scripts/db/load-icd10cm.ts", "--", "--source", cachePath], {
    ...composeProcessEnv(),
    ...env,
    NODE_ENV: "development",
    CHARTWARDEN_BIL_UAT_FIXTURE: "1",
    CHARTWARDEN_BIL_UAT_DATABASE_NAME: state.database,
    DATABASE_ADMIN_URL: env.DATABASE_ADMIN_URL,
  });
}

async function runTransportFixture(
  state: RuntimeState,
  command: "seed-transport" | "verify-transport",
): Promise<void> {
  await verifyOwnedResources(state);
  const env = await envFor(state);
  await verifyDatabase(state, env);
  const domainFile = `${state.credentialsFile}.domain.json`;
  const fileStat = await lstat(domainFile).catch(() => null);
  if (!fileStat?.isFile() || fileStat.isSymbolicLink() || (fileStat.mode & 0o077) !== 0) {
    fail("run the domain fixture first; its private task-owned identity binding is unavailable");
  }
  let identity: { organizationId?: unknown };
  try {
    identity = JSON.parse(await readFile(domainFile, "utf8")) as { organizationId?: unknown };
  } catch {
    fail("the private domain fixture identity is malformed");
  }
  if (
    typeof identity.organizationId !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(identity.organizationId)
  ) {
    fail("the domain fixture did not bind an exact fictional organization");
  }
  if (command === "seed-transport") {
    const current = await readFile(state.envFile, "utf8");
    const parsed = parseEnv(current);
    const referenceDate = parsed.CHARTWARDEN_BIL_UAT_REFERENCE_DATE ?? "";
    const referenceMs = Date.parse(`${referenceDate}T00:00:00.000Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(referenceDate) ||
      !Number.isFinite(referenceMs) ||
      new Date(referenceMs).toISOString().slice(0, 10) !== referenceDate
    ) {
      fail("offline NOE transport requires the exact task-owned fixture reference date");
    }
    const previousOperationDate = parsed.CHARTWARDEN_BIL_UAT_OPERATION_DATE ?? referenceDate;
    const previousOperationMs = Date.parse(`${previousOperationDate}T00:00:00.000Z`);
    const observedDate = new Date().toISOString().slice(0, 10);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(previousOperationDate) ||
      !Number.isFinite(previousOperationMs) ||
      new Date(previousOperationMs).toISOString().slice(0, 10) !== previousOperationDate ||
      previousOperationDate > observedDate
    ) {
      fail("offline transport refuses an invalid or future task-local operation date");
    }
    // M6 admission activation must run on the same date as the fictional election period. Keep
    // this setup-only clock at the reference date; after clinical preparation completes, the
    // operator advances it monotonically to day five before any transport request is made.
    if (previousOperationMs !== referenceMs) {
      fail("seed-transport requires a fresh fixture clock at the pinned election reference date");
    }
    parsed.CHARTWARDEN_BIL_UAT_OPERATION_DATE = referenceDate;
    parsed.CHARTWARDEN_BIL_UAT_ORG_ID = identity.organizationId;
    parsed.CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD = "1";
    await writeFile(
      state.envFile,
      `${Object.entries(parsed)
        .map(([key, value]) => `${key}=${value}`)
        .join("\n")}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await chmod(state.envFile, 0o600);
    dockerCompose(state, ["up", "-d", "--no-deps", "api", "worker", "claimmd-interceptor"], true);
    await waitHealthy(state);
  } else if (
    env.CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD !== "1" ||
    env.CHARTWARDEN_BIL_UAT_ORG_ID !== identity.organizationId
  ) {
    fail("offline transport runtime is not bound to the current task-owned domain fixture");
  }
  dockerCompose(
    state,
    ["exec", "-T", "api", "bun", "run", "scripts/bil-uat1d/transport-fixture.ts", command],
    true,
  );
  if (command === "seed-transport") {
    // Persisted account and route facts let the server derive the offline capability. Recompose
    // API and worker after provisioning so M6 receives the pinned fixture clock.
    await stopProxy(state);
    dockerCompose(state, ["restart", "api", "worker"], true);
    await waitHealthy(state);
    await verifyRuntime(state, false);
  }
}

async function advanceOfflineClock(targetDate: string): Promise<void> {
  const state = await loadState();
  await verifyOwnedResources(state, false);
  const env = await envFor(state);
  await verifyDatabase(state, env);
  const domainFile = `${state.credentialsFile}.domain.json`;
  const identity = JSON.parse(await readFile(domainFile, "utf8")) as {
    organizationId?: unknown;
  };
  const referenceDate = env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE;
  const currentDate = env.CHARTWARDEN_BIL_UAT_OPERATION_DATE;
  const parseDate = (value: string): number | null => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const parsed = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
      ? parsed
      : null;
  };
  const reference = referenceDate ? parseDate(referenceDate) : null;
  const current = currentDate ? parseDate(currentDate) : null;
  const target = parseDate(targetDate);
  const observedToday = new Date().toISOString().slice(0, 10);
  const observed = parseDate(observedToday);
  if (
    typeof identity.organizationId !== "string" ||
    (env.CHARTWARDEN_BIL_UAT_ORG_ID &&
      identity.organizationId !== env.CHARTWARDEN_BIL_UAT_ORG_ID) ||
    reference === null ||
    current === null ||
    target === null ||
    observed === null ||
    target < reference ||
    target < current ||
    target > observed
  ) {
    fail(
      "offline clock target is invalid, non-monotonic, or outside the current task-owned fixture",
    );
  }
  if (target === current) {
    console.log(`Isolated offline clock is already at ${targetDate}.`);
    return;
  }
  const offlineTransportEnabled = env.CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD === "1";
  if (offlineTransportEnabled) {
    const observed = dockerCompose(state, [
      "exec",
      "-T",
      "api",
      "bun",
      "-e",
      'const r=await fetch("http://claimmd-interceptor:4017/__health");if(!r.ok)throw new Error("interceptor health unavailable");const x=await r.json();console.log(JSON.stringify(x.transactionCounts));',
    ]);
    const counts = JSON.parse(observed) as Record<string, unknown>;
    const uploadCount = Number(counts.upload ?? 0);
    const noticeUploadCount = Number(counts.noeReceipts ?? 0);
    const claimUploadCount = Number(counts.institutional837iReceipts ?? 0);
    const rejectedCount = Number(counts.rejected ?? 0);
    if (uploadCount !== noticeUploadCount || claimUploadCount !== 0 || rejectedCount !== 0) {
      fail(
        "offline clock may advance only after successful NOE-only uploads; institutional, refused, or unclassified transport is not allowed",
      );
    }
  }
  const content = parseEnv(await readFile(state.envFile, "utf8"));
  content.CHARTWARDEN_BIL_UAT_OPERATION_DATE = targetDate;
  await writeFile(
    state.envFile,
    `${Object.entries(content)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  await chmod(state.envFile, 0o600);
  await stopProxy(state);
  dockerCompose(
    state,
    [
      "up",
      "-d",
      "--no-deps",
      "api",
      "worker",
      ...(offlineTransportEnabled ? ["claimmd-interceptor"] : []),
    ],
    true,
  );
  await waitHealthyWithWorkerRecovery(state);
  await verifyRuntime(state, false);
  console.log(`Isolated offline clock advanced to ${targetDate}.`);
}

async function launchBrowserJourney(state: RuntimeState): Promise<Record<string, unknown>> {
  const env = await envFor(state);
  const privateOutputDir = await privatePasskeyDirectory(state);
  if (!(await credentialsAvailable(state)))
    fail("run `bun run billing:uat1d -- seed` before the browser journey");
  runInherit("bun", ["run", "scripts/bil-uat1d/provision-browser-actor.ts"], {
    ...process.env,
    ...env,
    NODE_ENV: "development",
    CHARTWARDEN_BIL_UAT_FIXTURE: "1",
    CHARTWARDEN_BIL_UAT_DATABASE_NAME: state.database,
    CHARTWARDEN_SEED_CREDENTIALS_FILE: state.credentialsFile,
    DATABASE_ADMIN_URL: env.DATABASE_ADMIN_URL,
  });
  const browserCredentials = await readFile(state.credentialsFile, "utf8");
  const browserEmail = latestBillingUatOperatorEmail(browserCredentials);
  if (!browserEmail)
    fail("new browser actor credentials were not safely written to the private fixture file");
  const browserPath = process.env.CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH?.trim();
  let resolvedBrowserPath: string | undefined;
  if (browserPath) {
    resolvedBrowserPath = await realpath(browserPath).catch(() => undefined);
    const binary = resolvedBrowserPath ? await stat(resolvedBrowserPath).catch(() => null) : null;
    if (!binary?.isFile())
      fail("selected Playwright browser path does not resolve to a regular file");
  }
  const worker = await observeScheduledFormRenderWorker(env, async () => {
    const result = run(
      "bunx",
      [
        "playwright",
        "test",
        "--config=e2e/playwright.config.ts",
        "--project=chromium",
        "e2e/specs/billing.spec.ts",
        "--grep",
        "portable UAT",
      ],
      {
        cwd: ROOT,
        env: {
          ...composeProcessEnv(),
          CHARTWARDEN_BIL_UAT_FIXTURE: "1",
          CHARTWARDEN_E2E_CREDENTIALS_FILE: state.credentialsFile,
          CHARTWARDEN_E2E_BILLING_UAT_EMAIL: browserEmail,
          CHARTWARDEN_E2E_ORG_NAME: "Juniper Valley Hospice UAT",
          CHARTWARDEN_E2E_PRIVATE_OUTPUT_DIR: privateOutputDir,
          E2E_BASE_URL: `http://localhost:${state.ports.web}`,
          ...(resolvedBrowserPath
            ? { CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH: resolvedBrowserPath }
            : {}),
        },
      },
    );
    if (result.stdout) console.log(result.stdout.trim());
    if (result.stderr) console.error(result.stderr.trim());
    if (result.status !== 0) fail(`Billing UAT browser journey failed (exit ${result.status})`);
  });
  return { browserJourney: "passed", registeredBullMqWorkerReadiness: worker };
}

async function completeDomainJourney(state: RuntimeState): Promise<void> {
  await verifyOwnedResources(state);
  const privateOutputDir = await privatePasskeyDirectory(state);
  if (!(await credentialsAvailable(state)))
    fail("run `bun run billing:uat1d -- seed` before the clinical route qualification");
  const domainFile = `${state.credentialsFile}.domain.json`;
  const domainStat = await lstat(domainFile).catch(() => null);
  if (!domainStat?.isFile() || domainStat.isSymbolicLink() || (domainStat.mode & 0o077) !== 0) {
    fail("run `seed-domain` first; its private domain identity file is unavailable or unsafe");
  }
  const env = await envFor(state);
  await verifyDatabase(state, env);
  const domainIdentity = JSON.parse(await readFile(domainFile, "utf8")) as {
    organizationId?: unknown;
  };
  // M6 records the election addendum's effective date from its server-composed clock. The
  // clinical workflow must therefore run only after `seed-transport` has bound the API to this
  // exact fixture's isolated operation clock. Running it earlier would use wall time and leave
  // durable clinical facts that contradict the pinned election date; never repair those facts
  // with direct SQL or an operator-supplied timestamp.
  if (
    env.CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD !== "1" ||
    typeof domainIdentity.organizationId !== "string" ||
    env.CHARTWARDEN_BIL_UAT_ORG_ID !== domainIdentity.organizationId ||
    env.CHARTWARDEN_BIL_UAT_OPERATION_DATE !== env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE
  ) {
    fail(
      "clinical preparation requires the task-bound offline clock; run `seed-transport` after `seed-domain`, then retry against a fresh fixture",
    );
  }
  const privateCredentials = await readFile(state.credentialsFile, "utf8");
  const billingEmail = latestBillingUatOperatorEmail(privateCredentials);
  if (!billingEmail) fail("task-local billing-only browser credentials are unavailable");
  const browserPath = process.env.CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH?.trim();
  let resolvedBrowserPath: string | undefined;
  if (browserPath) {
    resolvedBrowserPath = await realpath(browserPath).catch(() => undefined);
    const binary = resolvedBrowserPath ? await stat(resolvedBrowserPath).catch(() => null) : null;
    if (!binary?.isFile())
      fail("selected Playwright browser path does not resolve to a regular file");
  }
  const result = run(
    "bunx",
    [
      "playwright",
      "test",
      "--config=e2e/playwright.config.ts",
      "--project=chromium",
      "e2e/specs/billing-uat1e-domain.spec.ts",
    ],
    {
      cwd: ROOT,
      env: {
        ...composeProcessEnv(),
        CHARTWARDEN_E2E_BILLING_UAT: "1",
        CHARTWARDEN_BIL_UAT_FIXTURE: "1",
        CHARTWARDEN_BIL_UAT_DOMAIN_FILE: domainFile,
        CHARTWARDEN_E2E_CREDENTIALS_FILE: state.credentialsFile,
        CHARTWARDEN_E2E_BILLING_UAT_EMAIL: billingEmail,
        CHARTWARDEN_E2E_ORG_NAME: "Juniper Valley Hospice UAT",
        CHARTWARDEN_E2E_PRIVATE_OUTPUT_DIR: privateOutputDir,
        E2E_BASE_URL: `http://localhost:${state.ports.web}`,
        ...(resolvedBrowserPath
          ? { CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH: resolvedBrowserPath }
          : {}),
      },
    },
  );
  if (result.stdout) console.log(result.stdout.trim());
  if (result.stderr) console.error(result.stderr.trim());
  if (result.status !== 0)
    fail(`authenticated M6 clinical fixture journey failed (exit ${result.status})`);
  console.log("Authenticated intake, physician, billing-refusal, and RN M6 route journey passed.");
  await runDomainFixture(state, "verify-domain");
}

async function launchNoeClaimQualification(
  state: RuntimeState,
  includeClaimPhase = true,
): Promise<Record<string, unknown>> {
  await verifyOwnedResources(state, false);
  const env = await envFor(state);
  await verifyDatabase(state, env);
  const domainFile = `${state.credentialsFile}.domain.json`;
  const domainStat = await lstat(domainFile).catch(() => null);
  if (!domainStat?.isFile() || domainStat.isSymbolicLink() || (domainStat.mode & 0o077) !== 0) {
    fail("run the domain fixture first; its private task-owned identity binding is unavailable");
  }
  const domain = JSON.parse(await readFile(domainFile, "utf8")) as {
    organizationId?: unknown;
  };
  if (
    typeof domain.organizationId !== "string" ||
    domain.organizationId !== env.CHARTWARDEN_BIL_UAT_ORG_ID ||
    env.CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD !== "1" ||
    !env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE ||
    !env.CHARTWARDEN_BIL_UAT_OPERATION_DATE
  ) {
    fail("offline execution is not bound to the current task-owned fixture");
  }
  const referenceMs = Date.parse(`${env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE}T00:00:00.000Z`);
  const operationMs = Date.parse(`${env.CHARTWARDEN_BIL_UAT_OPERATION_DATE}T00:00:00.000Z`);
  if (
    !Number.isFinite(referenceMs) ||
    !Number.isFinite(operationMs) ||
    env.CHARTWARDEN_BIL_UAT_OPERATION_DATE < env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE
  ) {
    fail("offline execution clock is inconsistent with the pinned election date");
  }
  const timelyNoeDate = new Date(referenceMs + 5 * 86_400_000).toISOString().slice(0, 10);
  const validationDate = new Date(referenceMs + 6 * 86_400_000).toISOString().slice(0, 10);
  const hostObservedDate = new Date().toISOString().slice(0, 10);
  if (env.CHARTWARDEN_BIL_UAT_OPERATION_DATE > hostObservedDate) {
    fail("offline execution date cannot be later than the observed validation date");
  }
  if (env.CHARTWARDEN_BIL_UAT_OPERATION_DATE < timelyNoeDate) {
    fail("seed-transport must pin the isolated response clock to the NOE's fifth calendar day");
  }
  if (!(await credentialsAvailable(state))) fail("run the base Billing UAT seed first");
  const privateOutputDir = await privatePasskeyDirectory(state);
  const selectedBrowser = process.env.CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH?.trim();
  let browserPath: string | undefined;
  if (selectedBrowser) {
    browserPath = await realpath(selectedBrowser).catch(() => undefined);
    const binary = browserPath ? await stat(browserPath).catch(() => null) : null;
    if (!binary?.isFile())
      fail("selected Playwright browser path does not resolve to a regular file");
  }
  const launchPhase = async (phase: "notice" | "claim" | "readback") => {
    // Each phase is an independent fresh authenticated session. Give it its own fictional
    // billing-only actor so the persisted WebAuthn counter belongs to exactly one browser
    // authenticator; never reset or weaken M2 replay protection between phases.
    runInherit("bun", ["run", "scripts/bil-uat1d/provision-browser-actor.ts"], {
      ...process.env,
      ...env,
      NODE_ENV: "development",
      CHARTWARDEN_BIL_UAT_FIXTURE: "1",
      CHARTWARDEN_BIL_UAT_DATABASE_NAME: state.database,
      CHARTWARDEN_BIL_UAT_DOMAIN_FILE: domainFile,
      CHARTWARDEN_SEED_CREDENTIALS_FILE: state.credentialsFile,
      DATABASE_ADMIN_URL: env.DATABASE_ADMIN_URL,
    });
    const credentials = await readFile(state.credentialsFile, "utf8");
    const billingEmail = latestBillingUatOperatorEmail(credentials);
    if (!billingEmail)
      fail("task-local Billing UAT browser actor credentials were not provisioned");
    const result = run(
      "bunx",
      [
        "playwright",
        "test",
        "--config=e2e/playwright.config.ts",
        "--project=chromium",
        "e2e/specs/billing-uat1f2-noe-claim.spec.ts",
        "--grep",
        phase === "notice"
          ? "operational NOE acknowledgment"
          : phase === "claim"
            ? "post-window institutional claim validation"
            : "fresh authenticated session",
      ],
      {
        cwd: ROOT,
        env: {
          ...composeProcessEnv(),
          CHARTWARDEN_E2E_BILLING_UAT: "1",
          CHARTWARDEN_BIL_UAT_FIXTURE: "1",
          CHARTWARDEN_BIL_UAT_DOMAIN_FILE: domainFile,
          CHARTWARDEN_E2E_CREDENTIALS_FILE: state.credentialsFile,
          CHARTWARDEN_E2E_BILLING_UAT_EMAIL: billingEmail,
          CHARTWARDEN_E2E_ORG_NAME: "Juniper Valley Hospice UAT",
          CHARTWARDEN_E2E_PRIVATE_OUTPUT_DIR: privateOutputDir,
          CHARTWARDEN_E2E_REDIS_PORT: String(state.ports.redis),
          CHARTWARDEN_E2E_REDIS_PASSWORD: env.CHARTWARDEN_REDIS_PASSWORD,
          CHARTWARDEN_BIL_UAT_REFERENCE_DATE: env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE,
          CHARTWARDEN_BIL_UAT_OPERATION_DATE: env.CHARTWARDEN_BIL_UAT_OPERATION_DATE,
          CHARTWARDEN_BIL_UAT_TIMELY_NOE_DATE: timelyNoeDate,
          E2E_BASE_URL: `http://localhost:${state.ports.web}`,
          ...(browserPath ? { CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH: browserPath } : {}),
        },
      },
    );
    if (result.stdout) console.log(result.stdout.trim());
    if (result.stderr) console.error(result.stderr.trim());
    if (result.status !== 0) fail(`Billing UAT NOE/claim ${phase} qualification failed`);
  };
  const waitForAnonymousAuthWindow = async () => {
    // M2 deliberately shares its anonymous passkey rate limit across loopback clients. Each
    // phase is a fresh browser session; keep the real limit intact and let its one-minute window
    // expire between independently authenticated phases.
    console.log("Waiting for the M2 anonymous passkey rate window before the next fresh session.");
    await new Promise((resolve) => setTimeout(resolve, 65_000));
  };
  const readInterceptor = () => {
    const output = dockerCompose(state, [
      "exec",
      "-T",
      "api",
      "bun",
      "-e",
      'const r=await fetch("http://claimmd-interceptor:4017/__health");if(!r.ok)throw new Error("interceptor health unavailable");const x=await r.json();console.log(JSON.stringify({status:x.status,transactionCounts:x.transactionCounts}));',
    ]);
    return JSON.parse(output) as {
      status?: unknown;
      transactionCounts?: Record<string, unknown>;
    };
  };
  const interceptorBeforeNotice = readInterceptor();
  if (interceptorBeforeNotice.status !== "ready")
    fail("local Claim.MD interceptor was not ready before NOE processing");
  await waitForAnonymousAuthWindow();
  await launchPhase("notice");
  const evidencePaths = {
    notice: join(privateOutputDir, "uat1f2-noe-evidence.json"),
    claim: join(privateOutputDir, "uat1f2-evidence.json"),
  };
  const noticeEvidenceStat = await lstat(evidencePaths.notice).catch(() => null);
  if (
    !noticeEvidenceStat?.isFile() ||
    noticeEvidenceStat.isSymbolicLink() ||
    (noticeEvidenceStat.mode & 0o077) !== 0
  ) {
    fail("sanitized NOE evidence was not written to task-private storage");
  }
  const noticeEvidence = JSON.parse(await readFile(evidencePaths.notice, "utf8")) as {
    initialState?: unknown;
    dispatchRequestedThisPhase?: unknown;
    finalState?: unknown;
    syntheticAcknowledgment?: unknown;
    persistedAcknowledgmentCount?: unknown;
    protectedArtifactPersisted?: unknown;
    protectedReceiptPersisted?: unknown;
  };
  if (
    typeof noticeEvidence.dispatchRequestedThisPhase !== "boolean" ||
    noticeEvidence.finalState !== "ack_accepted" ||
    noticeEvidence.syntheticAcknowledgment !== true ||
    noticeEvidence.persistedAcknowledgmentCount !== 2 ||
    noticeEvidence.protectedArtifactPersisted !== true ||
    noticeEvidence.protectedReceiptPersisted !== true
  ) {
    fail("durable synthetic NOE acknowledgment evidence was incomplete");
  }
  const noticeInterceptor = readInterceptor();
  if (noticeInterceptor.status !== "ready")
    fail("local Claim.MD interceptor was not ready after NOE processing");
  const beforeNoticeCounts = interceptorBeforeNotice.transactionCounts ?? {};
  const afterNoticeCounts = noticeInterceptor.transactionCounts ?? {};
  const noticeUploadDelta =
    Number(afterNoticeCounts.upload ?? 0) - Number(beforeNoticeCounts.upload ?? 0);
  const noticeReceiptDelta =
    Number(afterNoticeCounts.noeReceipts ?? 0) - Number(beforeNoticeCounts.noeReceipts ?? 0);
  const expectedNoticeRequests = noticeEvidence.dispatchRequestedThisPhase ? 1 : 0;
  if (
    noticeUploadDelta !== expectedNoticeRequests ||
    noticeReceiptDelta !== expectedNoticeRequests
  ) {
    fail("NOE adapter HTTP count did not match the durable notice state transition");
  }
  if (!includeClaimPhase) {
    const privateNoticeEvidenceStat = await lstat(evidencePaths.notice).catch(() => null);
    if (
      !privateNoticeEvidenceStat?.isFile() ||
      privateNoticeEvidenceStat.isSymbolicLink() ||
      (privateNoticeEvidenceStat.mode & 0o077) !== 0
    ) {
      fail("sanitized NOE-only evidence was not written to task-private storage");
    }
    const counts = afterNoticeCounts;
    if (
      Number(counts.upload ?? 0) !== Number(counts.noeReceipts ?? 0) ||
      Number(counts.institutional837iReceipts ?? 0) !== 0
    ) {
      fail("the pre-claim clinical phase must contain only its authorized NOE upload");
    }
    return {
      phase: "NOE-only prerequisite",
      finalState: "ack_accepted",
      syntheticAcknowledgments: 2,
      protectedNoticeEvidence: "persisted and read back by the browser phase",
      interceptedReadOnlyRequests:
        Number(counts.eligdata ?? 0) +
        Number(counts.response ?? 0) +
        Number(counts.uploadlist ?? 0),
      interceptedOperationalNoeRequests: Number(counts.noeReceipts ?? 0),
      interceptedInstitutional837iRequests: Number(counts.institutional837iReceipts ?? 0),
      persistedClaimCount: 0,
    };
  }
  await waitForAnonymousAuthWindow();
  await launchPhase("claim");
  const beforeRestart = readInterceptor();
  if (beforeRestart.status !== "ready")
    fail("local Claim.MD interceptor was not ready after NOE processing");
  const counts = beforeRestart.transactionCounts ?? {};
  if (
    Number(counts.upload ?? 0) !== Number(afterNoticeCounts.upload ?? 0) ||
    Number(counts.noeReceipts ?? 0) !== Number(afterNoticeCounts.noeReceipts ?? 0)
  ) {
    fail("claim assembly or validation caused an unauthorized outbound Claim.MD upload");
  }
  if (Number(counts.upload) - Number(counts.noeReceipts) !== 0) {
    fail("the isolated runtime attempted an unqualified non-NOE upload");
  }
  const customerEvidence: Record<string, unknown> = {};
  for (const [kind, evidencePath] of Object.entries(evidencePaths)) {
    const evidenceStat = await lstat(evidencePath).catch(() => null);
    if (
      !evidenceStat?.isFile() ||
      evidenceStat.isSymbolicLink() ||
      (evidenceStat.mode & 0o077) !== 0
    ) {
      fail(`sanitized ${kind} evidence was not written to task-private storage`);
    }
    customerEvidence[kind] = JSON.parse(await readFile(evidencePath, "utf8"));
  }
  await waitForAnonymousAuthWindow();
  await restartApplication(state);
  await launchPhase("readback");
  return {
    interceptedReadOnlyContractRequests:
      Number(counts.eligdata ?? 0) + Number(counts.response ?? 0) + Number(counts.uploadlist ?? 0),
    interceptedOperationalNoeRequests: counts.noeReceipts,
    interceptedOperationalNoeRequestsThisQualification: noticeUploadDelta,
    operationalNoeAlreadyAcceptedAtQualificationStart:
      noticeEvidence.initialState === "ack_accepted",
    interceptedInstitutional837iRequests: Number(counts.upload) - Number(counts.noeReceipts),
    persistedNoticeAndClaimEvidence: customerEvidence,
    fixtureTimeline: {
      electionEffectiveDate: env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE,
      syntheticNoeResponseDate: timelyNoeDate,
      validationDate,
    },
    ackPullQueueExecutions: 2,
    freshAuthenticatedReadback: "passed",
    apiWorkerRestart: "passed",
  };
}

async function launchCustomerClaimQualification(
  state: RuntimeState,
): Promise<Record<string, unknown>> {
  await verifyOwnedResources(state, false);
  let env = await envFor(state);
  await verifyDatabase(state, env);
  const domainFile = `${state.credentialsFile}.domain.json`;
  const domainStat = await lstat(domainFile).catch(() => null);
  if (!domainStat?.isFile() || domainStat.isSymbolicLink() || (domainStat.mode & 0o077) !== 0) {
    fail("run the supported domain fixture before customer claim qualification");
  }
  const domain = JSON.parse(await readFile(domainFile, "utf8")) as {
    organizationId?: unknown;
    referenceDate?: unknown;
  };
  if (
    typeof domain.organizationId !== "string" ||
    domain.organizationId !== env.CHARTWARDEN_BIL_UAT_ORG_ID ||
    typeof domain.referenceDate !== "string" ||
    env.CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD !== "1"
  ) {
    fail("domain fixture and offline transport are not bound to this task-owned runtime");
  }
  const serviceFrom = domain.referenceDate;
  const referenceMs = Date.parse(`${serviceFrom}T00:00:00.000Z`);
  const serviceTo = new Date(referenceMs + 27 * 86_400_000).toISOString().slice(0, 10);
  const operationDate = new Date(referenceMs + 28 * 86_400_000).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  if (!Number.isFinite(referenceMs) || operationDate > today) {
    fail("completed RHC service period cannot yet be qualified against the server date");
  }
  const timelyNoeDate = new Date(referenceMs + 5 * 86_400_000).toISOString().slice(0, 10);
  if ((env.CHARTWARDEN_BIL_UAT_OPERATION_DATE ?? "") < timelyNoeDate) {
    await advanceOfflineClock(timelyNoeDate);
    env = await envFor(state);
  }

  const before = dockerCompose(state, [
    "exec",
    "-T",
    "api",
    "bun",
    "-e",
    'const r=await fetch("http://claimmd-interceptor:4017/__health");if(!r.ok)throw new Error("interceptor health unavailable");console.log(JSON.stringify(await r.json()));',
  ]);
  const beforeHealth = JSON.parse(before) as {
    status?: unknown;
    transactionCounts?: Record<string, unknown>;
  };
  const beforeCounts = beforeHealth.transactionCounts ?? {};
  if (
    beforeHealth.status !== "ready" ||
    Number(beforeCounts.upload ?? 0) !== Number(beforeCounts.noeReceipts ?? 0) ||
    Number(beforeCounts.institutional837iReceipts ?? 0) !== 0 ||
    Number(beforeCounts.rejected ?? 0) !== 0
  ) {
    fail("customer claim qualification requires a clean intercepted-transport history");
  }

  // This runs the already-qualified supported NOE browser/API workflow and canonical M23 worker,
  // but deliberately ends before any institutional claim exists.
  await launchNoeClaimQualification(state, false);
  env = await envFor(state);
  if (env.CHARTWARDEN_BIL_UAT_OPERATION_DATE !== operationDate) {
    await advanceOfflineClock(operationDate);
    env = await envFor(state);
  }

  const beforeClaimHealth = JSON.parse(
    dockerCompose(state, [
      "exec",
      "-T",
      "api",
      "bun",
      "-e",
      'const r=await fetch("http://claimmd-interceptor:4017/__health");if(!r.ok)throw new Error("interceptor health unavailable");const x=await r.json();console.log(JSON.stringify({status:x.status,transactionCounts:x.transactionCounts}));',
    ]),
  ) as { status?: unknown; transactionCounts?: Record<string, unknown> };
  const beforeClaimCounts = beforeClaimHealth.transactionCounts ?? {};
  if (
    beforeClaimHealth.status !== "ready" ||
    Number(beforeClaimCounts.upload ?? 0) !== Number(beforeClaimCounts.noeReceipts ?? 0) ||
    Number(beforeClaimCounts.institutional837iReceipts ?? 0) !== 0 ||
    Number(beforeClaimCounts.rejected ?? 0) !== 0
  ) {
    fail("the institutional claim phase must begin after only classified synthetic NOE uploads");
  }

  const privateOutputDir = await privatePasskeyDirectory(state);
  const selectedBrowser = process.env.CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH?.trim();
  let browserPath: string | undefined;
  if (selectedBrowser) {
    browserPath = await realpath(selectedBrowser).catch(() => undefined);
    const binary = browserPath ? await stat(browserPath).catch(() => null) : null;
    if (!binary?.isFile()) fail("selected Playwright browser path is not a regular file");
  }
  const runBrowserPhase = async (phase: "journey" | "restart-readback") => {
    runInherit("bun", ["run", "scripts/bil-uat1d/provision-browser-actor.ts"], {
      ...process.env,
      ...env,
      NODE_ENV: "development",
      CHARTWARDEN_BIL_UAT_FIXTURE: "1",
      CHARTWARDEN_BIL_UAT_DATABASE_NAME: state.database,
      CHARTWARDEN_BIL_UAT_DOMAIN_FILE: domainFile,
      CHARTWARDEN_SEED_CREDENTIALS_FILE: state.credentialsFile,
      DATABASE_ADMIN_URL: env.DATABASE_ADMIN_URL,
    });
    const credentials = await readFile(state.credentialsFile, "utf8");
    const billingEmail = latestBillingUatOperatorEmail(credentials);
    if (!billingEmail) fail("task-local billing actor credentials were not provisioned");
    const result = run(
      "bunx",
      [
        "playwright",
        "test",
        "--config=e2e/playwright.config.ts",
        "--project=chromium",
        "e2e/specs/billing-uat1g-customer-journey.spec.ts",
        "--grep",
        phase === "journey"
          ? "billing customer assembles and submits one institutional claim offline"
          : "fresh session reads submission after application restart",
      ],
      {
        cwd: ROOT,
        env: {
          ...composeProcessEnv(),
          CHARTWARDEN_E2E_BILLING_UAT: "1",
          CHARTWARDEN_BIL_UAT_FIXTURE: "1",
          CHARTWARDEN_BIL_UAT_DATABASE_NAME: state.database,
          CHARTWARDEN_BIL_UAT_DOMAIN_FILE: domainFile,
          CHARTWARDEN_E2E_CREDENTIALS_FILE: state.credentialsFile,
          CHARTWARDEN_E2E_BILLING_UAT_EMAIL: billingEmail,
          CHARTWARDEN_E2E_ORG_NAME: "Juniper Valley Hospice UAT",
          CHARTWARDEN_E2E_PRIVATE_OUTPUT_DIR: privateOutputDir,
          CHARTWARDEN_E2E_REDIS_PORT: String(state.ports.redis),
          CHARTWARDEN_E2E_REDIS_PASSWORD: env.CHARTWARDEN_REDIS_PASSWORD,
          CHARTWARDEN_BIL_UAT_REFERENCE_DATE: serviceFrom,
          CHARTWARDEN_BIL_UAT_OPERATION_DATE: operationDate,
          E2E_BASE_URL: `http://localhost:${state.ports.web}`,
          ...(browserPath ? { CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH: browserPath } : {}),
        },
      },
    );
    if (result.stdout) console.log(result.stdout.trim());
    if (result.stderr) console.error(result.stderr.trim());
    if (result.status !== 0) fail(`customer Billing ${phase} browser journey failed`);
  };

  await new Promise((resolve) => setTimeout(resolve, 65_000));
  await runBrowserPhase("journey");
  const evidencePath = join(privateOutputDir, "uat1g-evidence.json");
  const evidenceStat = await lstat(evidencePath).catch(() => null);
  if (
    !evidenceStat?.isFile() ||
    evidenceStat.isSymbolicLink() ||
    (evidenceStat.mode & 0o077) !== 0
  ) {
    fail("sanitized customer journey evidence is missing or not private");
  }
  const evidence = JSON.parse(await readFile(evidencePath, "utf8")) as {
    claimId?: unknown;
    submissionId?: unknown;
    validationRunId?: unknown;
    claimVersion?: unknown;
    acknowledgmentCount?: unknown;
  };
  if (
    typeof evidence.claimId !== "string" ||
    typeof evidence.submissionId !== "string" ||
    typeof evidence.validationRunId !== "string" ||
    evidence.acknowledgmentCount !== 2
  ) {
    fail("browser qualification did not persist the expected sanitized claim evidence");
  }

  const claimEvidenceOutput = dockerCompose(state, [
    "exec",
    "-T",
    "-e",
    `CHARTWARDEN_BIL_UAT_CLAIM_ID=${evidence.claimId}`,
    "api",
    "bun",
    "run",
    "scripts/bil-uat1d/inspect-claim-evidence.ts",
  ]);
  const claimEvidence = JSON.parse(claimEvidenceOutput) as {
    status?: unknown;
    submissionId?: unknown;
    payloadSha256?: unknown;
    receiptObservationCount?: unknown;
    outboxEventStatus?: unknown;
    workerCorrelationPresent?: unknown;
  };
  if (
    claimEvidence.status !== "protected_artifact_persisted" ||
    claimEvidence.submissionId !== evidence.submissionId ||
    claimEvidence.receiptObservationCount !== 2 ||
    claimEvidence.outboxEventStatus !== "dispatched" ||
    claimEvidence.workerCorrelationPresent !== true
  ) {
    fail("protected outbound artifact, response receipt, outbox, or worker read-back failed");
  }
  const after = JSON.parse(
    dockerCompose(state, [
      "exec",
      "-T",
      "api",
      "bun",
      "-e",
      'const r=await fetch("http://claimmd-interceptor:4017/__health");if(!r.ok)throw new Error("interceptor health unavailable");console.log(JSON.stringify(await r.json()));',
    ]),
  ) as {
    status?: unknown;
    transactionCounts?: Record<string, unknown>;
    institutionalReceipts?: Array<{ ordinal?: unknown; pcn?: unknown; payloadSha256?: unknown }>;
  };
  const afterCounts = after.transactionCounts ?? {};
  const claimReceipts = (after.institutionalReceipts ?? []).filter(
    (receipt) => Number(receipt.ordinal) > Number(beforeClaimCounts.institutional837iReceipts ?? 0),
  );
  if (
    after.status !== "ready" ||
    Number(afterCounts.upload ?? 0) - Number(beforeClaimCounts.upload ?? 0) !== 1 ||
    Number(afterCounts.institutional837iReceipts ?? 0) -
      Number(beforeClaimCounts.institutional837iReceipts ?? 0) !==
      1 ||
    claimReceipts.length !== 1 ||
    claimReceipts[0]?.payloadSha256 !== claimEvidence.payloadSha256
  ) {
    fail("the normal submission path did not produce exactly one digest-bound intercepted 837I");
  }

  await new Promise((resolve) => setTimeout(resolve, 65_000));
  await restartApplication(state);
  await runBrowserPhase("restart-readback");
  return {
    timeline: { serviceFrom, serviceTo, submissionOperationDate: operationDate },
    claimId: evidence.claimId,
    validationRunId: evidence.validationRunId,
    claimVersion: evidence.claimVersion,
    submissionId: evidence.submissionId,
    outbox: { status: claimEvidence.outboxEventStatus, workerCorrelationPresent: true },
    approvedOutboundArtifactSha256: claimEvidence.payloadSha256,
    protectedReceiptObservationCount: claimEvidence.receiptObservationCount,
    interceptedReadOnlyRequests:
      Number(afterCounts.eligdata ?? 0) +
      Number(afterCounts.response ?? 0) +
      Number(afterCounts.uploadlist ?? 0),
    interceptedOperationalNoeRequests: Number(afterCounts.noeReceipts ?? 0),
    interceptedInstitutionalClaimUploads: Number(afterCounts.institutional837iReceipts ?? 0),
    persistedAcknowledgmentRecords: evidence.acknowledgmentCount,
    freshAuthenticatedReadback: "passed before and after API/worker restart",
    dispatchEnabled: false,
  };
}

async function ensureDockerAvailable(): Promise<void> {
  const info = run("docker", ["info", "--format", "{{.ServerVersion}}"]);
  if (info.status !== 0)
    fail("Docker Engine is unavailable; start Docker before running Billing UAT1D");
  const compose = run("docker", ["compose", "version", "--short"]);
  if (compose.status !== 0) fail("Docker Compose v2 is required");
}

async function up(): Promise<void> {
  await ensureDockerAvailable();
  let state: RuntimeState;
  try {
    state = await loadState();
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("not initialized")) throw error;
    state = await initializeState();
  }
  await composeConfig(state);
  await verifyOwnedResources(state);
  console.log(
    `Starting task-owned internal runtime ${state.project} (database ${state.database}).`,
  );
  const imageServices = [
    "postgres",
    "clamav",
    "migrate",
    "api",
    "worker",
    "provision-gateway",
    "web",
  ];
  const missingImages = imageServices.filter((service) => {
    const image =
      service === "postgres" || service === "clamav"
        ? `${state.project}-${service}:dev`
        : `${state.project}-${service}`;
    return run("docker", ["image", "inspect", image]).status !== 0;
  });
  const rebuild = process.argv.includes("--rebuild");
  const buildServices = rebuild ? imageServices : missingImages;
  if (buildServices.length) {
    console.log(`Building task-owned images for: ${buildServices.join(", ")}.`);
    dockerCompose(state, ["build", ...buildServices], true);
  }
  // Compose may recreate the API/worker/web containers and assign new internal addresses. The
  // existing task proxy captures those addresses when it starts, so stop it before `up` and let
  // verifyRuntime bind a fresh proxy after the new containers are healthy.
  await stopProxy(state);
  dockerCompose(state, ["up", "-d"], true);
  try {
    const report = await verifyRuntime(state, false);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    await stopProxy(state);
    throw error;
  }
}

async function restart(): Promise<void> {
  const state = await loadState();
  await verifyOwnedResources(state, false);
  await stopProxy(state);
  dockerCompose(state, ["restart", "api", "worker", "claimmd-interceptor", "web"], true);
  await waitHealthy(state);
  console.log(
    "API, worker and web restarted; database, Redis, storage and task data were preserved.",
  );
  console.log(JSON.stringify(await verifyRuntime(state, false), null, 2));
}

async function restartApplication(state: RuntimeState): Promise<void> {
  await verifyOwnedResources(state, false);
  await stopProxy(state);
  dockerCompose(state, ["restart", "api", "worker", "web"], true);
  await waitHealthyWithWorkerRecovery(state);
  await verifyRuntime(state, false);
}

async function status(): Promise<void> {
  const state = await loadState();
  const result = dockerCompose(state, ["ps", "--all", "--format", "json"]);
  const services = result
    ? result
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  const report = {
    project: state.project,
    database: state.database,
    bunDependencyCacheScope: (await envFor(state)).CHARTWARDEN_BIL_UAT_BUN_CACHE_SCOPE,
    services,
    taskNetworkIsolation: await inspectIsolation(state),
    fictionalTenantAvailable: await hasUatTenant(state).catch(() => false),
    browserQualificationReady: await credentialsAvailable(state),
    dispatch: "not configured in this runtime; no clearinghouse credentials or endpoint override",
  };
  console.log(JSON.stringify(report, null, 2));
}

async function down(purge: boolean): Promise<void> {
  const state = await loadState();
  await verifyOwnedResources(state);
  await stopProxy(state);
  dockerCompose(state, ["down", "--volumes", "--remove-orphans"], true);
  await removeInterceptorStateDirectory(state);
  // `down` removes the database and its persisted synthetic route/notice records. Do not carry
  // the previous scenario's progressed offline clock or org grant into the next empty database:
  // a clean recreation must begin at the pinned election date, with offline authorization off.
  const retainedEnv = parseEnv(await readFile(state.envFile, "utf8"));
  const referenceDate = retainedEnv.CHARTWARDEN_BIL_UAT_REFERENCE_DATE;
  if (!referenceDate || !/^\d{4}-\d{2}-\d{2}$/.test(referenceDate)) {
    fail("task-owned fixture reference date is missing; refusing to retain an ambiguous runtime");
  }
  const referenceMs = Date.parse(`${referenceDate}T00:00:00.000Z`);
  if (
    !Number.isFinite(referenceMs) ||
    new Date(referenceMs).toISOString().slice(0, 10) !== referenceDate
  ) {
    fail("task-owned fixture reference date is invalid; refusing to retain an ambiguous runtime");
  }
  retainedEnv.CHARTWARDEN_BIL_UAT_OPERATION_DATE = referenceDate;
  retainedEnv.CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD = "0";
  delete retainedEnv.CHARTWARDEN_BIL_UAT_ORG_ID;
  await writeFile(
    state.envFile,
    `${Object.entries(retainedEnv)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  await chmod(state.envFile, 0o600);
  await removePrivateBrowserArtifacts(state);
  if (!purge) {
    console.log(
      "Task-owned containers, network and volumes removed; private launcher config is retained for reproducible recreation.",
    );
    return;
  }
  const credential = await lstat(state.credentialsFile).catch(() => null);
  if (credential) {
    if (
      !credential.isFile() ||
      credential.isSymbolicLink() ||
      dirname(state.credentialsFile) !== PRIVATE_ROOT
    ) {
      fail("refusing to remove an unrecognized credentials path");
    }
    await rm(state.credentialsFile);
  }
  await rm(state.envFile);
  await rm(STATE_FILE);
  const taskImages = [
    `${state.project}-postgres:dev`,
    `${state.project}-clamav:dev`,
    `${state.project}-migrate`,
    `${state.project}-api`,
    `${state.project}-worker`,
    `${state.project}-provision-gateway`,
    `${state.project}-web`,
  ];
  for (const image of taskImages) {
    const inspected = run("docker", ["image", "inspect", image]);
    if (inspected.status === 0) {
      const removed = run("docker", ["image", "rm", image]);
      if (removed.status !== 0) fail(`could not remove task-owned image ${image}`);
    }
  }
  const remaining = await readdir(PRIVATE_DIR);
  if (remaining.length === 0) await rmdir(PRIVATE_DIR);
  console.log("Task-owned containers, network, volumes and private runtime credentials removed.");
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? "help";
  const state =
    command === "up"
      ? null
      : await loadState().catch((error) => {
          if (command === "help") return null;
          throw error;
        });
  switch (command) {
    case "up":
      await up();
      break;
    case "seed":
      if (!state) fail("runtime is not initialized");
      await runSeed(state);
      break;
    case "seed-domain":
    case "verify-domain":
      if (!state) fail("runtime is not initialized");
      await runDomainFixture(state, command);
      break;
    case "seed-icd10cm":
      if (!state) fail("runtime is not initialized");
      await verifyOwnedResources(state);
      {
        const env = await envFor(state);
        await verifyDatabase(state, env);
        await loadPinnedIcd10cmCatalog(state, env);
      }
      break;
    case "complete-domain":
      if (!state) fail("runtime is not initialized");
      await completeDomainJourney(state);
      break;
    case "seed-transport":
    case "verify-transport":
      if (!state) fail("runtime is not initialized");
      await runTransportFixture(state, command);
      break;
    case "advance-offline-clock":
      if (!process.argv[3])
        fail("usage: bun run billing:uat1d -- advance-offline-clock YYYY-MM-DD");
      await advanceOfflineClock(process.argv[3]);
      break;
    case "qualify-noe-claim":
      if (!state) fail("runtime is not initialized");
      console.log(JSON.stringify(await launchNoeClaimQualification(state), null, 2));
      break;
    case "qualify-customer-journey":
      if (!state) fail("runtime is not initialized");
      console.log(JSON.stringify(await launchCustomerClaimQualification(state), null, 2));
      break;
    case "status":
      if (!state) fail("runtime is not initialized");
      await status();
      break;
    case "verify":
      if (!state) fail("runtime is not initialized");
      console.log(JSON.stringify(await verifyRuntime(state, true), null, 2));
      break;
    case "browser":
      if (!state) fail("runtime is not initialized");
      console.log(JSON.stringify(await launchBrowserJourney(state), null, 2));
      console.log(JSON.stringify(await verifyRuntime(state, true), null, 2));
      break;
    case "restart":
      if (!state) fail("runtime is not initialized");
      await restart();
      break;
    case "logs":
      if (!state) fail("runtime is not initialized");
      dockerCompose(
        state,
        ["logs", "--tail=200", "api", "worker", "claimmd-interceptor", "web"],
        true,
      );
      break;
    case "proxy":
      if (!state) fail("runtime is not initialized");
      await serveProxy(state, process.argv[3] ?? "");
      break;
    case "down":
      await down(process.argv.includes("--purge"));
      break;
    case "help":
      console.log(
        "Usage: bun run billing:uat1d -- <up [--rebuild]|seed|seed-domain|seed-icd10cm|seed-transport|complete-domain|advance-offline-clock|verify-domain|verify-transport|qualify-noe-claim|qualify-customer-journey|status|verify|browser|restart|logs|down [--purge]>",
      );
      break;
    default:
      fail(`unknown Billing UAT1D command '${command}'`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown runtime error";
  console.error(
    `Billing UAT1D: ${message.replace(/postgres:\/\/[^\s]+/g, "postgres://[redacted]")}`,
  );
  process.exitCode = 1;
});
