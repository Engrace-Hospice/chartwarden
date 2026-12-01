import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  LEFTOVER_MINIO_ENV_NAMES,
  OBJECT_STORE_ENV_NAMES,
  envEntry,
  syntheticValue,
} from "./deploy-env-helpers";

// CW-RUST-M02 P2 prerequisite 1 — deploy.sh verifies the Rust image (an optional 4th argument) with cosign against
// the chartwarden-rust workflow identity, and trusts that identity for THAT IMAGE ONLY. The real script runs against
// a stubbed `docker` and a stubbed `cosign` that holds a (image, identity) trust table, so each case states exactly
// which signer is accepted for which image. Properties under test: scoped trust in both directions, digest-only
// roll, no unverified Rust image ever, and no change at all when the argument is absent. The same harness covers the
// backup sidecar's image (#993, last describe block): fixed identity, no opt-out, fail closed.

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEPLOY = join(REPO, "deploy/production/deploy.sh");

const scratch = mkdtempSync(join(tmpdir(), "deploy-rust-verify-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const UPSTREAM_ID =
  "https://github.com/Engrace-Hospice/chartwarden/.github/workflows/deploy.yml@refs/heads/main";
const RUST_ID =
  "https://github.com/Engrace-Hospice/chartwarden-rust/.github/workflows/rust-image.yml@refs/heads/main";
const BACKUP_ID =
  "https://github.com/Engrace-Hospice/chartwarden/.github/workflows/backup-image.yml@refs/heads/main";

const BACKEND = "ghcr.io/engrace-hospice/chartwarden:sha-new";
const WEB = "ghcr.io/engrace-hospice/chartwarden-web:sha-new";
const RUST = "ghcr.io/engrace-hospice/chartwarden-rust:sha-new";
// One distinct, valid digest per image so a mixed-up pin is visible.
const DIGEST = { backend: "a", web: "b", docling: "c", rust: "d", backup: "e" } as const;
const digestOf = (k: keyof typeof DIGEST): string => `sha256:${DIGEST[k].repeat(64)}`;

// `docker`: log every call, answer the two ledger queries (no migrations), succeed at everything else.
const DOCKER_STUB = `#!/bin/sh
printf 'docker %s\\n' "$*" >> "$STUB_LOG"
case "$*" in
  *"exec -T postgres psql"*to_regclass*) echo t ;;
  *"exec -T postgres psql"*_chartwarden_migration*) printf '0001_init.sql\\n' ;;
  *"ps -q fluent-bit"*) echo cid-fluent ;;
  *"inspect"*) printf 'AUDIT_SINK_PATH=/api/v1/webhooks/object-store/access-log\\n' ;;
esac
exit 0
`;

// `cosign verify <ref> --certificate-identity <id> ...`: succeeds only when "<ref-substring> <identity> <digest-char>"
// is a line of $STUB_STATE/trust. Prints the JSON shape deploy.sh parses.
const COSIGN_STUB = `#!/bin/sh
printf 'cosign %s\\n' "$*" >> "$STUB_LOG"
ref=$2; id=
while [ $# -gt 0 ]; do [ "$1" = --certificate-identity ] && id=$2; shift; done
while read -r pat want ch; do
  case "$ref" in *"$pat"*)
    if [ "$id" = "$want" ]; then
      d=$(printf '%064d' 0 | tr 0 "$ch")
      printf '[{"critical":{"image":{"docker-manifest-digest":"sha256:%s"}}}]\\n' "$d"; exit 0
    fi ;;
  esac
done < "$STUB_STATE/trust"
exit 1
`;

const binDir = join(scratch, "bin");
// A PATH with docker but no cosign, for the "cosign is not installed" branch.
const noCosignBin = join(scratch, "bin-no-cosign");
mkdirSync(binDir);
mkdirSync(noCosignBin);
for (const [dir, name, body] of [
  [binDir, "docker", DOCKER_STUB],
  [binDir, "cosign", COSIGN_STUB],
  [noCosignBin, "docker", DOCKER_STUB],
] as const) {
  writeFileSync(join(dir, name), body);
  chmodSync(join(dir, name), 0o755);
}

interface Trust {
  readonly backend?: string;
  readonly web?: string;
  readonly docling?: string;
  readonly rust?: string;
  readonly backup?: string;
}

interface Run {
  readonly args: readonly string[];
  /**
   * The backup overlay as deploy.sh sees it. `key`: compose.backup.yml + secret file + the scoped reader key; `legacy-key`:
   * the same with the pre-rename variable name; `file-only`: compose.backup.yml is present (deploy.yml ships it to every
   * host) but no reader key is configured, so the overlay is off.
   */
  readonly backupOverlay?: "key" | "legacy-key" | "file-only";
  /** Which identity cosign should accept for which image. Absent = nobody signed it. */
  readonly trust?: Trust;
  readonly env?: Record<string, string>;
  /** Extra lines for .env.production (e.g. a pre-existing CHARTWARDEN_RUST_IMAGE). */
  readonly envFile?: readonly string[];
}

interface Outcome {
  readonly code: number;
  readonly out: string;
  readonly envFile: string;
  readonly calls: readonly string[];
  /** `[image-substring, identity]` for every cosign verify. */
  readonly verifies: readonly (readonly [string, string])[];
}

const OLD_BACKEND = "ghcr.io/engrace-hospice/chartwarden:sha-old";
const OLD_ENV = [
  `CHARTWARDEN_IMAGE=${OLD_BACKEND}`,
  "CHARTWARDEN_WEB_IMAGE=ghcr.io/engrace-hospice/chartwarden-web:sha-old",
  "DOCLING_WORKER_TOKEN=x",
  // A live host: the canonical object-store names, plus the retired MINIO_* aliases the compatibility release left behind.
  ...OBJECT_STORE_ENV_NAMES.map((n) => `${n}=${syntheticValue(n, "new")}`),
  ...LEFTOVER_MINIO_ENV_NAMES.map((n) => `${n}=${syntheticValue(n, "old")}`),
  "CHARTWARDEN_DESTRUCTION_PASSWORD=x",
];

function run(r: Run): Outcome {
  const dir = mkdtempSync(join(scratch, "host-"));
  const state = join(dir, ".stub");
  mkdirSync(state);
  copyFileSync(DEPLOY, join(dir, "deploy.sh"));
  writeFileSync(join(dir, "preflight.sh"), "exit 0\n");
  writeFileSync(join(dir, "smoke.sh"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(dir, "smoke.sh"), 0o755);
  writeFileSync(join(dir, "compose.yml"), "services: {}\n");
  mkdirSync(join(dir, "object-store")); // deploy.sh refuses to run without the uploaded object-store configs
  writeFileSync(join(dir, "object-store", "audit.json"), "{}\n");
  writeFileSync(join(dir, "object-store", "fluent-bit.yaml"), "service: {}\n");
  const readerKey =
    r.backupOverlay === "legacy-key"
      ? "BACKUP_SOURCE_MINIO_ACCESS_KEY"
      : "BACKUP_SOURCE_OBJECT_STORE_ACCESS_KEY";
  const overlayEnv =
    r.backupOverlay && r.backupOverlay !== "file-only" ? [`${readerKey}=synthetic-reader`] : [];
  if (r.backupOverlay) {
    writeFileSync(join(dir, "compose.backup.yml"), "services: {}\n");
    mkdirSync(join(dir, "secrets"));
    writeFileSync(join(dir, "secrets", "backup_source_object_store_secret_key"), "synthetic\n");
  }
  writeFileSync(
    join(dir, ".env.production"),
    [...OLD_ENV, ...overlayEnv, ...(r.envFile ?? []), ""].join("\n"),
  );
  const t = r.trust ?? {};
  const lines = [
    t.backend && `chartwarden:sha ${t.backend} ${DIGEST.backend}`,
    t.web && `chartwarden-web ${t.web} ${DIGEST.web}`,
    t.docling && `chartwarden-docling-worker ${t.docling} ${DIGEST.docling}`,
    t.rust && `chartwarden-rust ${t.rust} ${DIGEST.rust}`,
    t.backup && `chartwarden-backup ${t.backup} ${DIGEST.backup}`,
  ].filter(Boolean);
  writeFileSync(join(state, "trust"), `${lines.join("\n")}\n`);
  const log = join(state, "calls.log");
  writeFileSync(log, "");
  const res = spawnSync("sh", ["deploy.sh", ...r.args], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${binDir}:/usr/bin:/bin`,
      STUB_LOG: log,
      STUB_STATE: state,
      ...(r.env ?? {}),
    },
  });
  const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
  const verifies = calls
    .filter((c) => c.startsWith("cosign verify "))
    .map(
      (c) => [c.split(" ")[2] ?? "", /--certificate-identity (\S+)/.exec(c)?.[1] ?? ""] as const,
    );
  return {
    code: res.status ?? -1,
    out: `${res.stdout}${res.stderr}`,
    envFile: readFileSync(join(dir, ".env.production"), "utf8"),
    calls,
    verifies,
  };
}

const ALL_SIGNED: Trust = { backend: UPSTREAM_ID, web: UPSTREAM_ID, rust: RUST_ID };
const envLine = (o: Outcome, key: string): string | undefined =>
  o.envFile.split("\n").find((l) => l.startsWith(`${key}=`));

describe("deploy.sh: Rust image verification (P2 prerequisite 1)", () => {
  it("without the 4th argument nothing about the Rust image happens", () => {
    const o = run({ args: [BACKEND, WEB], trust: ALL_SIGNED });
    expect(o.code, o.out).toBe(0);
    expect(envLine(o, "CHARTWARDEN_RUST_IMAGE")).toBeUndefined();
    expect(o.verifies.some(([ref]) => ref.includes("chartwarden-rust"))).toBe(false);
    expect(o.out).not.toContain("chartwarden-rust");
  });

  it("with the 4th argument: verifies it under the Rust identity and rolls the DIGEST into .env.production", () => {
    const o = run({ args: [BACKEND, WEB, "", RUST], trust: ALL_SIGNED });
    expect(o.code, o.out).toBe(0);
    expect(envLine(o, "CHARTWARDEN_RUST_IMAGE")).toBe(
      `CHARTWARDEN_RUST_IMAGE=ghcr.io/engrace-hospice/chartwarden-rust@${digestOf("rust")}`,
    );
    expect(o.out).toContain(`verified ${RUST} -> ${digestOf("rust")}`);
    // The other images still roll exactly as before.
    expect(envLine(o, "CHARTWARDEN_IMAGE")).toBe(
      `CHARTWARDEN_IMAGE=ghcr.io/engrace-hospice/chartwarden@${digestOf("backend")}`,
    );
  });

  it("trusts each identity for its own image only", () => {
    const o = run({ args: [BACKEND, WEB, "", RUST], trust: ALL_SIGNED });
    expect(o.code, o.out).toBe(0);
    for (const [ref, id] of o.verifies) {
      if (ref.includes("chartwarden-rust")) expect(id, ref).toBe(RUST_ID);
      else expect(id, ref).toBe(UPSTREAM_ID);
    }
    expect(o.verifies.filter(([ref]) => ref.includes("chartwarden-rust"))).toHaveLength(1);
  });

  it("refuses a Rust image signed only by upstream's own identity, and leaves .env.production untouched", () => {
    const o = run({ args: [BACKEND, WEB, "", RUST], trust: { ...ALL_SIGNED, rust: UPSTREAM_ID } });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain(`signature verification FAILED for ${RUST}`);
    expect(o.envFile).toContain(`CHARTWARDEN_IMAGE=${OLD_BACKEND}`);
    expect(envLine(o, "CHARTWARDEN_RUST_IMAGE")).toBeUndefined();
  });

  it("refuses a backend image signed only by the Rust workflow's identity", () => {
    const o = run({ args: [BACKEND, WEB, "", RUST], trust: { ...ALL_SIGNED, backend: RUST_ID } });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain(`signature verification FAILED for ${BACKEND}`);
    expect(envLine(o, "CHARTWARDEN_RUST_IMAGE")).toBeUndefined();
  });

  it("the time-boxed CHARTWARDEN_COSIGN_IDENTITY opt-in never widens trust for the Rust image", () => {
    const extra =
      "https://github.com/old-org/chartwarden/.github/workflows/deploy.yml@refs/heads/main";
    const o = run({
      args: [BACKEND, WEB, "", RUST],
      trust: { ...ALL_SIGNED, rust: extra },
      env: { CHARTWARDEN_COSIGN_IDENTITY: `${UPSTREAM_ID} ${extra}` },
    });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain(`signature verification FAILED for ${RUST}`);
  });

  it("never rolls an unverified Rust image, even with the unverified opt-out", () => {
    const o = run({
      args: [BACKEND, WEB, "", RUST],
      trust: ALL_SIGNED,
      env: { CHARTWARDEN_DEPLOY_ALLOW_UNVERIFIED: "1" },
    });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain("refusing to roll the Rust image");
    expect(o.verifies).toHaveLength(0);
    expect(envLine(o, "CHARTWARDEN_RUST_IMAGE")).toBeUndefined();
  });

  it("replaces a previous CHARTWARDEN_RUST_IMAGE in place, once", () => {
    const old = `CHARTWARDEN_RUST_IMAGE=ghcr.io/engrace-hospice/chartwarden-rust@sha256:${"9".repeat(64)}`;
    const o = run({ args: [BACKEND, WEB, "", RUST], trust: ALL_SIGNED, envFile: [old] });
    expect(o.code, o.out).toBe(0);
    expect(o.envFile.match(/^CHARTWARDEN_RUST_IMAGE=/gm)).toHaveLength(1);
    expect(envLine(o, "CHARTWARDEN_RUST_IMAGE")).toContain(digestOf("rust"));
  });

  it("rejects a mutable or foreign name in the 4th argument before doing anything", () => {
    for (const bad of [
      "ghcr.io/engrace-hospice/chartwarden-rust:latest",
      "ghcr.io/engrace-hospice/chartwarden:sha-new",
      `ghcr.io/engrace-hospice/chartwarden-rust@sha256:${"d".repeat(64)}`,
      "docker.io/evil/chartwarden-rust:sha-new",
    ]) {
      const o = run({ args: [BACKEND, WEB, "", bad], trust: ALL_SIGNED });
      expect(o.code, `${bad}\n${o.out}`).toBe(64);
      expect(o.out).toContain("refusing non-immutable rust image");
      expect(o.calls.filter((c) => c.startsWith("cosign"))).toHaveLength(0);
    }
  });

  it("a failed Rust verification after a good backend verification restores the previous release", () => {
    const o = run({
      args: [BACKEND, WEB, "", RUST],
      trust: { backend: UPSTREAM_ID, web: UPSTREAM_ID },
    });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain("deploy failed; restoring the previous image references");
    expect(o.envFile).toContain(`CHARTWARDEN_IMAGE=${OLD_BACKEND}`);
  });

  it("the Rust image is never pulled or started by deploy.sh", () => {
    const o = run({ args: [BACKEND, WEB, "", RUST], trust: ALL_SIGNED });
    expect(o.code, o.out).toBe(0);
    expect(o.calls.filter((c) => c.startsWith("docker") && /rust/.test(c))).toHaveLength(0);
  });
});

// #993 — deploy.sh also verifies the backup sidecar's image (CHARTWARDEN_BACKUP_IMAGE) against backup-image.yml's own
// identity when the backup overlay is configured. It never pulls or rewrites it, and no opt-out reaches it. Every digest
// below is synthetic (no such image exists); the stub cosign answers from the trust table, never from a registry.
describe("deploy.sh: backup image verification (#993)", () => {
  const PIN = `ghcr.io/engrace-hospice/chartwarden-backup:18-tools-sha-${"1".repeat(40)}@sha256:${"e".repeat(64)}`;
  const PIN_LINE = `CHARTWARDEN_BACKUP_IMAGE=${PIN}`;
  const SIGNED: Trust = { ...ALL_SIGNED, backup: BACKUP_ID };
  const backupVerifies = (o: Outcome) =>
    o.verifies.filter(([ref]) => ref.includes("chartwarden-backup"));
  const base = { args: [BACKEND, WEB], backupOverlay: "key", envFile: [PIN_LINE] } as const;
  const pulled = (o: Outcome) =>
    o.calls.filter((c) => c.startsWith("docker") && /\bpull\b/.test(c));

  it("verifies the pinned image under backup-image.yml's identity, trusted for that image only, and leaves the pin alone", () => {
    const o = run({ ...base, trust: SIGNED });
    expect(o.code, o.out).toBe(0);
    expect(backupVerifies(o)).toEqual([[PIN, BACKUP_ID]]);
    const call = o.calls.find((c) => c.startsWith(`cosign verify ${PIN} `)) ?? "";
    expect(call).toContain("--certificate-oidc-issuer https://token.actions.githubusercontent.com");
    expect(call).toContain("--certificate-github-workflow-repository Engrace-Hospice/chartwarden");
    for (const [ref, id] of o.verifies) {
      if (!ref.includes("chartwarden-backup")) expect(id, ref).toBe(UPSTREAM_ID);
    }
    expect(o.out).toContain(`verified ${PIN} -> sha256:${"e".repeat(64)}`);
    expect(o.envFile.match(/^CHARTWARDEN_BACKUP_IMAGE=/gm)).toHaveLength(1);
    expect(envLine(o, "CHARTWARDEN_BACKUP_IMAGE")).toBe(PIN_LINE);
    expect(
      o.calls.filter((c) => c.startsWith("docker") && /chartwarden-backup/.test(c)),
    ).toHaveLength(0);
  });

  it("fails closed on an unsigned image and restores the previous release", () => {
    const o = run({ ...base, trust: ALL_SIGNED });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain(`signature verification FAILED for CHARTWARDEN_BACKUP_IMAGE=${PIN}`);
    expect(o.out).toContain("deploy failed; restoring the previous image references");
    expect(o.envFile).toContain(`CHARTWARDEN_IMAGE=${OLD_BACKEND}`);
    expect(envLine(o, "CHARTWARDEN_BACKUP_IMAGE")).toBe(PIN_LINE);
    // Before anything is pulled: a refusal here must not have reached `docker compose pull`.
    expect(pulled(o)).toHaveLength(0);
  });

  it("refuses an image signed only by the release workflow's identity", () => {
    const o = run({ ...base, trust: { ...ALL_SIGNED, backup: UPSTREAM_ID } });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain("signature verification FAILED for CHARTWARDEN_BACKUP_IMAGE");
  });

  it("does not trust backup-image.yml's identity for the app images", () => {
    const o = run({ ...base, trust: { ...SIGNED, backend: BACKUP_ID } });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain(`signature verification FAILED for ${BACKEND}`);
    expect(backupVerifies(o)).toHaveLength(0);
  });

  it("refuses a verified digest that is not the pinned one", () => {
    const other = `ghcr.io/engrace-hospice/chartwarden-backup:18-tools-sha-${"1".repeat(40)}@sha256:${"f".repeat(64)}`;
    const o = run({ ...base, envFile: [`CHARTWARDEN_BACKUP_IMAGE=${other}`], trust: SIGNED });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain(`verified: sha256:${"e".repeat(64)}`);
    expect(pulled(o)).toHaveLength(0);
  });

  it("refuses an empty value while the overlay is configured", () => {
    const o = run({ ...base, envFile: [], trust: SIGNED });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain("signature verification FAILED for CHARTWARDEN_BACKUP_IMAGE=");
  });

  it("the time-boxed CHARTWARDEN_COSIGN_IDENTITY opt-in never widens trust for the backup image", () => {
    const extra =
      "https://github.com/old-org/chartwarden/.github/workflows/backup-image.yml@refs/heads/main";
    const o = run({
      ...base,
      trust: { ...SIGNED, backup: extra },
      env: { CHARTWARDEN_COSIGN_IDENTITY: `${UPSTREAM_ID} ${extra}` },
    });
    expect(o.code, o.out).toBe(1);
    expect(backupVerifies(o).map(([, id]) => id)).toEqual([BACKUP_ID]);
  });

  it("the unverified opt-out skips the app images but never the backup image", () => {
    const env = { CHARTWARDEN_DEPLOY_ALLOW_UNVERIFIED: "1" };
    const signed = run({ ...base, trust: SIGNED, env });
    expect(signed.code, signed.out).toBe(0);
    expect(signed.verifies).toEqual([[PIN, BACKUP_ID]]);
    const unsigned = run({ ...base, trust: ALL_SIGNED, env });
    expect(unsigned.code, unsigned.out).toBe(1);
    expect(unsigned.out).toContain("signature verification FAILED for CHARTWARDEN_BACKUP_IMAGE");
  });

  it("refuses when cosign is missing, even under the unverified opt-out", () => {
    const o = run({
      ...base,
      trust: SIGNED,
      env: { CHARTWARDEN_DEPLOY_ALLOW_UNVERIFIED: "1", PATH: `${noCosignBin}:/usr/bin:/bin` },
    });
    expect(o.code, o.out).toBe(1);
    expect(o.out).toContain("CHARTWARDEN_BACKUP_IMAGE cannot be verified");
  });

  const PLACEHOLDER =
    "CHARTWARDEN_BACKUP_IMAGE=ghcr.io/engrace-hospice/chartwarden-backup:18-tools-sha-PUBLISHED_COMMIT@sha256:PUBLISHED_DIGEST_REQUIRED";

  it("ignores the variable when the overlay is not configured (the example file's placeholder)", () => {
    const o = run({ args: [BACKEND, WEB], envFile: [PLACEHOLDER], trust: ALL_SIGNED });
    expect(o.code, o.out).toBe(0);
    expect(backupVerifies(o)).toHaveLength(0);
  });

  it("gates on the reader key, not on compose.backup.yml, which deploy.yml ships to every host", () => {
    const o = run({
      args: [BACKEND, WEB],
      backupOverlay: "file-only",
      envFile: [PLACEHOLDER],
      trust: ALL_SIGNED,
    });
    expect(o.code, o.out).toBe(0);
    expect(backupVerifies(o)).toHaveLength(0);
  });

  it("the pre-rename reader key enables the check too", () => {
    const legacy = {
      args: [BACKEND, WEB],
      backupOverlay: "legacy-key",
      envFile: [PIN_LINE],
    } as const;
    const signed = run({ ...legacy, trust: SIGNED });
    expect(signed.code, signed.out).toBe(0);
    expect(backupVerifies(signed)).toEqual([[PIN, BACKUP_ID]]);
    const unsigned = run({ ...legacy, trust: ALL_SIGNED });
    expect(unsigned.code, unsigned.out).toBe(1);
  });

  it("hands cosign only the published repository's tag@sha256 form", () => {
    const digest = `@sha256:${"e".repeat(64)}`;
    for (const bad of [
      "-x",
      "chartwarden-backup:local",
      "ghcr.io/engrace-hospice/chartwarden-backup:latest",
      `ghcr.io/other/chartwarden-backup:18-tools-sha-${"1".repeat(40)}${digest}`,
    ]) {
      const o = run({ ...base, envFile: [`CHARTWARDEN_BACKUP_IMAGE=${bad}`], trust: SIGNED });
      expect(o.code, `${bad}\n${o.out}`).toBe(1);
      expect(backupVerifies(o), bad).toHaveLength(0);
      expect(
        o.calls.filter((c) => c.startsWith(`cosign verify ${bad} `)),
        bad,
      ).toHaveLength(0);
      expect(pulled(o), bad).toHaveLength(0);
    }
  });

  it("checks against the identity backup-image.yml really signs under", () => {
    const workflow = readFileSync(join(REPO, ".github/workflows/backup-image.yml"), "utf8");
    expect(BACKUP_ID.endsWith("/.github/workflows/backup-image.yml@refs/heads/main")).toBe(true);
    expect(workflow).toContain('/.github/workflows/backup-image.yml@${GITHUB_REF}"');
    expect(workflow).toContain("github.ref == 'refs/heads/main'");
    expect(readFileSync(DEPLOY, "utf8")).toContain(`backup_cosign_identity=${BACKUP_ID}`);
  });
});

// The object-store credential handling runs on every deploy (before signature verification and before the rollback
// backup), so it composes with the Rust roll: same env file, same ordering guarantees.
describe("deploy.sh: object-store credentials alongside the Rust roll", () => {
  const leaked = (o: Outcome): string[] =>
    [
      ...OBJECT_STORE_ENV_NAMES.map((n) => syntheticValue(n, "new")),
      ...LEFTOVER_MINIO_ENV_NAMES.map((n) => syntheticValue(n, "old")),
    ].filter((v) => o.out.includes(v));

  it("a live host deploys: its canonical names and leftover MINIO_* lines are untouched, the Rust digest still rolls once", () => {
    const o = run({ args: [BACKEND, WEB, "", RUST], trust: ALL_SIGNED });
    expect(o.code, o.out).toBe(0);
    for (const n of OBJECT_STORE_ENV_NAMES) {
      expect(envEntry(o.envFile, n), n).toEqual({ value: syntheticValue(n, "new"), count: 1 });
    }
    for (const n of LEFTOVER_MINIO_ENV_NAMES) {
      expect(envEntry(o.envFile, n), n).toEqual({ value: syntheticValue(n, "old"), count: 1 });
    }
    expect(o.envFile.match(/^CHARTWARDEN_RUST_IMAGE=/gm)).toHaveLength(1);
    expect(leaked(o)).toEqual([]);
  });

  it("a refused Rust image restores an env that still carries every name, identical", () => {
    const o = run({
      args: [BACKEND, WEB, "", RUST],
      trust: { backend: UPSTREAM_ID, web: UPSTREAM_ID },
    });
    expect(o.code, o.out).toBe(1);
    expect(o.envFile).toContain(`CHARTWARDEN_IMAGE=${OLD_BACKEND}`);
    for (const n of OBJECT_STORE_ENV_NAMES) {
      expect(envEntry(o.envFile, n).value, n).toBe(syntheticValue(n, "new"));
    }
    for (const n of LEFTOVER_MINIO_ENV_NAMES) {
      expect(envEntry(o.envFile, n).value, n).toBe(syntheticValue(n, "old"));
    }
    expect(leaked(o)).toEqual([]);
  });
});
