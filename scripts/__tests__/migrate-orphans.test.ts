import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import { MIGRATIONS_DIR, applyMigrations } from "../db/migrate";

// GAP-189: a tracking row whose migration file no longer exists must be reported, not ignored.
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function fakeDb(tracked: Record<string, string>): Client {
  return {
    query: vi.fn(async (sql: string) => {
      if (sql.startsWith("SELECT filename, checksum")) {
        return {
          rows: Object.entries(tracked).map(([filename, checksum]) => ({ filename, checksum })),
        };
      }
      return { rows: [] };
    }),
  } as unknown as Client;
}

function dirWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "mig-"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}

describe("applyMigrations orphan detection (GAP-189)", () => {
  const body = "SELECT 1;";

  it("reports applied rows whose file was removed", async () => {
    const dir = dirWith({ "0001_a.sql": body });
    const db = fakeDb({ "0001_a.sql": sha(body), "0002_gone.sql": "x" });
    const result = await applyMigrations(db, { migrationsDir: dir });
    expect(result.orphaned).toEqual(["0002_gone.sql"]);
  });

  it("reports no orphans for a clean ledger", async () => {
    const dir = dirWith({ "0001_a.sql": body });
    const result = await applyMigrations(fakeDb({ "0001_a.sql": sha(body) }), {
      migrationsDir: dir,
    });
    expect(result.orphaned).toEqual([]);
  });

  it("throws under strictOrphans but not plain strict", async () => {
    const dir = dirWith({ "0001_a.sql": body });
    const tracked = { "0001_a.sql": sha(body), "0002_gone.sql": "x" };
    await expect(
      applyMigrations(fakeDb(tracked), { migrationsDir: dir, strict: true }),
    ).resolves.toBeDefined();
    await expect(
      applyMigrations(fakeDb(tracked), { migrationsDir: dir, strictOrphans: true }),
    ).rejects.toThrow(/0002_gone\.sql/);
  });

  it("adopts the BIL-2 FK index migration alias only when its SQL checksum is unchanged", async () => {
    const filename = "1382_fk_supporting_indexes_code_status_emergency_recipient.sql";
    const legacy = "1378_fk_supporting_indexes_code_status_emergency_recipient.sql";
    const dir = dirWith({ [filename]: body });
    const db = fakeDb({ [legacy]: sha(body) });
    const result = await applyMigrations(db, { migrationsDir: dir, strictOrphans: true });
    expect(result.ran).toEqual([]);
    expect(result.orphaned).toEqual([]);
    expect(result.pending).toEqual([]);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE _chartwarden_migration"),
      [filename, sha(body), legacy],
    );
  });

  it("does not adopt the BIL-2 migration alias when the applied checksum differs", async () => {
    const filename = "1382_fk_supporting_indexes_code_status_emergency_recipient.sql";
    const legacy = "1378_fk_supporting_indexes_code_status_emergency_recipient.sql";
    const dir = dirWith({ [filename]: body });
    const result = await applyMigrations(fakeDb({ [legacy]: "different-checksum" }), {
      migrationsDir: dir,
    });
    expect(result.pending).toEqual([filename]);
    expect(result.orphaned).toEqual([legacy]);
  });

  it("adopts the checksum-identical M23 collision filenames without rerunning their SQL", async () => {
    const aliases = [
      [
        "1502_m23_medicare_notice_operational_issues.sql",
        "1494_m23_medicare_notice_operational_issues.sql",
      ],
      ["1503_m23_claimmd_tenant_response_inbox.sql", "1495_m23_claimmd_tenant_response_inbox.sql"],
      [
        "1504_m23_claimmd_tenant_response_outcomes.sql",
        "1496_m23_claimmd_tenant_response_outcomes.sql",
      ],
      [
        "1505_m23_claim_submission_external_identity_binding.sql",
        "1497_m23_claim_submission_external_identity_binding.sql",
      ],
      [
        "1506_m23_claim_submission_clearinghouse_config_org_fk.sql",
        "1498_m23_claim_submission_clearinghouse_config_org_fk.sql",
      ],
      [
        "1507_m23_claim_submission_hold_reasons_and_rls.sql",
        "1499_m23_claim_submission_hold_reasons_and_rls.sql",
      ],
    ] as const;
    const files = Object.fromEntries(aliases.map(([filename]) => [filename, body]));
    const tracked = Object.fromEntries(aliases.map(([, legacy]) => [legacy, sha(body)]));
    const db = fakeDb(tracked);

    const result = await applyMigrations(db, {
      migrationsDir: dirWith(files),
      strictOrphans: true,
    });

    expect(result).toMatchObject({ ran: [], pending: [], orphaned: [] });
    for (const [filename, legacy] of aliases) {
      expect(db.query).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE _chartwarden_migration"),
        [filename, sha(body), legacy],
      );
    }
  });

  it("adopts the renamed M41 and Stedi migrations only by their verified historical checksums", async () => {
    const aliases = [
      [
        "1612_m41_submission_source_binding.sql",
        "1605_m41_submission_source_binding.sql",
        "de4624c8136ac3bf0ba84420bb3372ccb951eeb92985357eb7602e4e975b2aa4",
      ],
      [
        "1613_m23_stedi_test_authorization_artifact.sql",
        "1605_m23_stedi_test_authorization_artifact.sql",
        "c66a3d9a3f9a0b82be0deb451132f1673ac1313d87236cc39ef071321c81d51f",
      ],
      [
        "1614_m23_stedi_test_artifact_audit.sql",
        "1606_m23_stedi_test_artifact_audit.sql",
        "d19a320fea1e3a8a208ca99a5bdd19c5d3f0540f8f5a34d428de95339ccd71e2",
      ],
      [
        "1615_m23_stedi_test_response_evidence.sql",
        "1607_m23_stedi_test_response_evidence.sql",
        "e5fc6186225778d55d07bee51643d53128502dc1d88230f90c6f08d4e6a882c1",
      ],
      [
        "1616_m23_stedi_test_report_evidence.sql",
        "1608_m23_stedi_test_report_evidence.sql",
        "fb4e54e6943edbb4e2f599783b8c6ec51ad8ebfd17c784b87c323c99f9cc474b",
      ],
    ] as const;
    const files = Object.fromEntries(
      aliases.map(([filename, , expected]) => {
        const sql = readFileSync(join(MIGRATIONS_DIR, filename), "utf8");
        expect(sha(sql)).toBe(expected);
        return [filename, sql];
      }),
    );
    const tracked = Object.fromEntries(aliases.map(([, legacy, checksum]) => [legacy, checksum]));
    const db = fakeDb(tracked);

    const result = await applyMigrations(db, {
      migrationsDir: dirWith(files),
      strictOrphans: true,
    });

    expect(result).toMatchObject({ ran: [], pending: [], orphaned: [] });
    for (const [filename, legacy, checksum] of aliases) {
      expect(db.query).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE _chartwarden_migration"),
        [filename, checksum, legacy],
      );
    }
  });

  it("does not retire a valid legacy alias when the canonical ledger entry is drifted", async () => {
    const filename = "1613_m23_stedi_test_authorization_artifact.sql";
    const legacy = "1605_m23_stedi_test_authorization_artifact.sql";
    const sql = readFileSync(join(MIGRATIONS_DIR, filename), "utf8");
    const checksum = sha(sql);
    const db = fakeDb({ [filename]: "canonical-drift", [legacy]: checksum });

    await expect(
      applyMigrations(db, {
        migrationsDir: dirWith({ [filename]: sql }),
        strictOrphans: true,
      }),
    ).rejects.toThrow(/cannot retire historical migration alias .*canonical .*checksum drift/);
    expect(db.query).not.toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM _chartwarden_migration"),
      [legacy],
    );
    expect(db.query).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE _chartwarden_migration"),
      expect.anything(),
    );
  });

  it("keeps strict migration startup blocked by the changed, already-applied 1598 contents", async () => {
    const filename = "1598_m3_admitting_clinician_template_grants.sql";
    const currentSql = readFileSync(join(MIGRATIONS_DIR, filename), "utf8");
    const historicalChecksum = "03eb8ca3edfe004d1f68d0a9b74bcaf020c9c0782e5ec943de3eb8c713a1da51";
    expect(sha(currentSql)).not.toBe(historicalChecksum);
    const db = fakeDb({ [filename]: historicalChecksum });

    await expect(
      applyMigrations(db, {
        migrationsDir: dirWith({ [filename]: currentSql }),
        strict: true,
      }),
    ).rejects.toThrow(/--strict:.*1598_m3_admitting_clinician_template_grants\.sql/);
    expect(db.query).not.toHaveBeenCalledWith(currentSql);
  });

  it("adopts the deployed M36 filenames by their real checksums, then runs the ack-actor correction", async () => {
    const aliases = [
      [
        "1478_m36_death_notification.sql",
        "1454_m36_death_notification.sql",
        "31e0e3628276fa649bde2bc6f3bb03dba4daf9425e88555fb974bc8f6e71d645",
      ],
      [
        "1479_m36_death_notification_funeral_send.sql",
        "1455_m36_death_notification_funeral_send.sql",
        "70a713ace1fedde081da6209dcf0ef9bbe755d60e36f05dc5db506f55c894268",
      ],
      [
        "1480_m36_death_notification_disclosure_integrity.sql",
        "1456_m36_death_notification_disclosure_integrity.sql",
        "db72f50bca94c0db6922a51eee08adb551487f6caa15828f913cb562542f31c2",
      ],
    ] as const;
    const migrationsDir = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../packages/db/migrations",
    );
    const correction = "1481_m36_death_notification_ack_actor.sql";
    const current = Object.fromEntries(
      [...aliases.map(([filename]) => filename), correction].map((filename) => [
        filename,
        readFileSync(join(migrationsDir, filename), "utf8"),
      ]),
    );
    const tracked = Object.fromEntries(
      aliases.map(([, legacy, productionChecksum]) => [legacy, productionChecksum]),
    );
    const db = fakeDb(tracked);

    const result = await applyMigrations(db, {
      migrationsDir: dirWith(current),
      strictOrphans: true,
    });

    expect(result).toMatchObject({ ran: [correction], pending: [correction], orphaned: [] });
    for (const [filename, legacy, productionChecksum] of aliases) {
      expect(db.query).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE _chartwarden_migration"),
        [filename, sha(current[filename] ?? ""), legacy],
      );
      expect(tracked[legacy]).toBe(productionChecksum);
    }
  });
});
