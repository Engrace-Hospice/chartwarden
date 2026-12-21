import { randomBytes } from "node:crypto";
import { Client } from "pg";
import {
  createS3ObjectStore,
  createS3TenantStorageProvisioner,
  s3ObjectStoreConfigFromEnv,
} from "../../apps/backend/src/modules/22-documents/seams";

const expectedDatabase = process.env.CHARTWARDEN_BIL_UAT_DATABASE_NAME;
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (
  !expectedDatabase ||
  !/^chartwarden_biluat1c_[a-f0-9]{8}$/.test(expectedDatabase) ||
  !adminUrl
) {
  throw new Error(
    "storage verification requires the exact task-owned Billing UAT database identity",
  );
}

const db = new Client({ connectionString: adminUrl });
await db.connect();
const identity = await db.query<{
  database_name: string;
  role_name: string;
  organization_id: string;
}>(
  `SELECT current_database() AS database_name, current_user AS role_name,
          (SELECT id FROM organization WHERE slug='juniper-valley-hospice-uat') AS organization_id`,
);
await db.end();
const actual = identity.rows[0];
if (
  !actual ||
  actual.database_name !== expectedDatabase ||
  actual.role_name !== "postgres" ||
  !actual.organization_id
) {
  throw new Error(
    "storage verification refused a mismatched database or missing fictional UAT tenant",
  );
}

const config = s3ObjectStoreConfigFromEnv(process.env);
if (config?.requireServerSideEncryption !== true) {
  throw new Error(
    "task-owned RustFS application credentials or required server-side encryption are unavailable",
  );
}
const store = createS3ObjectStore(config);
const provisioner = createS3TenantStorageProvisioner(config);
const bucket = `tenant-${actual.organization_id}`;
const key = `bil-uat1d/runtime-probe-${randomBytes(6).toString("hex")}.txt`;
const bytes = new TextEncoder().encode(
  "ChartWarden disposable Billing UAT storage probe; fictional, non-PHI.",
);

const provisioned = await provisioner.ensureTenantPrefixes({
  organizationId: actual.organization_id,
  prefixes: ["bil-uat1d/"],
});
if (provisioned.bucket !== bucket)
  throw new Error("tenant storage adapter resolved an unexpected bucket identity");

const written = await store.putObject({
  bucket,
  objectKey: key,
  bytes,
  mimeType: "text/plain",
});
const metadata = await store.inspectObject({ bucket, objectKey: key });
if (
  !metadata ||
  metadata.byteSize !== bytes.byteLength ||
  metadata.sha256Hex !== written.sha256Hex ||
  metadata.serverSideEncryption !== "AES256"
) {
  throw new Error("protected object read-back did not match the encrypted write metadata");
}

const anonymous = await fetch(`${config.endpoint}/${bucket}/${key}`);
if (anonymous.ok) throw new Error("RustFS exposed a task-owned object without authentication");

const invalidIdentity = createS3ObjectStore({
  ...config,
  accessKeyId: "uatd-invalid-identity",
  secretAccessKey: randomBytes(32).toString("base64url"),
});
let invalidRefused = false;
try {
  await invalidIdentity.inspectObject({ bucket, objectKey: key });
} catch {
  invalidRefused = true;
}
if (!invalidRefused) throw new Error("RustFS accepted an unprovisioned application identity");

await store.destroyAllVersions({ bucket, objectKey: key, organizationId: actual.organization_id });
if (await store.inspectObject({ bucket, objectKey: key })) {
  throw new Error("protected storage probe cleanup did not remove all object versions");
}

console.log(
  JSON.stringify({
    adapter: "ChartWarden M22 S3 object-store adapter",
    taskTenantBucket: "tenant-<fictional-org-id>",
    encryptedWriteAndMetadataReadBack: true,
    anonymousReadRefused: true,
    invalidApplicationIdentityRefused: true,
    probeRemoved: true,
  }),
);
