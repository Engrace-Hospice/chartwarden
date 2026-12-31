#!/usr/bin/env bun
/**
 * ChartWarden — SQL that returns a live-suite Postgres cluster to the state a fresh container is in.
 * ---------------------------------------------------------------------------------------------------
 * The `lifecycle-live` job runs several suite scripts against ONE container. Roles are cluster-global and
 * outlive `DROP SCHEMA public CASCADE`, so a script that leaves `chartwarden_destruction` behind makes the
 * next script's migrations fail (1139 keeps the `wardenx_destruction` alias, 1142 then dies with
 * "non-function objects still reference wardenx_destruction"). The job therefore pipes this SQL into the
 * container's `psql` (connected to the `postgres` maintenance database) before EVERY script:
 *
 *   bun scripts/live-cluster-reset-sql.ts | docker exec -i <container> psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d postgres
 *
 * It drops and recreates the test database, then drops every role in `LIVE_DROP_ROLES` (the one list every
 * live suite shares; `live-roles-canonical.test.ts` keeps it complete). The container holds no other
 * database, and the statements name `chartwarden_test` only: never run this against a shared cluster.
 */
import { LIVE_DROP_ROLES } from "../packages/db/migrations/__tests__/_live-roles";

/** The database the lifecycle job's container is created with (`POSTGRES_DB`) and the suites connect to. */
export const LIVE_TEST_DATABASE = "chartwarden_test";

export function liveClusterResetSql(
  roles: readonly string[] = LIVE_DROP_ROLES,
  database: string = LIVE_TEST_DATABASE,
): string {
  for (const name of [database, ...roles]) {
    if (!/^[a-z][a-z0-9_]*$/.test(name))
      throw new Error(`unsafe identifier in the reset SQL: ${name}`);
  }
  const dropRoles = roles.map(
    (role) =>
      `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN ` +
      `EXECUTE 'DROP OWNED BY ${role} CASCADE'; EXECUTE 'DROP ROLE ${role}'; END IF; END $$;`,
  );
  return [
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}' AND pid <> pg_backend_pid();`,
    `DROP DATABASE IF EXISTS ${database} WITH (FORCE);`,
    // Roles only after the database is gone, so nothing in it still depends on them.
    ...dropRoles,
    `CREATE DATABASE ${database};`,
    "",
  ].join("\n");
}

if (import.meta.main) process.stdout.write(liveClusterResetSql());
