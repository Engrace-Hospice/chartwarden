/**
 * M32 AI invocation payloads sealed in the ring format — LIVE Postgres, as the real `chartwarden_app` role.
 *
 * The unit suites prove the cipher; this proves the three things only a database can:
 *   1. a ring-sealed payload is ACCEPTED by `ai_invocation` (bytea columns, 0116 triggers) on a real INSERT as
 *      the NOBYPASSRLS app role, and opens again under its own column label only;
 *   2. the 0116 immutability trigger still refuses a rewrite of a sealed payload (it freezes the request
 *      side), while the one legal post-hoc write (`hitl_outcome`) and the shred sentinel still work;
 *   3. another tenant's session reads none of it, and another tenant's key cannot open it.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m32:ai-payload-ring:live
 * Private throwaway Postgres only (this DROPs `public`). Without pgvector also set CHARTWARDEN_TEST_NO_PGVECTOR=1.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AI_PAYLOAD_COLUMNS,
  type AiPayloadColumn,
  createAiPayloadCipher,
} from "../src/modules/32-ai-platform/index";
import { appRoleConnectionString, dropLiveRoles } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");

const ORG_A = "11111111-1111-4111-8111-1111f321a001";
const ORG_B = "22222222-2222-4222-8222-2222f322b002";

const [CHART, PROMPT, RESPONSE] = AI_PAYLOAD_COLUMNS;
const PLAINTEXT: Record<AiPayloadColumn, string> = {
  [CHART]: "synthetic chart context",
  [PROMPT]: "synthetic prompt text",
  [RESPONSE]: "synthetic model response",
};

describe.skipIf(!DB_URL)("M32 ring-sealed AI payloads — LIVE Postgres as chartwarden_app", () => {
  let admin: Client;
  let app: Client;
  let capabilityId: string;
  let backendId: string;
  const keyA = randomBytes(32);
  const keyB = randomBytes(32);
  /** One DEK for both tenants: isolates the ORGANIZATION binding from the key difference. */
  const sharedKeys = {
    async dekForOrg() {
      return { version: "v1", key: keyA };
    },
    async dekForOrgVersion() {
      return { version: "v1", key: keyA };
    },
  };
  const perTenantKeys = (org: string) => ({
    async dekForOrg() {
      return { version: "v1", key: org === ORG_A ? keyA : keyB };
    },
    async dekForOrgVersion() {
      return { version: "v1", key: org === ORG_A ? keyA : keyB };
    },
  });
  const ring = createAiPayloadCipher(sharedKeys, { scheme: "ring" });
  const seeded: Record<string, { pe: string; location: string }> = {};

  async function applyMigrations() {
    const strip = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      let sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      if (strip) {
        sql = sql.replace(/^.*EXTENSION IF NOT EXISTS "?vector"?.*$/gm, "-- (vector stripped)");
        sql = sql.replace(/\bvector\(\d+\)/g, "text");
        sql = sql.replace(/^.*USING hnsw \(.*$/gm, "-- (hnsw stripped)");
      }
      await admin.query(sql);
    }
  }

  async function seedOrg(org: string, n: number) {
    const pe = (
      await admin.query(
        `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
         VALUES ($1,'00033${n}','PE','33345678${n}','enc','0930') RETURNING id`,
        [org],
      )
    ).rows[0].id as string;
    const location = (
      await admin.query(
        `INSERT INTO location (provider_entity_id, name, address_line1, city, state, postal_code, timezone)
         VALUES ($1,'Branch','1 Main St','Town','OR','97000','America/Los_Angeles') RETURNING id`,
        [pe],
      )
    ).rows[0].id as string;
    seeded[org] = { pe, location };
  }

  async function seedPlatform() {
    backendId = (
      await admin.query(
        `INSERT INTO ai_model_backend (backend_key, kind, vendor, model_family, model_version_pin,
           supported_modalities, context_window_tokens, max_output_tokens, supported_features,
           baa_reference, zdr_status, health_endpoint)
         VALUES ('anthropic-claude-opus-4-7','cloud','anthropic','claude','claude-opus-4-7-20260601',
           '["text"]'::jsonb, 200000, 4096, '{"streaming":true}'::jsonb,
           'BAA-2026-014','enabled','https://status.example/health') RETURNING id`,
      )
    ).rows[0].id as string;
    capabilityId = (
      await admin.query(
        `INSERT INTO ai_capability (capability_key, display_name, description, risk_tier, lifecycle_state,
           default_backend_key, allowed_backend_keys, fallback_chain_keys, current_prompt_template_key)
         VALUES ('hearthnote_layer2','HearthNote Layer 2','narrative enhancement','high','APPROVED',
           'anthropic-claude-opus-4-7','["anthropic-claude-opus-4-7"]'::jsonb,'[]'::jsonb,
           'hearthnote_enhancement_v1') RETURNING id`,
      )
    ).rows[0].id as string;
  }

  /** Seal the three payloads under the tenant's own key provider and INSERT them as the app role. */
  async function insertSealed(
    org: string,
  ): Promise<{ id: string; sealed: Record<string, Buffer> }> {
    const cipher = createAiPayloadCipher(perTenantKeys(org), { scheme: "ring" });
    const sealed: Record<string, Buffer> = {};
    for (const column of AI_PAYLOAD_COLUMNS) {
      sealed[column] = await cipher.encrypt(org, PLAINTEXT[column], column);
    }
    const s = seeded[org] as { pe: string; location: string };
    await app.query("SELECT set_config('app.org_id', $1, false)", [org]);
    const { rows } = await app.query(
      `INSERT INTO ai_invocation (organization_id, provider_entity_id, location_id, capability_id,
         capability_key, backend_id, backend_key, model_version_pin, actor_membership_id, actor_role,
         patient_id, consumer_context_ref, routing_decision, routing_reason, prompt_payload_cipher,
         response_payload_cipher, chart_context_cipher, input_token_count, output_token_count, status,
         zdr_confirmed)
       VALUES ($1,$2,$3,$4,'hearthnote_layer2',$5,'anthropic-claude-opus-4-7','claude-opus-4-7-20260601',
         gen_random_uuid(),'registered_nurse', gen_random_uuid(),'{"module":"m8"}'::jsonb,
         'primary','default',$6,$7,$8, 120, 45,'completed', true)
       RETURNING id`,
      [
        org,
        s.pe,
        s.location,
        capabilityId,
        backendId,
        sealed[PROMPT],
        sealed[RESPONSE],
        sealed[CHART],
      ],
    );
    return { id: rows[0].id as string, sealed };
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    await dropLiveRoles(admin);
    await applyMigrations();
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'org-a','A','A'),($2,'org-b','B','B')",
      [ORG_A, ORG_B],
    );
    await seedPlatform();
    await seedOrg(ORG_A, 1);
    await seedOrg(ORG_B, 2);
    // the real NOBYPASSRLS role over its own connection (asserts it is not a superuser or BYPASSRLS)
    app = new Client({ connectionString: await appRoleConnectionString(admin, DB_URL as string) });
    await app.connect();
  }, 180_000);

  afterAll(async () => {
    if (app) await app.end();
    if (admin) await admin.end();
  });

  it("accepts a ring-sealed payload on INSERT and reads it back under its own column only", async () => {
    const { id, sealed } = await insertSealed(ORG_A);
    const { rows } = await app.query(
      `SELECT prompt_payload_cipher, response_payload_cipher, chart_context_cipher
         FROM ai_invocation WHERE id = $1`,
      [id],
    );
    expect(rows).toHaveLength(1);
    const stored: Record<string, Buffer> = {
      [PROMPT]: rows[0].prompt_payload_cipher,
      [RESPONSE]: rows[0].response_payload_cipher,
      [CHART]: rows[0].chart_context_cipher,
    };
    for (const column of AI_PAYLOAD_COLUMNS) {
      const bytes = stored[column] as Buffer;
      expect(bytes.equals(sealed[column] as Buffer)).toBe(true);
      expect(bytes.toString("utf8").startsWith("v1:")).toBe(true);
      expect(bytes.toString("utf8")).not.toContain(PLAINTEXT[column]);
      expect(await ring.decrypt(ORG_A, bytes, column)).toBe(PLAINTEXT[column]);
      const other = AI_PAYLOAD_COLUMNS.find((c) => c !== column) as AiPayloadColumn;
      await expect(ring.decrypt(ORG_A, bytes, other)).rejects.toThrow();
    }
  });

  it("still refuses an application rewrite of a sealed payload, and still admits hitl_outcome and the shred", async () => {
    const { id, sealed } = await insertSealed(ORG_A);
    // swap two sealed columns: both are ring values, the trigger refuses any change to either
    await expect(
      app.query("UPDATE ai_invocation SET prompt_payload_cipher = $2 WHERE id = $1", [
        id,
        sealed[RESPONSE],
      ]),
    ).rejects.toThrow(/M32_INVOCATION_FROZEN_COLUMN/);
    await expect(
      app.query("UPDATE ai_invocation SET chart_context_cipher = $2 WHERE id = $1", [
        id,
        sealed[PROMPT],
      ]),
    ).rejects.toThrow(/M32_INVOCATION_FROZEN_COLUMN/);

    const hitl = await app.query("UPDATE ai_invocation SET hitl_outcome = 'edited' WHERE id = $1", [
      id,
    ]);
    expect(hitl.rowCount).toBe(1);

    const shred = await app.query(
      `UPDATE ai_invocation
          SET prompt_payload_cipher = ''::bytea, response_payload_cipher = NULL, chart_context_cipher = NULL
        WHERE id = $1`,
      [id],
    );
    expect(shred.rowCount).toBe(1);
    // the shredded row can no longer be opened (empty envelope is refused, never read)
    const { rows } = await app.query(
      "SELECT prompt_payload_cipher FROM ai_invocation WHERE id = $1",
      [id],
    );
    await expect(ring.decrypt(ORG_A, rows[0].prompt_payload_cipher, PROMPT)).rejects.toThrow();
  });

  it("shows another tenant none of it, and the other tenant's key and org label cannot open it", async () => {
    const a = await insertSealed(ORG_A);
    await app.query("SELECT set_config('app.org_id', $1, false)", [ORG_B]);
    const seenByB = await app.query("SELECT id FROM ai_invocation WHERE id = $1", [a.id]);
    expect(seenByB.rowCount).toBe(0);

    // with the tenant's own provider, org B's key does not open org A's value
    const bCipher = createAiPayloadCipher(perTenantKeys(ORG_B), { scheme: "ring" });
    await expect(bCipher.decrypt(ORG_B, a.sealed[PROMPT] as Buffer, PROMPT)).rejects.toThrow();
    // even with the SAME key for both tenants, the organization is bound into the value
    await expect(ring.decrypt(ORG_B, a.sealed[PROMPT] as Buffer, PROMPT)).rejects.toThrow();
    expect(await ring.decrypt(ORG_A, a.sealed[PROMPT] as Buffer, PROMPT)).toBe(PLAINTEXT[PROMPT]);
  });
});
