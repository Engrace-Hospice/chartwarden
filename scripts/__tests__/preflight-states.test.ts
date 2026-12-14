import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// deploy/production/preflight.sh against a stubbed `docker`: every intermediate state of the infra rename windows
// (INFRA_RENAME_RUNBOOK.md, "Phase 2 operator windows") must be accepted or refused for the stated reason. The script is
// read-only and fail-closed (exit 67); a green test here means a deploy cannot start on a half-copied volume set or a
// database name that disagrees with the cluster.

const PREFLIGHT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../deploy/production/preflight.sh",
);
const scratch = mkdtempSync(join(tmpdir(), "preflight-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const DOCKER_STUB = `#!/bin/sh
case "$1" in
  info) [ -z "\${STUB_INFO_FAIL:-}" ] || exit 1 ;;
  volume) # volume ls -q --filter name=_X$
    pat=""; for a in "$@"; do case "$a" in name=*) pat=\${a#name=} ;; esac; done
    suffix=\${pat%\\$}
    printf '%s\\n' "\${STUB_VOLUMES:-}" | grep -E "^.+\${suffix}\\$" || true ;;
  ps)
    if [ "$2" = "-a" ]; then printf '%s\\n' "\${STUB_PG_PROJECTS:-}"; else printf '%s\\n' "\${STUB_PG_ID:-}"; fi ;;
  exec) printf '%s\\n' "\${STUB_DATABASES:-}" ;;
esac
exit 0
`;
const binDir = join(scratch, "bin");
mkdirSync(binDir);
writeFileSync(join(binDir, "docker"), DOCKER_STUB);
chmodSync(join(binDir, "docker"), 0o755);

/** A usable Valkey password (hex, as `openssl rand -hex 32` makes). `run` adds it to every state that does not set its own. */
const VALKEY_PASSWORD_LINE = `VALKEY_PASSWORD=${"0123456789abcdef".repeat(4)}`;

interface State {
  readonly env: readonly string[];
  /** Leave VALKEY_PASSWORD out of `.env.production` (the default is a good one, so the other states test their own rule). */
  readonly omitValkeyPassword?: boolean;
  /** Lines of the optional `.audit-archive.env` (CW-MON-01); omitted = no such file. Written mode 0600 unless `archiveEnvMode` says otherwise. */
  readonly archiveEnv?: readonly string[];
  readonly archiveEnvMode?: number;
  readonly volumes?: readonly string[];
  readonly pgProjects?: readonly string[];
  readonly runningPg?: boolean;
  readonly databases?: readonly string[];
  readonly dockerDown?: boolean;
  /** Variables exported to the script itself (they win over `.env.production`, as for compose). */
  readonly exported?: Readonly<Record<string, string>>;
}

function run(state: State): { code: number; out: string } {
  const dir = mkdtempSync(join(scratch, "deploy-"));
  const setsValkeyPassword = state.env.some((l) => l.startsWith("VALKEY_PASSWORD="));
  const env =
    state.omitValkeyPassword || setsValkeyPassword
      ? state.env
      : [VALKEY_PASSWORD_LINE, ...state.env];
  writeFileSync(join(dir, ".env.production"), `${env.join("\n")}\n`);
  if (state.archiveEnv) {
    const archiveFile = join(dir, ".audit-archive.env");
    writeFileSync(archiveFile, `${state.archiveEnv.join("\n")}\n`);
    chmodSync(archiveFile, state.archiveEnvMode ?? 0o600);
  }
  const r = spawnSync("sh", [PREFLIGHT], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${binDir}:/usr/bin:/bin`,
      STUB_VOLUMES: (state.volumes ?? []).join("\n"),
      STUB_PG_PROJECTS: (state.pgProjects ?? []).join("\n"),
      STUB_PG_ID: state.runningPg ? "abc123" : "",
      STUB_DATABASES: (state.databases ?? []).join("\n"),
      STUB_INFO_FAIL: state.dockerDown ? "1" : "",
      ...state.exported,
    },
  });
  return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
}

const SMOKE = [
  "CHARTWARDEN_SMOKE_APP_URL=https://wardenx.chartwarden.cloud",
  "CHARTWARDEN_SMOKE_API_URL=https://be082026.wardenx.chartwarden.cloud",
];
const LEGACY_VOLUMES = [
  "wardenx_postgres-data",
  "wardenx_valkey-data",
  "wardenx_seaweedfs-data",
  "wardenx_clamav-data",
];
const NEW_VOLUMES = LEGACY_VOLUMES.map((v) => v.replace("wardenx_", "chartwarden_"));

describe("preflight.sh across the infra-rename windows", () => {
  it("accepts a fresh host (no volumes, no containers)", () => {
    const r = run({ env: [] });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("preflight ok");
  });

  // The key was renamed (BACKUP_SOURCE_MINIO_ACCESS_KEY -> BACKUP_SOURCE_OBJECT_STORE_ACCESS_KEY). Preflight runs before
  // deploy.sh copies the old name to the new one on a host's first deploy, so EITHER name must enable the check.
  describe.each(["BACKUP_SOURCE_OBJECT_STORE_ACCESS_KEY", "BACKUP_SOURCE_MINIO_ACCESS_KEY"])(
    "requires a repository-owned digest pin when the backup overlay is enabled by %s",
    (key) => {
      it("accepts the published tag@sha256 digest", () => {
        const digest = `sha256:${"a".repeat(64)}`;
        const good = run({
          env: [
            `${key}=reader`,
            `CHARTWARDEN_BACKUP_IMAGE=ghcr.io/engrace-hospice/chartwarden-backup:18-tools-sha-abc@${digest}`,
          ],
        });
        expect(good.code, good.out).toBe(0);
      });

      it("refuses a local, mutable, foreign or malformed image", () => {
        const digest = `sha256:${"a".repeat(64)}`;
        for (const image of [
          "chartwarden-backup:local",
          "ghcr.io/engrace-hospice/chartwarden-backup:latest",
          `ghcr.io/other/chartwarden-backup:18-tools-sha-abc@${digest}`,
          "ghcr.io/engrace-hospice/chartwarden-backup:18-tools-sha-abc@sha256:abc",
        ]) {
          const bad = run({ env: [`${key}=reader`, `CHARTWARDEN_BACKUP_IMAGE=${image}`] });
          expect(bad.code, `${image}\n${bad.out}`).toBe(67);
          expect(bad.out).toContain("CHARTWARDEN_BACKUP_IMAGE");
        }
      });
    },
  );

  // Valkey requires a password and compose splices it into REDIS_URL unencoded. Without one the stack would not start (compose
  // refuses an empty ${VALKEY_PASSWORD:?}), after the deploy had already begun: refuse before anything changes, naming the variable.
  describe("VALKEY_PASSWORD", () => {
    it("refuses a host that has none, naming the variable and how to make one", () => {
      const r = run({ env: [], omitValkeyPassword: true });
      expect(r.code, r.out).toBe(67);
      expect(r.out).toContain("VALKEY_PASSWORD");
      expect(r.out).toContain("openssl rand -hex 32");
      expect(r.out).toContain("nothing was changed");
    });

    it("refuses an empty value, the example placeholder, a URL-unsafe value and a short one", () => {
      for (const value of [
        "",
        "REPLACE_WITH_AT_LEAST_32_CHARACTERS",
        `${"a".repeat(31)}@`,
        "a".repeat(31),
      ]) {
        const r = run({ env: [`VALKEY_PASSWORD=${value}`] });
        expect(r.code, `${value}\n${r.out}`).toBe(67);
        expect(r.out).toContain("VALKEY_PASSWORD");
        expect(r.out).not.toContain(value === "" ? "\u0000" : value);
      }
    });

    it("accepts a long URL-safe value from .env.production or from the environment", () => {
      expect(run({ env: [] }).code).toBe(0);
      const exported = run({
        env: [],
        omitValkeyPassword: true,
        exported: { VALKEY_PASSWORD: "b".repeat(48) },
      });
      expect(exported.code, exported.out).toBe(0);
    });
  });

  it("does not check the backup image when neither name enables the overlay", () => {
    const r = run({ env: ["CHARTWARDEN_BACKUP_IMAGE=chartwarden-backup:local"] });
    expect(r.code, r.out).toBe(0);
  });

  it("accepts the live state today: wardenx_* volumes, prefix + db pinned to wardenx", () => {
    const r = run({
      env: ["CHARTWARDEN_VOLUME_PREFIX=wardenx", "CHARTWARDEN_DB_NAME=wardenx", ...SMOKE],
      volumes: LEGACY_VOLUMES,
      pgProjects: ["chartwarden"],
      runningPg: true,
      databases: ["postgres", "wardenx"],
    });
    expect(r.code, r.out).toBe(0);
  });

  it("accepts the copied state: both volume sets present, prefix flipped, db still wardenx", () => {
    const r = run({
      env: ["CHARTWARDEN_VOLUME_PREFIX=chartwarden", "CHARTWARDEN_DB_NAME=wardenx", ...SMOKE],
      volumes: [...LEGACY_VOLUMES, ...NEW_VOLUMES],
      pgProjects: ["chartwarden"],
      runningPg: true,
      databases: ["postgres", "wardenx"],
    });
    expect(r.code, r.out).toBe(0);
  });

  it("accepts the end state: prefix line removed (default), db renamed, old volumes kept for rollback", () => {
    const r = run({
      env: [
        "CHARTWARDEN_DB_NAME=chartwarden",
        "CHARTWARDEN_SMOKE_APP_URL=https://app.chartwarden.cloud",
        "CHARTWARDEN_SMOKE_API_URL=https://api.chartwarden.cloud",
      ],
      volumes: [...LEGACY_VOLUMES, ...NEW_VOLUMES],
      pgProjects: ["chartwarden"],
      runningPg: true,
      databases: ["postgres", "chartwarden"],
    });
    expect(r.code, r.out).toBe(0);
  });

  it("accepts the final cleanup state: only chartwarden_* volumes remain", () => {
    const r = run({
      env: ["CHARTWARDEN_DB_NAME=chartwarden", ...SMOKE],
      volumes: NEW_VOLUMES,
      pgProjects: ["chartwarden"],
      runningPg: true,
      databases: ["postgres", "chartwarden"],
    });
    expect(r.code, r.out).toBe(0);
  });

  it("refuses a flipped prefix before the postgres volume was copied", () => {
    const r = run({
      env: ["CHARTWARDEN_VOLUME_PREFIX=chartwarden", "CHARTWARDEN_DB_NAME=wardenx", ...SMOKE],
      volumes: LEGACY_VOLUMES,
      pgProjects: ["chartwarden"],
    });
    expect(r.code).toBe(67);
    expect(r.out).toContain("chartwarden_postgres-data");
  });

  it("refuses a half-finished copy (postgres copied, object store not)", () => {
    const r = run({
      env: ["CHARTWARDEN_VOLUME_PREFIX=chartwarden", "CHARTWARDEN_DB_NAME=wardenx", ...SMOKE],
      volumes: [...LEGACY_VOLUMES, "chartwarden_postgres-data"],
      pgProjects: ["chartwarden"],
    });
    expect(r.code).toBe(67);
    expect(r.out).toContain("chartwarden_seaweedfs-data");
  });

  // The MinIO -> SeaweedFS cutover machinery is gone from deploy.sh, so nothing starts the copy any more: a host that still
  // has a *_minio-data volume and NO *_seaweedfs-data volume would get an EMPTY SeaweedFS (every document looks lost).
  describe("the retired MinIO volume", () => {
    const env = ["CHARTWARDEN_VOLUME_PREFIX=chartwarden", "CHARTWARDEN_DB_NAME=wardenx", ...SMOKE];

    it("refuses a host that has *_minio-data but no *_seaweedfs-data volume (the cutover never ran)", () => {
      for (const minio of ["chartwarden_minio-data", "wardenx_minio-data"]) {
        const r = run({
          env,
          volumes: ["chartwarden_postgres-data", minio],
          pgProjects: ["chartwarden"],
        });
        expect(r.code, `${minio}\n${r.out}`).toBe(67);
        expect(r.out).toContain(minio);
        expect(r.out).toContain("EMPTY");
        expect(r.out).toMatch(/do not deploy/i);
      }
    });

    it("refuses it on the legacy prefix too (the copy of postgres done, SeaweedFS never created)", () => {
      const r = run({
        env: ["CHARTWARDEN_VOLUME_PREFIX=wardenx", "CHARTWARDEN_DB_NAME=wardenx", ...SMOKE],
        volumes: ["wardenx_postgres-data", "wardenx_minio-data"],
        pgProjects: ["chartwarden"],
      });
      expect(r.code, r.out).toBe(67);
      expect(r.out).toContain("wardenx_minio-data");
    });

    it("a migrated host (SeaweedFS volume present) with a leftover minio-data volume deploys, with a WARNING", () => {
      const r = run({
        env,
        volumes: [...NEW_VOLUMES, "wardenx_minio-data"],
        pgProjects: ["chartwarden"],
      });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("preflight WARNING");
      expect(r.out).toContain("wardenx_minio-data");
      expect(r.out).toContain("plaintext");
      expect(r.out).toContain("backups");
    });

    it("a migrated host without any minio-data volume prints no MinIO warning", () => {
      const r = run({ env, volumes: NEW_VOLUMES, pgProjects: ["chartwarden"] });
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toContain("minio-data");
    });

    it("a fresh host (no volumes at all) is untouched by the check", () => {
      const r = run({ env: [] });
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toContain("minio-data");
    });
  });

  describe("CW-AC-05 server-side encryption key", () => {
    const KEK = "0123456789abcdef".repeat(4); // 64 hex chars, synthetic
    it("refuses OBJECT_STORE_REQUIRE_SSE=1 without a key: every upload to an encrypted bucket would fail", () => {
      const r = run({ env: ["OBJECT_STORE_REQUIRE_SSE=1"] });
      expect(r.code, r.out).toBe(67);
      expect(r.out).toMatch(/SEAWEEDFS_SSE_KEK is missing or not hex/);
    });
    it("refuses a key that is not 64 hex characters, and never prints the key", () => {
      const short = run({
        env: ["OBJECT_STORE_REQUIRE_SSE=1", `SEAWEEDFS_SSE_KEK=${KEK.slice(2)}`],
      });
      expect(short.code, short.out).toBe(67);
      expect(short.out).toMatch(/exactly 64 hex characters/);
      expect(short.out).not.toContain(KEK.slice(2));
      const notHex = run({
        env: ["OBJECT_STORE_REQUIRE_SSE=1", `SEAWEEDFS_SSE_KEK=${"zz".repeat(32)}`],
      });
      expect(notHex.code, notHex.out).toBe(67);
    });
    it("accepts the flag with a well-formed key, silently", () => {
      const r = run({ env: ["OBJECT_STORE_REQUIRE_SSE=1", `SEAWEEDFS_SSE_KEK=${KEK}`] });
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toMatch(/CW-AC-05/);
      expect(r.out).not.toContain(KEK);
    });
    it("reads the flag like the application does: any case of 'true' needs the key", () => {
      const r = run({ env: ["OBJECT_STORE_REQUIRE_SSE=tRuE"] });
      expect(r.code, r.out).toBe(67);
      expect(r.out).toMatch(/SEAWEEDFS_SSE_KEK is missing or not hex/);
    });
    it("a key that is present but malformed is refused even with the flag off (it would corrupt reads)", () => {
      const r = run({ env: [`SEAWEEDFS_SSE_KEK=${KEK.slice(4)}`] });
      expect(r.code, r.out).toBe(67);
      expect(r.out).toMatch(/exactly 64 hex characters/);
      expect(r.out).not.toContain(KEK.slice(4));
    });
    it("deploys without the flag, with a WARNING that documents are stored in the clear", () => {
      const r = run({ env: [] });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toMatch(
        /OBJECT_STORE_REQUIRE_SSE is not set: documents are stored in the clear/,
      );
    });
  });

  // The same rule bootstrap/env.ts applies at boot and in the deploy's env-validation step, caught here before anything is uploaded.
  describe("in-memory binding assertion (CHARTWARDEN_INMEM_ASSERT)", () => {
    const FLAG = "CHARTWARDEN_INMEM_ASSERT";
    const REASON = "CHARTWARDEN_INMEM_ASSERT_REASON";
    const WHY = "CHG-0002 synthetic standing reason";
    const refusedWith = (env: readonly string[], needle: RegExp) => {
      const r = run({ env });
      expect(r.code, r.out).toBe(67);
      expect(r.out).toMatch(needle);
      expect(r.out).toContain("nothing was changed");
      return r;
    };

    it("accepts the variable unset, empty, or enforcing, whatever the reason says", () => {
      for (const env of [
        [],
        [`${FLAG}=`],
        [`${FLAG}=enforce`],
        [`${FLAG}=Enforce`, `${REASON}=x`],
      ]) {
        const r = run({ env });
        expect(r.code, r.out).toBe(0);
      }
    });

    it("accepts warn with a reason of 12 or more characters, however the line is written", () => {
      for (const reasonLine of [
        `${REASON}=${WHY}`,
        `${REASON}="${WHY}"`,
        `${REASON}=${WHY} # ticket`,
      ]) {
        for (const flag of ["warn", "WARN", " warn "]) {
          const r = run({ env: [`${FLAG}=${flag}`, reasonLine] });
          expect(r.code, r.out).toBe(0);
        }
      }
      expect(run({ env: [`${FLAG}=warn`, `${REASON}=123456789012`] }).code).toBe(0);
    });

    it("refuses warn with no usable reason, naming the variable and never the value", () => {
      for (const env of [
        [`${FLAG}=warn`],
        [`${FLAG}=warn`, `${REASON}=`],
        [`${FLAG}=warn`, `# ${REASON}=${WHY}`],
        [`${FLAG}=warn`, `${REASON}=12345678901`],
        [`${FLAG}=warn`, `${REASON}=   short   `],
      ]) {
        const r = refusedWith(env, new RegExp(`${FLAG}=warn needs ${REASON}`));
        expect(r.out).not.toContain("short");
      }
    });

    it("refuses a reason longer than 200 characters (it is recorded in the audit trail), accepts exactly 200", () => {
      const ok = run({ env: [`${FLAG}=warn`, `${REASON}=${"x".repeat(200)}`] });
      expect(ok.code, ok.out).toBe(0);
      const r = refusedWith(
        [`${FLAG}=warn`, `${REASON}=${"x".repeat(201)}`],
        /longer than 200 characters/,
      );
      expect(r.out).not.toContain("xxxxx");
    });

    it("refuses a value other than enforce or warn: it would enforce at runtime and fail the boot", () => {
      for (const bad of ["wran", "off", "true", "1", "warn,enforce"]) {
        refusedWith(
          [`${FLAG}=${bad}`, `${REASON}=${WHY}`],
          new RegExp(`${FLAG} is not one of enforce, warn`),
        );
      }
    });

    it("lets an exported variable win over the file, as compose does", () => {
      const r = run({ env: [`${FLAG}=warn`], exported: { [REASON]: WHY } });
      expect(r.code, r.out).toBe(0);
      const fallback = run({
        env: [`${FLAG}=warn`, `${REASON}=${WHY}`],
        exported: { [REASON]: "" },
      });
      expect(fallback.code, fallback.out).toBe(0); // an empty export falls back to the file, like every other key here
    });
  });

  describe("CW-MON-01 follow-up 2 audit-archive password", () => {
    const PASSWORD = "0123456789abcdef0123456789abcdef";

    it("warns, without failing or printing it, when it is still in .env.production (the worker no longer loads that file)", () => {
      const r = run({ env: [`CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD=${PASSWORD}`] });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toMatch(/CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD is set in \.env\.production/);
      expect(r.out).not.toContain(PASSWORD);
    });

    it("warns about a stale DATABASE_AUDIT_ARCHIVE_URL too (the worker prefers it to the rotated password), without printing it", () => {
      const url = `postgresql://chartwarden_audit_archive_login:${PASSWORD}@postgres:5432/chartwarden`;
      const r = run({ env: [`DATABASE_AUDIT_ARCHIVE_URL=${url}`] });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toMatch(/DATABASE_AUDIT_ARCHIVE_URL is set in \.env\.production/);
      expect(r.out).not.toContain(PASSWORD);
    });

    it("is silent when it is absent, empty or only a comment", () => {
      for (const env of [
        [],
        ["CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD="],
        [`# CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD=${PASSWORD}`],
      ]) {
        const r = run({ env });
        expect(r.code, r.out).toBe(0);
        expect(r.out).not.toMatch(/CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD/);
      }
    });
  });

  // CW-MON-01 follow-up (#1211): the audit.archive job runs on its own login, built from CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD. With the
  // bucket set and no usable password the worker only warns at boot and the monthly job fails, so the deploy refuses first. Same rule
  // as the provisioner (scripts/db/provision-runtime-roles.ts); every value below is synthetic.
  describe("CW-MON-01 audit archive password", () => {
    const BUCKET = "AUDIT_ARCHIVE_BUCKET=audit-archive-test";
    const NAME = "CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD";
    const GOOD = "0123456789abcdef0123456789abcdef0123456789abcdef"; // 48 hex, what `openssl rand -hex 24` makes
    const refused = (env: readonly string[], value?: string) => {
      const r = run({ env });
      expect(r.code, r.out).toBe(67);
      expect(r.out).toContain(NAME);
      if (value) expect(r.out).not.toContain(value);
      return r;
    };

    it("leaves the password optional while the bucket is unset", () => {
      const r = run({ env: [] });
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toContain(NAME);
    });

    // The job trims the bucket (audit-archive.ts), so a blank one is "unset". A blank line in .env.production is already empty
    // after the file reader strips it; an EXPORTED blank variable is what the script's own trim is for.
    it("treats a blank bucket as unset, in the file and as an exported variable", () => {
      expect(run({ env: ["AUDIT_ARCHIVE_BUCKET=   "] }).code).toBe(0);
      const r = run({ env: [], exported: { AUDIT_ARCHIVE_BUCKET: "  " } });
      expect(r.code, r.out).toBe(0);
    });

    it("lets an exported password win over the file, as compose does", () => {
      const r = run({ env: [BUCKET, `${NAME}=${GOOD}`], exported: { [NAME]: "short" } });
      expect(r.code, r.out).toBe(67);
      expect(r.out).toContain("at least 16 characters");
    });

    it("accepts a valid password with the bucket unset, and with it set in .audit-archive.env, without printing it", () => {
      for (const state of [
        { env: [`${NAME}=${GOOD}`] },
        { env: [BUCKET], archiveEnv: [`${NAME}=${GOOD}`] },
        { env: [BUCKET], archiveEnv: [`${NAME}="${GOOD}"`] },
      ]) {
        const r = run(state);
        expect(r.code, r.out).toBe(0);
        expect(r.out).not.toContain(GOOD);
      }
    });

    it("accepts the shortest allowed password (16 characters)", () => {
      const r = run({ env: [BUCKET], archiveEnv: [`${NAME}=${GOOD.slice(0, 16)}`] });
      expect(r.code, r.out).toBe(0);
    });

    it("refuses the bucket set with no password, or an empty one", () => {
      for (const env of [[BUCKET], [BUCKET, `${NAME}=`]]) {
        const r = refused(env);
        expect(r.out).toContain("AUDIT_ARCHIVE_BUCKET");
        expect(r.out).toContain("is not");
      }
    });

    it("refuses a password shorter than 16 characters, naming only the length", () => {
      const short = GOOD.slice(0, 15);
      const r = refused([BUCKET, `${NAME}=${short}`], short);
      expect(r.out).toContain("at least 16 characters");
    });

    it.each(["/", "@", ":", "?", "#", "%", "+", "!", "$", "&", "=", " "])(
      "refuses a password with %j in it (compose splices it into a URL unencoded)",
      (c) => {
        const bad = `${GOOD.slice(0, 10)}${c}${GOOD.slice(10, 24)}`;
        const r = refused([BUCKET, `${NAME}=${bad}`], bad);
        expect(r.out).toContain("not URL-safe");
      },
    );

    it("refuses the example placeholder", () => {
      const placeholder = "REPLACE_WITH_AT_LEAST_32_CHARACTERS";
      const r = refused([BUCKET, `${NAME}=${placeholder}`], placeholder);
      expect(r.out).toContain("example placeholder");
    });

    it("refuses a present password that is unusable even with the bucket unset (the provisioner would refuse it mid-deploy)", () => {
      for (const bad of [
        GOOD.slice(0, 8),
        `${GOOD.slice(0, 20)}/${GOOD.slice(20)}`,
        "REPLACE_WITH_AT_LEAST_32_CHARACTERS",
      ]) {
        refused([`${NAME}=${bad}`], bad);
      }
    });

    // #1235 moved the password into the optional <deploy dir>/.audit-archive.env (mode 0600), which compose lists AFTER .env.production for
    // `provision` and `worker` only; #1232's check kept reading .env.production alone, so a host that followed #1235 was refused (#1261).
    // Every password below is a SYNTHETIC fixture, never a real secret. #1235 ships no mode check (0600 is documented, and a 0644 file is
    // read like any other), so none is pinned here: a world-readable refusal would be a new control, not part of this fix.
    describe("read from .audit-archive.env, with .env.production as the legacy location (#1261)", () => {
      const FILE = ".audit-archive.env";
      const LEGACY_WARNING = /CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD is set in \.env\.production/;
      const OTHER_GOOD = "fedcba9876543210fedcba9876543210fedcba9876543210"; // synthetic, valid, different from GOOD
      const SHORT = "synthetic-short"; // 15 characters
      const UNSAFE = `${GOOD.slice(0, 20)}/${GOOD.slice(20)}`;
      const PLACEHOLDER = "REPLACE_WITH_AT_LEAST_32_CHARACTERS";
      const refusedFrom = (state: State, needle: RegExp | string, ...secrets: string[]) => {
        const r = run(state);
        expect(r.code, r.out).toBe(67);
        expect(r.out).toContain(NAME);
        expect(r.out).toMatch(needle);
        for (const secret of secrets) expect(r.out).not.toContain(secret);
        return r;
      };

      it("accepts the password in .audit-archive.env alone, with the bucket set or unset, and says nothing about it", () => {
        for (const env of [[BUCKET], []]) {
          for (const line of [
            `${NAME}=${GOOD}`,
            `${NAME}="${GOOD}"`,
            `${NAME}=${GOOD} # synthetic`,
          ]) {
            const r = run({ env, archiveEnv: [line] });
            expect(r.code, r.out).toBe(0);
            expect(r.out).toContain("preflight ok");
            expect(r.out).not.toContain(GOOD);
            expect(r.out).not.toMatch(LEGACY_WARNING); // nothing is left in .env.production
          }
        }
      });

      it("accepts the shortest allowed password (16 characters) in the file", () => {
        const r = run({ env: [BUCKET], archiveEnv: [`${NAME}=${GOOD.slice(0, 16)}`] });
        expect(r.code, r.out).toBe(0);
      });

      it("refuses the bucket set with the password absent from both files, naming the file to create and never a value", () => {
        for (const archiveEnv of [
          undefined, // no file at all
          [], // empty file
          [`# ${NAME}=${PLACEHOLDER}`], // the template's shape: the line is commented out
          [`${NAME}=`], // present but empty
          ["SOMETHING_ELSE=1"],
        ] as const) {
          const r = refusedFrom({ env: [BUCKET], archiveEnv }, FILE, PLACEHOLDER);
          expect(r.out).toContain("AUDIT_ARCHIVE_BUCKET");
          expect(r.out).toContain("is not");
          expect(r.out).toContain("nothing was changed");
        }
      });

      it("leaves the password optional (no file, no key) while the bucket is unset", () => {
        for (const archiveEnv of [undefined, [], [`# ${NAME}=${PLACEHOLDER}`]] as const) {
          const r = run({ env: [], archiveEnv });
          expect(r.code, r.out).toBe(0);
          expect(r.out).not.toContain(NAME);
        }
      });

      it("still accepts the legacy .env.production location while the bucket is unset, with the warning and without printing the value", () => {
        const r = run({ env: [`${NAME}=${GOOD}`] });
        expect(r.code, r.out).toBe(0);
        expect(r.out).toMatch(LEGACY_WARNING);
        expect(r.out).not.toContain(GOOD);
      });

      // The worker takes .audit-archive.env and a named allow-list, never .env.production, so a password that is only in the legacy
      // location would be provisioned for yet never reach the job that runs on that login.
      it("refuses the bucket set with the password only in .env.production, naming the variable and the file to move it to", () => {
        for (const exported of [undefined, { [NAME]: OTHER_GOOD }]) {
          for (const archiveEnv of [undefined, [], ["SOMETHING_ELSE=1"]] as const) {
            const r = refusedFrom(
              { env: [BUCKET, `${NAME}=${GOOD}`], archiveEnv, exported },
              /no longer loads \.env\.production.*\.audit-archive\.env/,
              GOOD,
              OTHER_GOOD,
            );
            expect(r.out).toContain("nothing was changed");
          }
        }
      });

      it.each([
        ["shorter than 16 characters", SHORT, /at least 16 characters/],
        ["not URL-safe", UNSAFE, /not URL-safe/],
        ["the example placeholder", PLACEHOLDER, /example placeholder/],
      ])(
        "refuses a password in .audit-archive.env that is %s, with the bucket set or unset, naming the file only",
        (_why, bad, needle) => {
          for (const env of [[BUCKET], []]) {
            const r = refusedFrom({ env, archiveEnv: [`${NAME}=${bad}`] }, needle, bad);
            expect(r.out).toContain(`from ${FILE}`);
          }
        },
      );

      it("takes the value from the file that supplies it: .audit-archive.env wins, as the later env_file does in compose", () => {
        // A bad value in the winning file is refused even though the legacy one is fine.
        refusedFrom(
          { env: [BUCKET, `${NAME}=${OTHER_GOOD}`], archiveEnv: [`${NAME}=${SHORT}`] },
          /at least 16 characters/,
          SHORT,
          OTHER_GOOD,
        );
        // A bad legacy value is never read once the archive file holds the key (the legacy line still draws the warning).
        const r = run({ env: [BUCKET, `${NAME}=${SHORT}`], archiveEnv: [`${NAME}=${GOOD}`] });
        expect(r.code, r.out).toBe(0);
        expect(r.out).toMatch(LEGACY_WARNING);
        for (const secret of [GOOD, SHORT]) expect(r.out).not.toContain(secret);
        // An empty line in the archive file wins too: compose hands the containers an empty password, so the legacy value does not rescue it.
        refusedFrom(
          { env: [BUCKET, `${NAME}=${OTHER_GOOD}`], archiveEnv: [`${NAME}=`] },
          /overrides \.env\.production/,
          OTHER_GOOD,
        );
      });

      // A file the deploy user cannot read must not be taken for "absent" (the script would then pass a host whose provisioner cannot read it).
      // root reads anything, so the check cannot be shown as that user.
      it.skipIf(process.getuid?.() === 0)(
        "refuses an .audit-archive.env that exists but cannot be read, never reading it as absent",
        () => {
          for (const env of [[BUCKET], []]) {
            refusedFrom(
              { env, archiveEnv: [`${NAME}=${GOOD}`], archiveEnvMode: 0o000 },
              /cannot read it/,
              GOOD,
            );
          }
        },
      );
    });
  });

  it("refuses when the key says chartwarden but the cluster still holds wardenx (rename not run)", () => {
    const r = run({
      env: ["CHARTWARDEN_VOLUME_PREFIX=wardenx", "CHARTWARDEN_DB_NAME=chartwarden", ...SMOKE],
      volumes: LEGACY_VOLUMES,
      pgProjects: ["chartwarden"],
      runningPg: true,
      databases: ["postgres", "wardenx"],
    });
    expect(r.code).toBe(67);
    expect(r.out).toContain("does not exist in the running cluster");
  });

  it("refuses when the key still says wardenx after the rename ran", () => {
    const r = run({
      env: ["CHARTWARDEN_VOLUME_PREFIX=chartwarden", "CHARTWARDEN_DB_NAME=wardenx", ...SMOKE],
      volumes: NEW_VOLUMES,
      pgProjects: ["chartwarden"],
      runningPg: true,
      databases: ["postgres", "chartwarden"],
    });
    expect(r.code).toBe(67);
    expect(r.out).toContain("database 'wardenx' does not exist");
  });

  it("refuses an existing stack with no explicit database key", () => {
    const r = run({ env: [...SMOKE], volumes: NEW_VOLUMES, pgProjects: ["chartwarden"] });
    expect(r.code).toBe(67);
    expect(r.out).toContain("CHARTWARDEN_DB_NAME");
  });

  it("refuses an existing stack without both smoke host keys", () => {
    const r = run({
      env: ["CHARTWARDEN_DB_NAME=chartwarden"],
      volumes: NEW_VOLUMES,
      pgProjects: ["chartwarden"],
    });
    expect(r.code).toBe(67);
    expect(r.out).toContain("CHARTWARDEN_SMOKE_APP_URL");
  });

  it("refuses a second stack under another compose project name", () => {
    const r = run({
      env: ["CHARTWARDEN_DB_NAME=chartwarden", ...SMOKE],
      volumes: NEW_VOLUMES,
      pgProjects: ["wardenx"],
    });
    expect(r.code).toBe(67);
    expect(r.out).toContain("no postgres container");
  });

  it("refuses when docker is down (fail closed)", () => {
    const r = run({ env: [], dockerDown: true });
    expect(r.code).toBe(67);
    expect(r.out).toContain("docker is not reachable");
  });
});
