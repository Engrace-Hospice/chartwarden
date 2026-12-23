import { randomBytes, randomUUID } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { argon2idHash } from "@chartwarden/auth";
import { Client } from "pg";

const DATABASE_NAME = process.env.CHARTWARDEN_BIL_UAT_DATABASE_NAME;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const EXPECTED_PORT = process.env.CHARTWARDEN_POSTGRES_HOST_PORT;
const CREDENTIALS_PATH = process.env.CHARTWARDEN_SEED_CREDENTIALS_FILE;
const DOMAIN_FILE = process.env.CHARTWARDEN_BIL_UAT_DOMAIN_FILE;

function refuse(message: string): never {
  throw new Error(message);
}

async function main(): Promise<void> {
  if (
    process.env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1" ||
    process.env.NODE_ENV !== "development" ||
    !DATABASE_NAME ||
    !/^chartwarden_biluat1c_[a-f0-9]{8}$/.test(DATABASE_NAME) ||
    !ADMIN_URL ||
    !EXPECTED_PORT ||
    !CREDENTIALS_PATH
  ) {
    refuse("browser actor provisioning requires the task-owned Billing UAT environment");
  }
  const domain = DOMAIN_FILE
    ? (JSON.parse(await readFile(DOMAIN_FILE, "utf8")) as {
        organizationId?: unknown;
        providerEntityId?: unknown;
      })
    : null;
  if (
    domain &&
    (typeof domain.organizationId !== "string" || typeof domain.providerEntityId !== "string")
  ) {
    refuse("the task-owned Billing UAT provider identity is unavailable");
  }
  const providerEntityId = domain?.providerEntityId;
  const organizationId = domain?.organizationId;
  const connection = new URL(ADMIN_URL);
  if (
    connection.protocol !== "postgres:" ||
    connection.hostname !== "127.0.0.1" ||
    connection.port !== EXPECTED_PORT ||
    connection.pathname !== `/${DATABASE_NAME}` ||
    connection.username !== "postgres"
  ) {
    refuse("browser actor database URL does not match the task-owned loopback database identity");
  }

  const suffix = randomBytes(5).toString("hex");
  const email = `billing.uat.${suffix}@chartwarden.local`;
  const password = `Wx-${randomBytes(18).toString("base64url")}-Zq9!`;
  const userId = randomUUID();
  const membershipId = randomUUID();
  const client = new Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    await client.query("BEGIN");
    const identity = await client.query<{
      database_name: string;
      role_name: string;
      app_bypass: boolean | null;
      organization_id: string | null;
      source_user_id: string | null;
      source_membership_id: string | null;
      role_id: string | null;
      role_category: string | null;
      source_provider_entity_id: string | null;
      target_provider_active: boolean | null;
      target_provider_organization_id: string | null;
    }>(
      `SELECT current_database() AS database_name, current_user AS role_name,
              (SELECT rolbypassrls FROM pg_roles WHERE rolname='chartwarden_app') AS app_bypass,
              o.id AS organization_id, u.id AS source_user_id, m.id AS source_membership_id,
              r.id AS role_id, r.category::text AS role_category,
              m.default_provider_entity_id AS source_provider_entity_id,
              p.status='active' AS target_provider_active,
              p.organization_id AS target_provider_organization_id
       FROM organization o
       LEFT JOIN "user" u ON u.email='billing.uat@chartwarden.local' AND u.status='active'
       LEFT JOIN membership m ON m.user_id=u.id AND m.organization_id=o.id AND m.status='active'
       LEFT JOIN membership_role mr ON mr.membership_id=m.id AND mr.organization_id=o.id
       LEFT JOIN role r ON r.id=mr.role_id AND r.organization_id=o.id AND r.key='billing_manager' AND r.enabled=true
       LEFT JOIN provider_entity p ON p.id=$1 AND p.organization_id=o.id
       WHERE o.slug='juniper-valley-hospice-uat' AND ($2::uuid IS NULL OR o.id=$2)
       FOR SHARE OF o`,
      [
        typeof providerEntityId === "string" ? providerEntityId : null,
        typeof organizationId === "string" ? organizationId : null,
      ],
    );
    if (identity.rowCount !== 1)
      refuse("fictional Billing UAT organization or source actor is missing or ambiguous");
    const row = identity.rows[0];
    if (!row) refuse("fictional Billing UAT identity query returned no row");
    if (
      row.database_name !== DATABASE_NAME ||
      row.role_name !== "postgres" ||
      row.app_bypass !== false ||
      !row.organization_id ||
      !row.source_user_id ||
      !row.source_membership_id ||
      !row.role_id ||
      row.role_category !== "billing_finance" ||
      (typeof providerEntityId === "string" &&
        (row.target_provider_active !== true ||
          row.target_provider_organization_id !== row.organization_id))
    ) {
      refuse(
        "task database, restricted application role, or billing-only source membership failed verification",
      );
    }
    const roleCount = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM membership_role WHERE organization_id=$1 AND membership_id=$2`,
      [row.organization_id, row.source_membership_id],
    );
    if (roleCount.rows[0]?.count !== "1")
      refuse("source UAT actor has unexpected additional role grants");

    const passwordHash = await argon2idHash(password);
    await client.query(
      `INSERT INTO "user" (id,email,username,name,email_verified,status,credential_state)
       VALUES ($1,$2,$3,'Morgan UAT Billing',true,'active','active')`,
      [userId, email, `billing.uat.${suffix}`],
    );
    await client.query(
      `INSERT INTO account (user_id,provider_id,account_id,password_hash)
       VALUES ($1,'credential',$2,$3)`,
      [userId, userId, passwordHash],
    );
    await client.query(
      `INSERT INTO membership (id,user_id,organization_id,status,default_location_ids,default_provider_entity_id,accepted_at)
       SELECT $1,$2,organization_id,'active',default_location_ids,COALESCE($5,default_provider_entity_id),now()
       FROM membership WHERE id=$3 AND organization_id=$4`,
      [
        membershipId,
        userId,
        row.source_membership_id,
        row.organization_id,
        typeof providerEntityId === "string" ? providerEntityId : null,
      ],
    );
    await client.query(
      `INSERT INTO membership_role (organization_id,membership_id,role_id,scope,granted_by,expires_at)
       SELECT organization_id,$1,role_id,
              CASE WHEN $5::uuid IS NULL THEN scope
                   ELSE jsonb_build_object('providerEntityIds', jsonb_build_array($5::text)) END,
              granted_by,expires_at
       FROM membership_role WHERE membership_id=$2 AND organization_id=$3 AND role_id=$4`,
      [
        membershipId,
        row.source_membership_id,
        row.organization_id,
        row.role_id,
        typeof providerEntityId === "string" ? providerEntityId : null,
      ],
    );
    await client.query("COMMIT");

    const priorCredentials = await readFile(CREDENTIALS_PATH, "utf8").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    });
    // seed-domain stores separately authenticated fictional clinical actors in this task-private
    // file. Replacing it with the billing-only browser account made later clinical handoff runs
    // unable to authenticate those actors (and could leave their database password hashes out of
    // sync with the recoverable fixture credentials). Preserve only account-shaped table rows;
    // no caller can supply this path outside the verified task-owned runtime above.
    const preservedCredentialRows = priorCredentials
      .split(/\r?\n/)
      .filter((line) => /^\|\s*[^|]+\s*\|\s*`[^`]+`\s*\|\s*`[^`]+`\s*\|/.test(line));
    const credentials = [
      "# Task-local Billing UAT browser identities",
      "",
      `> Fictional accounts for disposable database ${DATABASE_NAME}; never use outside this runtime.`,
      "",
      "| Role | Email | Password | Permissions | Username |",
      "|---|---|---|---|---|",
      ...preservedCredentialRows,
      `| Billing UAT Operator | \`${email}\` | \`${password}\` | inherited billing_manager only | \`billing.uat.${suffix}\` |`,
      "",
    ].join("\n");
    await writeFile(CREDENTIALS_PATH, credentials, { mode: 0o600 });
    await chmod(CREDENTIALS_PATH, 0o600);
    console.log(
      "Provisioned a fresh fictional billing-only browser actor in the task-owned database.",
    );
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(
    `Billing UAT browser actor provisioning failed: ${error instanceof Error ? error.message : "unknown error"}`,
  );
  process.exitCode = 1;
});
