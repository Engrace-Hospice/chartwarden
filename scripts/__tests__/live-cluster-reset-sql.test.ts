// The lifecycle-live job resets its Postgres cluster before every script: a role one script leaves behind
// (chartwarden_destruction) breaks the next script's migrations 1139/1142.
import { describe, expect, it } from "vitest";
import { LIVE_DROP_ROLES } from "../../packages/db/migrations/__tests__/_live-roles";
import { LIVE_TEST_DATABASE, liveClusterResetSql } from "../live-cluster-reset-sql";

describe("liveClusterResetSql", () => {
  const sql = liveClusterResetSql();

  it("drops the test database before any role and recreates it last", () => {
    const dropDb = sql.indexOf(`DROP DATABASE IF EXISTS ${LIVE_TEST_DATABASE} WITH (FORCE);`);
    const firstRole = sql.indexOf("DROP OWNED BY");
    const create = sql.indexOf(`CREATE DATABASE ${LIVE_TEST_DATABASE};`);
    expect(dropDb).toBeGreaterThan(-1);
    expect(firstRole).toBeGreaterThan(dropDb);
    expect(create).toBeGreaterThan(sql.lastIndexOf("DROP ROLE"));
  });

  it("drops every role LIVE_DROP_ROLES names, in that order (login roles first)", () => {
    const positions = LIVE_DROP_ROLES.map((role) => sql.indexOf(`DROP ROLE ${role}'`));
    expect(positions.every((p) => p > -1)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("names the post-1139 and pre-1139 destruction roles migration 1142 trips over", () => {
    expect(sql).toContain("DROP ROLE chartwarden_destruction'");
    expect(sql).toContain("DROP ROLE wardenx_destruction'");
  });

  it("touches no database other than the test database", () => {
    expect(sql.match(/DROP DATABASE/g)).toHaveLength(1);
    expect(sql.match(/CREATE DATABASE/g)).toHaveLength(1);
  });

  it("refuses an identifier that could break out of the statement", () => {
    expect(() => liveClusterResetSql(["x'; DROP DATABASE postgres; --"])).toThrow(/unsafe/);
    expect(() => liveClusterResetSql(["ok"], "db; --")).toThrow(/unsafe/);
  });
});
