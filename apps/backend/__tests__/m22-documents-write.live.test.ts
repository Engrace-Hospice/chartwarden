/**
 * M22L — the Drizzle Documents write lifecycle, proven against real Postgres.
 *
 * Drives the writes as the NOBYPASSRLS `chartwarden_app` role over the M22-owned `documents/*` tables under
 * `withOrgContext`: document upload + the append-only version ledger, tag add/remove + legal-hold guard, patch,
 * intake batch upload + classify-confirm + the extraction review machine (open / record-decision / bulk-approve
 * / resolve-discrepancy / complete / abandon / discard), tenant-overlay publish (§2.5 optimistic concurrency),
 * and render retry. M22 route writes emit NO producer outbox event (M22's outbox is the CONSUMER-side render
 * handshake), so — unlike M6–M18 — there is no publisher to bind. RLS is exercised end-to-end.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m22:write:live
 * For a local PG without pgvector: also set CHARTWARDEN_TEST_NO_PGVECTOR=1.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createDbClient } from "@chartwarden/db";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbDocumentBackend } from "../src/modules/22-documents/documents-route-service-db";
import { createServerUploadService } from "../src/modules/22-documents/routes/server-upload";
import { createVerifiedUploadService } from "../src/modules/22-documents/routes/verified-upload";
import type { ObjectStorePort } from "../src/modules/22-documents/seams/store";
import { createInMemoryObjectStore } from "../src/modules/22-documents/seams/store";
import { renderQueuedFormFillsForOrg } from "../src/modules/22-documents/workers/form-render-worker";
import { rotateIntakeRetentionForOrg } from "../src/modules/22-documents/workers/retention-rotation-worker";
import { LIVE_DROP_ROLES } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
/** The migration that keeps provenance metadata out of the document and upload audit images. */
const DOCUMENT_AUDIT_SCRUB_MIGRATION = "1611_m22_document_provenance_audit_scrub.sql";
const ORG_A = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";
const MEMBER = "33333333-3333-3333-3333-333333333333"; // document created_by etc. carry no FK — literal ok
const PATIENT = "44444444-4444-4444-4444-444444444444";
const ADMISSION = "55555555-5555-4555-8555-555555555555";
const PATIENT_OTHER = "44444444-4444-4444-8444-444444444445";
const REFERRAL = "66666666-6666-4666-8666-666666666666";
const MEMBERSHIP = "77777777-7777-4777-8777-777777777777";
/** GAP-039 — every write carries BOTH ids: the audit actor (`user.id`, FK-checked by audit_event)
 *  and the membership the `*_by_membership_id` columns record. */
const ACTOR = { userId: MEMBER, membershipId: MEMBERSHIP };

describe.skipIf(!DB_URL)("M22 Documents write lifecycle — LIVE Postgres (M22L)", () => {
  let admin: Client;
  let handle: ReturnType<typeof createDbClient>;
  let svc: ReturnType<typeof createDbDocumentBackend>["service"];
  let verifiedUpload: ReturnType<typeof createVerifiedUploadService>;
  let lastStagedObject: { bucket: string; objectKey: string } | null = null;
  const objectMetadata = new Map<
    string,
    { byteSize: number; mimeType: string; sha256Hex: string }
  >();
  const tmpl: Record<string, { templateId: string; versionId: string }> = {};

  async function resetSchema() {
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of ROLES)
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
  }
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

  /** Seed a document + v1 directly (for the tag/patch/legal-hold tests that need an existing doc). */
  async function seedDocument(org: string): Promise<string> {
    return (
      await admin.query(
        `INSERT INTO document (organization_id, patient_id, retention_class, source_kind, aggregate_type,
           title, created_by_membership_id)
         VALUES ($1,$2,'clinical_record','user_upload','other','Seed doc',$3) RETURNING id`,
        [org, PATIENT, MEMBER],
      )
    ).rows[0].id as string;
  }
  const OVERLAY = {
    branding: { letterhead: { orgName: "Acme Hospice", addressLines: ["1 Main St"] } },
    stateAddendum: { stateCode: "OR", addendumText: "Oregon addendum" },
  } as const;

  /** `openReview` needs `extraction_complete` (f61b1bcc6), the extraction worker's output; a seeded batch starts `uploaded` unless the case says so. */
  async function seedBatch(org: string, status = "uploaded"): Promise<string> {
    return (
      await admin.query(
        `INSERT INTO intake_upload_batch (organization_id, patient_id, initial_document_id, source_channel,
           uploaded_by_membership_id, correlation_id, status)
         VALUES ($1,$2,gen_random_uuid(),'fax',$3,gen_random_uuid(),$4::intake_batch_status) RETURNING id`,
        [org, PATIENT, MEMBER, status],
      )
    ).rows[0].id as string;
  }

  /**
   * What the intake workers do once a batch's extraction jobs finish and its identity check has run (a batch with a patient
   * target cannot complete a review while `identity_status` is unchecked, 32d7112f4): the production service has no route for it.
   */
  async function completeExtraction(batchId: string): Promise<void> {
    await admin.query(
      "UPDATE intake_upload_batch SET status='extraction_complete', identity_status='match' WHERE id=$1 AND status='classifier_complete'",
      [batchId],
    );
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetSchema();
    await applyMigrations();
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'org-a','A','A'),($2,'org-b','B','B')",
      [ORG_A, ORG_B],
    );
    await admin.query(`INSERT INTO "user" (id,email) VALUES ($1,'m22w@x.test')`, [MEMBER]);
    // #641 — /links now checks the patient exists in the org (admission agreement is the route's seam check).
    for (const [pid, mrn] of [
      [PATIENT, "MRN-M22-1"],
      [PATIENT_OTHER, "MRN-M22-2"],
    ] as const) {
      await admin.query(
        `INSERT INTO patient (id,organization_id,mrn,legal_first_name,legal_last_name,dob,sex_assigned_at_birth,status)
         VALUES ($1,$2,$3,'Doc','Link','1990-01-01','M','active')`,
        [pid, ORG_A, mrn],
      );
    }
    // Platform form-template + version (form_template* is platform reference; admin can seed).
    const templateId = (
      await admin.query(
        `INSERT INTO form_template (template_key, aggregate_type, title, render_engine, retention_class)
         VALUES ('election_statement','election_statement','Election Statement','react_pdf','compliance') RETURNING id`,
      )
    ).rows[0].id as string;
    const versionId = (
      await admin.query(
        `INSERT INTO form_template_version (template_id, version_label, source_path, payload_schema, status)
         VALUES ($1,'v1.0.0','tpl/election_v1.tsx','{}'::jsonb,'published') RETURNING id`,
        [templateId],
      )
    ).rows[0].id as string;
    await admin.query("UPDATE form_template SET published_active_version_id=$1 WHERE id=$2", [
      versionId,
      templateId,
    ]);
    tmpl.election = { templateId, versionId };

    await admin.query("ALTER ROLE chartwarden_app LOGIN PASSWORD 'chartwarden_app_test'");
    const runtimeUrl = new URL(DB_URL as string);
    runtimeUrl.username = "chartwarden_app";
    runtimeUrl.password = "chartwarden_app_test";
    handle = createDbClient({
      connectionString: runtimeUrl.toString(),
    });
    svc = createDbDocumentBackend(handle.db).service;
    const objects: ObjectStorePort = {
      async putObject() {
        throw new Error("not used by direct-upload test");
      },
      async presignUpload({ bucket, objectKey, mimeType, sha256Hex }) {
        lastStagedObject = { bucket, objectKey };
        return {
          url: `https://object.invalid/${bucket}/${objectKey}`,
          headers: { "content-type": mimeType, "x-amz-checksum-sha256": sha256Hex },
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
        };
      },
      async inspectObject({ bucket, objectKey }) {
        return objectMetadata.get(`${bucket}/${objectKey}`) ?? null;
      },
      async presign() {
        throw new Error("not used by direct-upload test");
      },
      async destroyAllVersions({ bucket, objectKey }) {
        objectMetadata.delete(`${bucket}/${objectKey}`);
      },
    };
    verifiedUpload = createVerifiedUploadService({
      db: handle.db,
      objects,
      referralReader: {
        async canAccessReferral(input) {
          return input.organizationId === ORG_A && input.referralId === REFERRAL;
        },
      },
    });
  }, 180_000);

  afterAll(async () => {
    await handle?.close();
    if (admin) await admin.end();
  });

  it("verified direct upload creates v1 only after HEAD verification; completion replay is idempotent", async () => {
    const sha256Hex = "a".repeat(64);
    const initiated = await verifiedUpload.initiate({
      organizationId: ORG_A,
      userId: MEMBER,
      membershipId: MEMBER,
      input: {
        mode: "new_document",
        targetDocumentId: null,
        patientId: PATIENT,
        admissionId: null,
        retentionClass: "clinical_record",
        aggregateType: "other",
        aggregateId: null,
        title: "Care plan PDF",
        patientFacing: false,
        mimeType: "application/pdf",
        byteSize: 4096,
        sha256Hex,
      },
    });
    expect(initiated.uploadUrl).toContain(initiated.uploadId);
    expect(
      (await admin.query("SELECT count(*)::int AS n FROM document WHERE title='Care plan PDF'"))
        .rows[0].n,
    ).toBe(0);
    if (!lastStagedObject) throw new Error("presign did not capture staged object");
    objectMetadata.set(`${lastStagedObject.bucket}/${lastStagedObject.objectKey}`, {
      byteSize: 4096,
      mimeType: "application/pdf",
      sha256Hex,
    });

    const completed = await verifiedUpload.complete({
      organizationId: ORG_A,
      userId: MEMBER,
      membershipId: MEMBER,
      uploadId: initiated.uploadId,
    });
    expect(completed.versionNumber).toBe(1);
    await expect(
      verifiedUpload.complete({
        organizationId: ORG_A,
        userId: MEMBER,
        membershipId: MEMBER,
        uploadId: initiated.uploadId,
      }),
    ).resolves.toEqual(completed);

    const v2Initiated = await verifiedUpload.initiate({
      organizationId: ORG_A,
      userId: MEMBER,
      membershipId: MEMBER,
      input: {
        mode: "new_version",
        targetDocumentId: completed.documentId,
        patientId: PATIENT,
        admissionId: null,
        retentionClass: "clinical_record",
        aggregateType: "other",
        aggregateId: null,
        title: "Care plan PDF corrected",
        patientFacing: false,
        mimeType: "application/pdf",
        byteSize: 8192,
        sha256Hex,
      },
    });
    if (!lastStagedObject) throw new Error("presign did not capture staged object");
    objectMetadata.set(`${lastStagedObject.bucket}/${lastStagedObject.objectKey}`, {
      byteSize: 8192,
      mimeType: "application/pdf",
      sha256Hex,
    });
    const v2 = await verifiedUpload.complete({
      organizationId: ORG_A,
      userId: MEMBER,
      membershipId: MEMBER,
      uploadId: v2Initiated.uploadId,
    });
    expect(v2.documentId).toBe(completed.documentId);
    expect(v2.versionNumber).toBe(2);

    const doc = await svc.getDocument(ORG_A, completed.documentId);
    expect(doc.versionsCount).toBe(2);
    const versions = await svc.listVersions(ORG_A, completed.documentId, undefined, 100);
    expect(versions.items.map((v) => v.versionNumber).sort()).toEqual([1, 2]);
    const { rows } = await admin.query("SELECT active_version_id FROM document WHERE id=$1", [
      completed.documentId,
    ]);
    expect(rows[0].active_version_id).toBe(v2.versionId);
  });

  it("#1410: a new version is not written when the target moved to another patient after initiate", async () => {
    const documentId = await seedDocument(ORG_A);
    const sha256Hex = "b".repeat(64);
    const { uploadId } = await verifiedUpload.initiate({
      organizationId: ORG_A,
      userId: MEMBER,
      membershipId: MEMBER,
      input: {
        mode: "new_version",
        targetDocumentId: documentId,
        patientId: PATIENT,
        admissionId: null,
        retentionClass: "clinical_record",
        aggregateType: "other",
        aggregateId: null,
        title: "Late version",
        patientFacing: false,
        mimeType: "application/pdf",
        byteSize: 10,
        sha256Hex,
      },
    });
    if (!lastStagedObject) throw new Error("presign did not capture staged object");
    objectMetadata.set(`${lastStagedObject.bucket}/${lastStagedObject.objectKey}`, {
      byteSize: 10,
      mimeType: "application/pdf",
      sha256Hex,
    });
    await admin.query("UPDATE document SET patient_id=$2 WHERE id=$1", [documentId, PATIENT_OTHER]);
    await expect(
      verifiedUpload.complete({
        organizationId: ORG_A,
        userId: MEMBER,
        membershipId: MEMBER,
        uploadId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { rows } = await admin.query(
      "SELECT count(*)::int AS n FROM document_version WHERE document_id=$1",
      [documentId],
    );
    expect(rows[0].n).toBe(0);
  });

  it("#1410: a hold placed during the upload refuses complete; an abort racing complete does not destroy the file", async () => {
    const documentId = await seedDocument(ORG_A);
    const sha256Hex = "c".repeat(64);
    const stage = async () => {
      const { uploadId } = await verifiedUpload.initiate({
        organizationId: ORG_A,
        userId: MEMBER,
        membershipId: MEMBER,
        input: {
          mode: "new_version",
          targetDocumentId: documentId,
          patientId: PATIENT,
          admissionId: null,
          retentionClass: "clinical_record",
          aggregateType: "other",
          aggregateId: null,
          title: "Held version",
          patientFacing: false,
          mimeType: "application/pdf",
          byteSize: 10,
          sha256Hex,
        },
      });
      if (!lastStagedObject) throw new Error("presign did not capture staged object");
      const key = `${lastStagedObject.bucket}/${lastStagedObject.objectKey}`;
      objectMetadata.set(key, { byteSize: 10, mimeType: "application/pdf", sha256Hex });
      return {
        args: { organizationId: ORG_A, userId: MEMBER, membershipId: MEMBER, uploadId },
        key,
      };
    };

    // abort waits on the row lock `complete` holds, then sees the committed status
    const raced = await stage();
    await admin.query("BEGIN");
    await admin.query("SELECT id FROM document_upload WHERE id=$1 FOR UPDATE", [
      raced.args.uploadId,
    ]);
    const aborting = expect(verifiedUpload.abort(raced.args)).rejects.toMatchObject({
      code: "UPLOAD_NOT_ABORTABLE",
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const winner = (
      await admin.query(
        "INSERT INTO document_version (organization_id, document_id, version_number, object_key, mime_type, byte_size, sha256_hex, uploaded_by_kind) VALUES ($1,$2,'1','raced','application/pdf','10',$3,'system') RETURNING id",
        [ORG_A, documentId, sha256Hex],
      )
    ).rows[0].id;
    await admin.query(
      "UPDATE document_upload SET status='completed', completed_document_id=$2, completed_version_id=$3, completed_at=now() WHERE id=$1",
      [raced.args.uploadId, documentId, winner],
    );
    await admin.query("COMMIT");
    await aborting;
    expect(objectMetadata.has(raced.key)).toBe(true);

    const held = await stage();
    await admin.query(
      "INSERT INTO document_legal_hold (organization_id, document_id, legal_hold_event_id) VALUES ($1,$2,gen_random_uuid())",
      [ORG_A, documentId],
    );
    await expect(verifiedUpload.complete(held.args)).rejects.toMatchObject({
      code: "DOCUMENT_IMMUTABLE",
    });
  });

  // ADR-0109 D10 (PR 3) — the grief-library video policy and the new_version target rules.
  it("a library video completes only when its first bytes carry an MP4 ftyp box; a new version must match its target's type and patient; a library file is fixed", async () => {
    const heads = new Map<string, Uint8Array>();
    const mp4Head = Uint8Array.from([
      0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    ]);
    const pdfHead = new TextEncoder().encode("%PDF-1.7\n%abc");
    const presignedLengths: (number | undefined)[] = [];
    const objects = {
      async putObject() {
        throw new Error("not used");
      },
      async presignUpload(args: {
        bucket: string;
        objectKey: string;
        mimeType: string;
        sha256Hex: string;
        contentLength?: number;
      }) {
        lastStagedObject = { bucket: args.bucket, objectKey: args.objectKey };
        presignedLengths.push(args.contentLength);
        return {
          url: `https://object.invalid/${args.bucket}/${args.objectKey}`,
          headers: { "content-type": args.mimeType },
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
        };
      },
      async inspectObject({ bucket, objectKey }: { bucket: string; objectKey: string }) {
        return objectMetadata.get(`${bucket}/${objectKey}`) ?? null;
      },
      async presign() {
        throw new Error("not used");
      },
      async destroyAllVersions({ bucket, objectKey }: { bucket: string; objectKey: string }) {
        objectMetadata.delete(`${bucket}/${objectKey}`);
      },
      async getObject({ bucket, objectKey }: { bucket: string; objectKey: string }) {
        return heads.get(`${bucket}/${objectKey}`) ?? null;
      },
    };
    const video = createVerifiedUploadService({
      db: handle.db,
      objects: objects as never,
      reader: objects as never,
    });
    const sha256Hex = "b".repeat(64);
    const libraryInput = {
      mode: "new_document" as const,
      targetDocumentId: null,
      patientId: null,
      admissionId: null,
      retentionClass: "bereavement" as const,
      aggregateType: "bereavement_library_item" as const,
      aggregateId: null,
      title: "Library video",
      patientFacing: true,
      mimeType: "video/mp4",
      byteSize: 40_000_000,
      sha256Hex,
    };
    const stage = async (head: Uint8Array) => {
      const started = await video.initiate({
        organizationId: ORG_A,
        ...ACTOR,
        input: libraryInput,
      });
      if (!lastStagedObject) throw new Error("no staged object");
      const key = `${lastStagedObject.bucket}/${lastStagedObject.objectKey}`;
      objectMetadata.set(key, { byteSize: 40_000_000, mimeType: "video/mp4", sha256Hex });
      heads.set(key, head);
      return started.uploadId;
    };
    // the declared size is signed into the PUT
    const okId = await stage(mp4Head);
    expect(presignedLengths.at(-1)).toBe(40_000_000);
    const done = await video.complete({ organizationId: ORG_A, ...ACTOR, uploadId: okId });
    expect(done.versionNumber).toBe(1);
    // a renamed PDF is refused at complete, and the object is destroyed
    const badId = await stage(pdfHead);
    await expect(
      video.complete({ organizationId: ORG_A, ...ACTOR, uploadId: badId }),
    ).rejects.toMatchObject({
      code: "UPLOAD_INTEGRITY_MISMATCH",
    });
    // video is the library's alone; a library document never names a patient
    await expect(
      video.initiate({
        organizationId: ORG_A,
        ...ACTOR,
        input: { ...libraryInput, aggregateType: "other" },
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });
    await expect(
      video.initiate({
        organizationId: ORG_A,
        ...ACTOR,
        input: { ...libraryInput, patientId: PATIENT },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    // new_version: a video onto a PATIENT document (declaring the library type to get the video rule) is refused: the target's type decides
    const patientDoc = (
      await admin.query(
        "SELECT id FROM document WHERE organization_id=$1 AND patient_id=$2 LIMIT 1",
        [ORG_A, PATIENT],
      )
    ).rows[0].id as string;
    await expect(
      video.initiate({
        organizationId: ORG_A,
        ...ACTOR,
        input: { ...libraryInput, mode: "new_version", targetDocumentId: patientDoc },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    // and the published library file cannot be replaced through the generic path
    await expect(
      video.initiate({
        organizationId: ORG_A,
        ...ACTOR,
        input: { ...libraryInput, mode: "new_version", targetDocumentId: done.documentId },
      }),
    ).rejects.toMatchObject({ code: "DOCUMENT_LIBRARY_IMMUTABLE" });

    // the DB layer refuses every metadata write too (no route guard needed): a PATCH, a link onto a patient, a tag
    for (const write of [
      () => svc.patchDocument(ORG_A, ACTOR, done.documentId, { title: "Renamed" }),
      () => svc.linkDocument(ORG_A, ACTOR, done.documentId, { patientId: PATIENT }),
      () =>
        svc.addTag(ORG_A, ACTOR, done.documentId, {
          tagKind: "free",
          tagKey: "k",
          tagValue: "v",
        } as never),
    ]) {
      await expect(write()).rejects.toMatchObject({ code: "DOCUMENT_LIBRARY_IMMUTABLE" });
    }
    expect(
      (await admin.query("SELECT patient_id, title FROM document WHERE id=$1", [done.documentId]))
        .rows[0],
    ).toEqual({ patient_id: null, title: "Library video" });
    // an intake batch never adopts a library (or an internal-only) document as its source
    await expect(
      svc.uploadBatch(ORG_A, ACTOR, {
        patientId: PATIENT,
        documentId: done.documentId,
        sourceChannel: "fax",
      }),
    ).rejects.toMatchObject({ code: "DOCUMENT_LIBRARY_IMMUTABLE" });
  });

  it("verified upload accepts referral DOCX provenance and later links the same document to patient/admission", async () => {
    await admin.query(
      `INSERT INTO referral (id, organization_id, patient_name_at_receipt, source_channel)
       VALUES ($1,$2,'Unknown Patient','fax')
       ON CONFLICT (id) DO NOTHING`,
      [REFERRAL, ORG_A],
    );
    const sha256Hex = "b".repeat(64);
    const initiated = await verifiedUpload.initiate({
      organizationId: ORG_A,
      userId: MEMBER,
      membershipId: MEMBER,
      input: {
        mode: "new_document",
        targetDocumentId: null,
        patientId: null,
        admissionId: null,
        retentionClass: "intake_artifact",
        aggregateType: "referral",
        aggregateId: REFERRAL,
        title: "Referral packet DOCX",
        patientFacing: false,
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        byteSize: 2048,
        sha256Hex,
        sourceMetadata: {
          sourceChannel: "fax",
          receivedAt: "2026-06-21T12:00:00.000Z",
          originalFilename: "referral-packet.docx",
          faxReference: "fax-123",
        },
      },
    });
    if (!lastStagedObject) throw new Error("presign did not capture staged object");
    objectMetadata.set(`${lastStagedObject.bucket}/${lastStagedObject.objectKey}`, {
      byteSize: 2048,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sha256Hex,
    });
    const completed = await verifiedUpload.complete({
      organizationId: ORG_A,
      userId: MEMBER,
      membershipId: MEMBER,
      uploadId: initiated.uploadId,
    });
    const created = await svc.getDocument(ORG_A, completed.documentId);
    expect(created).toMatchObject({
      patientId: null,
      admissionId: null,
      aggregateType: "referral",
      aggregateId: REFERRAL,
      metadata: { sourceChannel: "fax", originalFilename: "referral-packet.docx" },
      versionsCount: 1,
    });

    const activeBefore = (
      await admin.query("SELECT active_version_id FROM document WHERE id=$1", [
        completed.documentId,
      ])
    ).rows[0].active_version_id;
    const linked = await svc.linkDocument(ORG_A, ACTOR, completed.documentId, {
      patientId: PATIENT,
      admissionId: ADMISSION,
    });
    expect(linked).toMatchObject({
      id: completed.documentId,
      patientId: PATIENT,
      admissionId: ADMISSION,
      aggregateType: "referral",
      aggregateId: REFERRAL,
      versionsCount: 1,
    });
    const activeAfter = (
      await admin.query("SELECT active_version_id FROM document WHERE id=$1", [
        completed.documentId,
      ])
    ).rows[0].active_version_id;
    expect(activeAfter).toBe(activeBefore);
    expect(
      (
        await admin.query("SELECT count(*)::int AS n FROM document_version WHERE document_id=$1", [
          completed.documentId,
        ])
      ).rows[0].n,
    ).toBe(1);
  });

  it("document and upload audit images carry no provenance metadata; re-applying the scrub migration leaves earlier rows and function settings as they were", async () => {
    const provenance = {
      originalFilename: "Zzyzx-Testpatient-fax.pdf",
      sender: "Zzyzx Test Clinic fax line",
      faxReference: "Zzyzx-fax-ref-0001",
      notes: "Zzyzx synthetic free-text note",
    };
    const sha256Hex = "c".repeat(64);
    const initiated = await verifiedUpload.initiate({
      organizationId: ORG_A,
      userId: MEMBER,
      membershipId: MEMBER,
      input: {
        mode: "new_document",
        targetDocumentId: null,
        patientId: PATIENT,
        admissionId: null,
        retentionClass: "intake_artifact",
        aggregateType: "referral",
        aggregateId: REFERRAL,
        title: "Provenance scrub packet",
        patientFacing: false,
        mimeType: "application/pdf",
        byteSize: 1024,
        sha256Hex,
        sourceMetadata: {
          sourceChannel: "fax",
          receivedAt: "2026-06-21T12:00:00.000Z",
          ...provenance,
        },
      },
    });
    if (!lastStagedObject) throw new Error("presign did not capture staged object");
    objectMetadata.set(`${lastStagedObject.bucket}/${lastStagedObject.objectKey}`, {
      byteSize: 1024,
      mimeType: "application/pdf",
      sha256Hex,
    });
    const completed = await verifiedUpload.complete({
      organizationId: ORG_A,
      userId: MEMBER,
      membershipId: MEMBER,
      uploadId: initiated.uploadId,
    });

    const images = (
      await admin.query(
        `SELECT resource_kind, event_type, before::text AS before_text, after::text AS after_text,
                after->>'metadata' AS after_metadata, after->>'source_metadata' AS after_source_metadata
           FROM audit_event
          WHERE organization_id = $1 AND resource_kind IN ('document', 'document_upload')
            AND resource_id IN ($2, $3)`,
        [ORG_A, completed.documentId, initiated.uploadId],
      )
    ).rows as {
      resource_kind: string;
      before_text: string | null;
      after_text: string | null;
      after_metadata: string | null;
      after_source_metadata: string | null;
    }[];
    expect(new Set(images.map((r) => r.resource_kind))).toEqual(
      new Set(["document", "document_upload"]),
    );
    for (const row of images) {
      expect(`${row.before_text ?? ""}${row.after_text ?? ""}`).not.toContain("Zzyzx");
    }
    const documentImages = images.filter((r) => r.resource_kind === "document" && r.after_text);
    const uploadImages = images.filter(
      (r) => r.resource_kind === "document_upload" && r.after_text,
    );
    expect(documentImages.length).toBeGreaterThan(0);
    expect(uploadImages.length).toBeGreaterThan(0);
    for (const row of documentImages) expect(row.after_metadata).toBe("<changed>");
    for (const row of uploadImages) expect(row.after_source_metadata).toBe("<changed>");

    // The migration rewrites no existing audit row (audit_event is append-only) and is safe to apply again.
    const earlierRowId = (
      await admin.query(
        `INSERT INTO audit_event (organization_id, actor_kind, event_type, resource_kind, resource_id,
                                  correlation_id, outcome, severity, after, retention_class)
         VALUES ($1, 'system', 'document.insert', 'document', gen_random_uuid(), 'earlier-row', 'success', 'info',
                 $2::jsonb, 'compliance') RETURNING id`,
        [ORG_A, JSON.stringify({ metadata: provenance })],
      )
    ).rows[0].id as string;
    const functionState = async () =>
      (
        await admin.query(
          `SELECT proname, pg_get_userbyid(proowner) AS owner, proconfig::text AS config
             FROM pg_proc
            WHERE proname IN ('audit_phi_write_document', 'audit_phi_write_document_upload')
            ORDER BY proname`,
        )
      ).rows;
    const before = await functionState();
    expect(before).toHaveLength(2);
    for (const fn of before) expect(fn.config).toMatch(/pg_temp"?\}$/);

    const migration = readFileSync(join(MIGRATIONS_DIR, DOCUMENT_AUDIT_SCRUB_MIGRATION), "utf8");
    await admin.query(`BEGIN;\n${migration}\nCOMMIT;`);

    expect(await functionState()).toEqual(before);
    const earlierRow = (
      await admin.query("SELECT after::text AS after_text FROM audit_event WHERE id = $1", [
        earlierRowId,
      ])
    ).rows[0];
    expect(earlierRow.after_text).toContain("Zzyzx-Testpatient-fax.pdf");
  });

  it("verified upload keeps PDF/images accepted and rejects unsupported MIME", async () => {
    const accepted = ["application/pdf", "image/jpeg", "image/png", "image/tiff"] as const;
    for (const [i, mimeType] of accepted.entries()) {
      const aggregateType =
        i === 0 ? "code_status_directive" : i === 1 ? "consent_record" : "other";
      const sha256Hex = `${i + 1}`.repeat(64);
      const initiated = await verifiedUpload.initiate({
        organizationId: ORG_A,
        userId: MEMBER,
        membershipId: MEMBER,
        input: {
          mode: "new_document",
          targetDocumentId: null,
          patientId: PATIENT,
          admissionId: null,
          retentionClass: "clinical_record",
          aggregateType,
          aggregateId: null,
          title: `Accepted ${mimeType}`,
          patientFacing: false,
          mimeType,
          byteSize: 512 + i,
          sha256Hex,
        },
      });
      if (!lastStagedObject) throw new Error("presign did not capture staged object");
      objectMetadata.set(`${lastStagedObject.bucket}/${lastStagedObject.objectKey}`, {
        byteSize: 512 + i,
        mimeType,
        sha256Hex,
      });
      const completed = await verifiedUpload.complete({
        organizationId: ORG_A,
        userId: MEMBER,
        membershipId: MEMBER,
        uploadId: initiated.uploadId,
      });
      const doc = await svc.getDocument(ORG_A, completed.documentId);
      expect(doc).toMatchObject({ patientId: PATIENT, admissionId: null, aggregateType });
    }
    await expect(
      verifiedUpload.initiate({
        organizationId: ORG_A,
        userId: MEMBER,
        membershipId: MEMBER,
        input: {
          mode: "new_document",
          targetDocumentId: null,
          patientId: PATIENT,
          admissionId: null,
          retentionClass: "clinical_record",
          aggregateType: "other",
          aggregateId: null,
          title: "Legacy doc",
          patientFacing: false,
          mimeType: "application/msword",
          byteSize: 1024,
          sha256Hex: "c".repeat(64),
        },
      }),
    ).rejects.toMatchObject({ statusCode: 415 });
  });

  it("referral upload rejects inaccessible referrals without creating an upload row", async () => {
    const rejecting = createVerifiedUploadService({
      db: handle.db,
      objects: verifiedUpload ? ({} as ObjectStorePort) : null,
      referralReader: {
        async canAccessReferral() {
          return false;
        },
      },
    });
    await expect(
      rejecting.initiate({
        organizationId: ORG_A,
        userId: MEMBER,
        membershipId: MEMBER,
        input: {
          mode: "new_document",
          targetDocumentId: null,
          patientId: null,
          admissionId: null,
          retentionClass: "intake_artifact",
          aggregateType: "referral",
          aggregateId: REFERRAL,
          title: "Blocked referral upload",
          patientFacing: false,
          mimeType: "application/pdf",
          byteSize: 1024,
          sha256Hex: "d".repeat(64),
        },
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(
      (
        await admin.query("SELECT count(*)::int AS n FROM document_upload WHERE title=$1", [
          "Blocked referral upload",
        ])
      ).rows[0].n,
    ).toBe(0);
  });

  it("patchDocument updates fields; addTag/removeTag round-trip", async () => {
    const docId = await seedDocument(ORG_A);
    const patched = await svc.patchDocument(ORG_A, ACTOR, docId, {
      title: "Renamed",
      patientFacing: true,
    });
    expect(patched.title).toBe("Renamed");
    expect(patched.patientFacing).toBe(true);
    const tag = await svc.addTag(ORG_A, ACTOR, docId, {
      tagKind: "structured",
      tagKey: "phase",
      tagValue: "IIA",
    });
    expect(tag.tagKey).toBe("phase");
    await svc.removeTag(ORG_A, ACTOR, docId, tag.id);
    // Removing again is a 404 (the row is gone).
    await expect(svc.removeTag(ORG_A, ACTOR, docId, tag.id)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("#641: /links refuses a patient that does not exist in the org (404)", async () => {
    const docId = await seedDocument(ORG_A);
    const ghost = "99999999-9999-4999-8999-999999999999";
    await expect(svc.linkDocument(ORG_A, ACTOR, docId, { patientId: ghost })).rejects.toMatchObject(
      { statusCode: 404 },
    );
    const ok = await svc.linkDocument(ORG_A, ACTOR, docId, { patientId: PATIENT_OTHER });
    expect(ok.patientId).toBe(PATIENT_OTHER);
  });

  it("#641: a write whose scope check saw another patient is refused under the row lock (404)", async () => {
    const docId = await seedDocument(ORG_A); // linked to PATIENT
    const stale = { expectedPatientId: PATIENT_OTHER };
    await expect(
      svc.patchDocument(ORG_A, ACTOR, docId, { title: "x" }, stale),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      svc.addTag(ORG_A, ACTOR, docId, { tagKind: "free", tagKey: "k", tagValue: null }, stale),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      svc.linkDocument(ORG_A, ACTOR, docId, { patientId: PATIENT_OTHER }, stale),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    const fresh = await svc.patchDocument(
      ORG_A,
      ACTOR,
      docId,
      { title: "ok" },
      { expectedPatientId: PATIENT },
    );
    expect(fresh.title).toBe("ok");
  });

  it("#656: a /links write whose admission check saw another admission is refused under the row lock (404)", async () => {
    const docId = await seedDocument(ORG_A); // admission_id null
    await expect(
      svc.linkDocument(
        ORG_A,
        ACTOR,
        docId,
        { patientId: PATIENT },
        { expectedAdmissionId: ADMISSION },
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    const ok = await svc.linkDocument(
      ORG_A,
      ACTOR,
      docId,
      { patientId: PATIENT },
      { expectedAdmissionId: null },
    );
    expect(ok.patientId).toBe(PATIENT);
  });

  it("an active legal hold blocks patch/tag mutations (409)", async () => {
    const docId = await seedDocument(ORG_A);
    await admin.query(
      `INSERT INTO document_legal_hold (organization_id, document_id, legal_hold_event_id)
       VALUES ($1,$2,gen_random_uuid())`,
      [ORG_A, docId],
    );
    await expect(svc.patchDocument(ORG_A, ACTOR, docId, { title: "x" })).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(
      svc.addTag(ORG_A, ACTOR, docId, { tagKind: "free", tagKey: "k", tagValue: "v" }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  /** F-237 — `n` low-risk candidates on one classified page of the batch's own source document. */
  async function seedCandidates(org: string, batchId: string, n: number): Promise<string[]> {
    const page = (
      await admin.query(
        `INSERT INTO classified_page (organization_id, intake_upload_batch_id, source_document_id,
           page_range_start, page_range_end, document_type, confidence, classifier_model_version_ref)
         SELECT organization_id, id, initial_document_id, 1, 1, 'transfer_record', 0.9, 'test'
         FROM intake_upload_batch WHERE id=$1 RETURNING id`,
        [batchId],
      )
    ).rows[0].id as string;
    const job = (
      await admin.query(
        `INSERT INTO extraction_job (organization_id, classified_page_id, document_type, status,
           extractor_model_version_ref, correlation_id)
         VALUES ($1,$2,'transfer_record','ready_for_review','test','t') RETURNING id`,
        [org, page],
      )
    ).rows[0].id as string;
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      ids.push(
        (
          await admin.query(
            `INSERT INTO extraction_candidate (organization_id, extraction_job_id, field_path, field_kind,
               risk_level, confidence, source_page, source_bounding_box)
             VALUES ($1,$2,$3,'text','low',0.9,1,'{"x1":0,"y1":0,"x2":1,"y2":1}'::jsonb) RETURNING id`,
            [org, job, `patient.note${i}`],
          )
        ).rows[0].id as string,
      );
    }
    return ids;
  }

  it("intake batch → classify-confirm → review open/decision/bulk/complete drives the machine", async () => {
    const batch = await svc.uploadBatch(ORG_A, ACTOR, { patientId: PATIENT, sourceChannel: "fax" });
    expect(batch.status).toBe("uploaded");
    const confirmed = await svc.confirmClassification(ORG_A, ACTOR, batch.id);
    expect(confirmed.status).toBe("classifier_complete");

    // The guard stays: a classified batch whose extraction has not finished is not reviewable.
    await expect(svc.openReview(ORG_A, ACTOR, batch.id)).rejects.toMatchObject({
      statusCode: 409,
      code: "EXTRACTION_NOT_READY",
    });
    await completeExtraction(batch.id);
    const review = await svc.openReview(ORG_A, ACTOR, batch.id);
    expect(review.status).toBe("in_progress");
    expect(
      (await admin.query("SELECT status FROM intake_upload_batch WHERE id=$1", [batch.id])).rows[0]
        .status,
    ).toBe("in_review");

    // F-237 — decisions name REAL candidates of this batch; a stranger id is a 404, not a stray row.
    const [c1, c2, c3] = await seedCandidates(ORG_A, batch.id, 3);
    await expect(
      svc.recordDecision(ORG_A, ACTOR, review.id, {
        candidateId: "99999999-9999-4999-8999-999999999999",
        decision: "approve",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const dec = await svc.recordDecision(ORG_A, ACTOR, review.id, {
      candidateId: c1 as string,
      decision: "approve",
    });
    expect(dec.decisionId).toBeTruthy();
    await expect(
      svc.bulkApprove(ORG_A, ACTOR, review.id, [
        c2 as string,
        "88888888-8888-4888-8888-888888888882",
      ]),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const bulk = await svc.bulkApprove(ORG_A, ACTOR, review.id, [c2 as string, c3 as string]);
    expect(bulk.decisionsCreated).toBe(2);

    const completed = await svc.completeReview(ORG_A, ACTOR, review.id);
    expect(completed.status).toBe("complete");
    expect(
      (await admin.query("SELECT status FROM intake_upload_batch WHERE id=$1", [batch.id])).rows[0]
        .status,
    ).toBe("writeback_complete");
  });

  it("GAP-140: classification confirm applies pageRanges and both transitions are state-guarded", async () => {
    const batch = await seedBatch(ORG_A);
    const doc = (
      await admin.query("SELECT initial_document_id AS d FROM intake_upload_batch WHERE id=$1", [
        batch,
      ])
    ).rows[0].d as string;
    await admin.query(
      `INSERT INTO classified_page (organization_id, intake_upload_batch_id, source_document_id,
         page_range_start, page_range_end, document_type, confidence, classifier_model_version_ref)
       VALUES ($1,$2,$3,1,2,'unknown',0.5,'t'), ($1,$2,$3,3,3,'unknown',0.5,'t')`,
      [ORG_A, batch, doc],
    );
    // A range that covers no classified page is refused, not silently ignored.
    await expect(
      svc.confirmClassification(ORG_A, ACTOR, batch, {
        pageRanges: [{ fromPage: 10, toPage: 12, docType: "lab" }],
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
    await expect(
      svc.confirmClassification(ORG_A, ACTOR, batch, {
        pageRanges: [{ fromPage: 1, toPage: 2, docType: "not_a_type" }],
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
    const ok = await svc.confirmClassification(ORG_A, ACTOR, batch, {
      pageRanges: [{ fromPage: 1, toPage: 2, docType: "lab" }],
    });
    expect(ok.status).toBe("classifier_complete");
    const pages = (
      await admin.query(
        "SELECT page_range_start AS s, document_type AS t, human_confirmed AS h FROM classified_page WHERE intake_upload_batch_id=$1 ORDER BY page_range_start",
        [batch],
      )
    ).rows;
    expect(pages).toEqual([
      { s: 1, t: "lab", h: true },
      { s: 3, t: "unknown", h: false },
    ]);
    // Once a review is open, a classification confirm is a 409; a discarded batch cannot open a review.
    await completeExtraction(batch);
    await svc.openReview(ORG_A, ACTOR, batch);
    await expect(svc.confirmClassification(ORG_A, ACTOR, batch)).rejects.toMatchObject({
      statusCode: 409,
    });
    const gone = await seedBatch(ORG_A);
    await svc.discardBatch(ORG_A, ACTOR, gone);
    await expect(svc.openReview(ORG_A, ACTOR, gone)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("resolveDiscrepancy closes an open discrepancy; abandonReview + discardBatch terminate", async () => {
    const batch = await seedBatch(ORG_A, "extraction_complete");
    const review = await svc.openReview(ORG_A, ACTOR, batch);
    const disc = (
      await admin.query(
        `INSERT INTO extraction_discrepancy (organization_id, intake_upload_batch_id, discrepancy_kind,
           field_path, candidate_a_id, candidate_b_id)
         VALUES ($1,$2,'cross_source','patient.dob',gen_random_uuid(),gen_random_uuid()) RETURNING id`,
        [ORG_A, batch],
      )
    ).rows[0].id as string;
    const resolved = await svc.resolveDiscrepancy(ORG_A, ACTOR, review.id, disc);
    expect(resolved.status).toBe("resolved");
    expect(
      (await admin.query("SELECT status FROM extraction_discrepancy WHERE id=$1", [disc])).rows[0]
        .status,
    ).toBe("resolved");

    const abandoned = await svc.abandonReview(ORG_A, ACTOR, review.id);
    expect(abandoned.status).toBe("abandoned");
    const discarded = await svc.discardBatch(ORG_A, ACTOR, batch);
    expect(discarded.status).toBe("discarded");
  });

  it("publishOverlay enforces §2.5 optimistic concurrency; retryRender re-queues a form fill", async () => {
    // First publish requires If-Match version 0 → becomes version 1.
    const first = await svc.publishOverlay(ORG_A, ACTOR, "election_statement", 0, OVERLAY);
    expect(first.version).toBe(1);
    // GAP-140 — the body is PERSISTED (it used to be saved as `{}` / null).
    const saved = (
      await admin.query(
        "SELECT branding, state_addendum FROM tenant_template_overlay WHERE id=$1",
        [first.overlayId],
      )
    ).rows[0];
    expect(saved.branding).toEqual(OVERLAY.branding);
    expect(saved.state_addendum).toEqual(OVERLAY.stateAddendum);
    // A stale If-Match (0 again) now conflicts (409 STALE_VERSION).
    await expect(
      svc.publishOverlay(ORG_A, ACTOR, "election_statement", 0, OVERLAY),
    ).rejects.toMatchObject({
      statusCode: 409,
    });
    // The next publish at the correct version succeeds.
    const second = await svc.publishOverlay(ORG_A, ACTOR, "election_statement", 1, OVERLAY);
    expect(second.version).toBe(2);

    // retryRender flips a failed form_fill back to queued.
    const fill = (
      await admin.query(
        `INSERT INTO form_fill (organization_id, template_version_id, aggregate_type, aggregate_id,
           render_payload, status, correlation_id)
         VALUES ($1,$2,'election_statement',gen_random_uuid(),'{}'::jsonb,'failed',gen_random_uuid()) RETURNING id`,
        [ORG_A, tmpl.election.versionId],
      )
    ).rows[0].id as string;
    const retried = await svc.retryRender(ORG_A, ACTOR, fill);
    expect(retried.status).toBe("queued");
    expect(
      (await admin.query("SELECT status FROM form_fill WHERE id=$1", [fill])).rows[0].status,
    ).toBe("queued");
    // GAP-140 — a fill that is not failed is not retryable (409), and the status is untouched.
    await expect(svc.retryRender(ORG_A, ACTOR, fill)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("GAP-140: the form-render worker renders queued fills, retries transient failures and settles permanent ones", async () => {
    const insertFill = async (): Promise<string> =>
      (
        await admin.query(
          `INSERT INTO form_fill (organization_id, template_version_id, aggregate_type, aggregate_id,
             render_payload, status, correlation_id)
           VALUES ($1,$2,'election_statement',gen_random_uuid(),'{}'::jsonb,'queued',gen_random_uuid()::text)
           RETURNING id`,
          [ORG_A, tmpl.election.versionId],
        )
      ).rows[0].id as string;
    const statusOf = async (id: string) =>
      (
        await admin.query(
          "SELECT status, render_attempts, result_document_id FROM form_fill WHERE id=$1",
          [id],
        )
      ).rows[0];
    // Earlier tests in this file leave queued fills for the same org; the worker renders those too, so count them.
    const alreadyQueued = (
      await admin.query(
        "SELECT count(*)::int AS n FROM form_fill WHERE organization_id=$1 AND status='queued'",
        [ORG_A],
      )
    ).rows[0].n as number;
    const okFill = await insertFill();
    const docId = await seedDocument(ORG_A);
    const flakyFill = await insertFill();
    let calls = 0;
    const renderer = {
      async render(_scope: unknown, _key: string, payload: unknown) {
        const aggregateId = (payload as { aggregateId: string }).aggregateId;
        const row = (
          await admin.query("SELECT id FROM form_fill WHERE aggregate_id=$1", [aggregateId])
        ).rows[0];
        if (row.id === flakyFill) {
          calls += 1;
          throw new Error("transient object-store outage");
        }
        return { documentId: docId };
      },
    };
    const deps = { db: handle.db, renderer };
    const first = await renderQueuedFormFillsForOrg(deps, ORG_A);
    expect(first).toMatchObject({ rendered: 1 + alreadyQueued, retried: 1, failed: 0 });
    expect((await statusOf(okFill)).status).toBe("rendered");
    expect((await statusOf(okFill)).result_document_id).toBe(docId);
    expect((await statusOf(flakyFill)).status).toBe("queued"); // retried, not settled
    // Two more ticks exhaust MAX_RENDER_ATTEMPTS (3) and the flaky fill settles failed with a PHI-free reason.
    await renderQueuedFormFillsForOrg(deps, ORG_A);
    const last = await renderQueuedFormFillsForOrg(deps, ORG_A);
    expect(last.failed).toBe(1);
    expect(calls).toBe(3);
    expect((await statusOf(flakyFill)).status).toBe("failed");
    // Another tenant's fills are invisible to this org's tick (RLS), and a failed fill is never re-picked.
    expect((await renderQueuedFormFillsForOrg(deps, ORG_B)).rendered).toBe(0);
    expect(await renderQueuedFormFillsForOrg(deps, ORG_A)).toEqual({
      rendered: 0,
      failed: 0,
      retried: 0,
    });
  });

  it("GAP-141: retention rotation promotes written-back intake documents and reports (never deletes) the rest", async () => {
    const mkBatch = async (status: string, disposedDaysAgo: number) => {
      const doc = (
        await admin.query(
          `INSERT INTO document (organization_id, patient_id, retention_class, source_kind, aggregate_type,
             title, created_by_membership_id)
           VALUES ($1,$2,'intake_artifact','user_upload','other','Intake',$3) RETURNING id`,
          [ORG_A, PATIENT, MEMBER],
        )
      ).rows[0].id as string;
      const batch = (
        await admin.query(
          `INSERT INTO intake_upload_batch (organization_id, patient_id, initial_document_id, source_channel,
             uploaded_by_membership_id, correlation_id, status, disposition_at)
           VALUES ($1,$2,$3,'fax',$4,gen_random_uuid(),$5, now() - ($6 || ' days')::interval) RETURNING id`,
          [ORG_A, PATIENT, doc, MEMBER, status, String(disposedDaysAgo)],
        )
      ).rows[0].id as string;
      return { doc, batch };
    };
    const written = await mkBatch("writeback_complete", 40);
    const discarded = await mkBatch("discarded", 40);
    const recent = await mkBatch("discarded", 3);
    const held = await mkBatch("discarded", 40);
    await admin.query(
      `INSERT INTO extraction_review (organization_id, intake_upload_batch_id, reviewer_membership_id, status, correlation_id)
       VALUES ($1,$2,$3,'complete',gen_random_uuid())`,
      [ORG_A, written.batch, MEMBER],
    );
    const reviewId = (
      await admin.query("SELECT id FROM extraction_review WHERE intake_upload_batch_id=$1", [
        written.batch,
      ])
    ).rows[0].id as string;
    const cand = (await seedCandidates(ORG_A, written.batch, 1))[0] as string;
    await admin.query(
      `INSERT INTO extraction_decision (organization_id, extraction_candidate_id, extraction_review_id, decision, source_view_confirmed)
       VALUES ($1,$2,$3,'approve',true)`,
      [ORG_A, cand, reviewId],
    );
    await admin.query(
      `INSERT INTO document_legal_hold (organization_id, document_id, legal_hold_event_id) VALUES ($1,$2,gen_random_uuid())`,
      [ORG_A, held.doc],
    );
    const alerts: number[] = [];
    const outcome = await rotateIntakeRetentionForOrg(
      { db: handle.db, onDestructionPending: (a) => void alerts.push(a.destructionPending) },
      ORG_A,
    );
    const classOf = async (id: string) =>
      (await admin.query("SELECT retention_class FROM document WHERE id=$1", [id])).rows[0]
        .retention_class;
    expect(await classOf(written.doc)).toBe("clinical_record"); // promoted
    expect(await classOf(discarded.doc)).toBe("intake_artifact"); // NOT deleted or reclassified
    expect(await classOf(recent.doc)).toBe("intake_artifact"); // inside the window
    expect(outcome.promoted).toBe(1);
    expect(outcome.destructionPending).toBe(1); // `discarded` only: `held` has a legal hold, `recent` is in-window
    expect(alerts).toEqual([1]);
    // Idempotent: a second pass promotes nothing and reports the same pending set.
    expect((await rotateIntakeRetentionForOrg({ db: handle.db }, ORG_A)).promoted).toBe(0);
  });

  it("GAP-039: every write is attributed — audit actor + membership, not NULL and not a sentinel", async () => {
    // Before GAP-039 these writes ran under `withOrgContext(userId: "")`, so M4's trigger resolved
    // `NULLIF(current_setting('app.user_id', true), '')::uuid` to NULL and the entire M22 write history
    // recorded WHAT changed and nothing about WHO. The `*_by_membership_id` columns took a hardcoded
    // sentinel constant. Both ids were sitting on `request.context` the whole time.
    // Everything the ADMIN (superuser) seeds happens first: its inserts fire the same triggers with no
    // `app.user_id` set, and a seed row's unattributed event would mask the very thing under test.
    const docId = await seedDocument(ORG_A);
    const seededBatch = await seedBatch(ORG_A, "extraction_complete");
    const disc = (
      await admin.query(
        `INSERT INTO extraction_discrepancy (organization_id, intake_upload_batch_id, discrepancy_kind,
           field_path, candidate_a_id, candidate_b_id)
         VALUES ($1,$2,'cross_source','patient.dob',gen_random_uuid(),gen_random_uuid()) RETURNING id`,
        [ORG_A, seededBatch],
      )
    ).rows[0].id as string;
    await admin.query("DELETE FROM audit_event WHERE organization_id = $1", [ORG_A]);

    // From here every row change is the production service's, through the app role.
    await svc.patchDocument(ORG_A, ACTOR, docId, { title: "Attributed" });
    const tag = await svc.addTag(ORG_A, ACTOR, docId, {
      tagKind: "structured",
      tagKey: "attr",
      tagValue: "yes",
    });
    const batch = await svc.uploadBatch(ORG_A, ACTOR, { patientId: PATIENT, sourceChannel: "fax" });
    const review = await svc.openReview(ORG_A, ACTOR, seededBatch);
    await svc.resolveDiscrepancy(ORG_A, ACTOR, review.id, disc);
    // §2.5 If-Match is the CURRENT overlay-row count, which earlier cases in this suite have already
    // advanced — read it rather than assuming a fresh template.
    const overlayVersion = Number(
      (
        await admin.query(
          `SELECT count(*)::int AS n FROM tenant_template_overlay WHERE organization_id = $1
             AND template_id = $2`,
          [ORG_A, tmpl.election.templateId],
        )
      ).rows[0].n,
    );
    await svc.publishOverlay(ORG_A, ACTOR, "election_statement", overlayVersion, OVERLAY);
    // The DELETE trigger must be attributed too; a second tag survives for the column assertion below.
    await svc.removeTag(ORG_A, ACTOR, docId, tag.id);
    await svc.addTag(ORG_A, ACTOR, docId, {
      tagKind: "structured",
      tagKey: "attr2",
      tagValue: "kept",
    });

    // 1. The M4 write triggers recorded the acting USER on every row they touched.
    const events = await admin.query(
      "SELECT event_type, actor_user_id::text FROM audit_event WHERE organization_id = $1",
      [ORG_A],
    );
    expect(events.rows.length).toBeGreaterThan(0);
    const unattributed = events.rows.filter((r) => r.actor_user_id === null);
    expect(unattributed).toEqual([]);
    expect(new Set(events.rows.map((r) => r.actor_user_id))).toEqual(new Set([MEMBER]));

    // 2. The `*_by_membership_id` columns hold the real MEMBERSHIP — a different id space, and the
    //    reason a write takes a `DocumentWriteActor` instead of one string that could be either.
    for (const [table, column, filter] of [
      ["document_tag", "added_by_membership_id", `document_id = '${docId}'`],
      ["intake_upload_batch", "uploaded_by_membership_id", `id = '${batch.id}'`],
      ["extraction_review", "reviewer_membership_id", `id = '${review.id}'`],
      ["extraction_discrepancy", "resolved_by_membership_id", `id = '${disc}'`],
      ["tenant_template_overlay", "published_by_membership_id", "is_active = true"],
    ] as const) {
      const { rows } = await admin.query(
        `SELECT ${column}::text AS v FROM ${table} WHERE organization_id = $1 AND ${filter}`,
        [ORG_A],
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.v).toBe(MEMBERSHIP);
    }
  });

  // F-060 (#153) — `document_tag` had an INSERT, a DELETE-by-id and no SELECT anywhere in the
  // codebase. The write half above has always been live-proven; what was never proven is that the
  // row can be read BACK, because nothing could read it. Both queries the table's two indexes were
  // built for run here for the first time.
  it("F-060: tags are readable — listTags round-trips the row addTag wrote, and the DELETE is reachable from it", async () => {
    const docId = await seedDocument(ORG_A);
    const written = await svc.addTag(ORG_A, ACTOR, docId, {
      tagKind: "structured",
      tagKey: "phase",
      tagValue: "IIA",
    });
    // The reload: nothing of the POST response survives it, so the id must come from the read.
    const page = await svc.listTags(ORG_A, docId, undefined, undefined);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: written.id,
      tagKind: "structured",
      tagKey: "phase",
      tagValue: "IIA",
    });
    // addTag's returned instant is the one the row actually carries — not a client-side guess.
    expect(page.items[0]?.addedAt).toBe(written.addedAt);
    await svc.removeTag(ORG_A, ACTOR, docId, page.items[0]!.id);
    expect((await svc.listTags(ORG_A, docId, undefined, undefined)).items).toHaveLength(0);
  });

  it("F-060: a bare key round-trips as a null value, and newest-first ordering holds", async () => {
    const docId = await seedDocument(ORG_A);
    await svc.addTag(ORG_A, ACTOR, docId, { tagKind: "free", tagKey: "first", tagValue: null });
    await svc.addTag(ORG_A, ACTOR, docId, { tagKind: "free", tagKey: "second", tagValue: "v" });
    const { items } = await svc.listTags(ORG_A, docId, undefined, undefined);
    expect(items.map((t) => t.tagKey)).toEqual(["second", "first"]);
    expect(items.find((t) => t.tagKey === "first")?.tagValue).toBeNull();
  });

  it("F-060: listDocuments filters by tag — the cross-document query document_tag_org_key_idx exists for", async () => {
    const match = await seedDocument(ORG_A);
    const otherValue = await seedDocument(ORG_A);
    const untagged = await seedDocument(ORG_A);
    await svc.addTag(ORG_A, ACTOR, match, {
      tagKind: "structured",
      tagKey: "campaign",
      tagValue: "hit",
    });
    await svc.addTag(ORG_A, ACTOR, otherValue, {
      tagKind: "structured",
      tagKey: "campaign",
      tagValue: "miss",
    });
    // A document matching a key TWICE must stay one row — EXISTS, never a join.
    await svc.addTag(ORG_A, ACTOR, match, {
      tagKind: "structured",
      tagKey: "campaign",
      tagValue: "hit-again",
    });

    const byKey = await svc.listDocuments(ORG_A, { tagKey: "campaign" }, undefined, undefined);
    const byKeyIds = byKey.items.map((d) => d.id);
    expect(byKeyIds).toContain(match);
    expect(byKeyIds).toContain(otherValue);
    expect(byKeyIds).not.toContain(untagged);
    expect(byKeyIds.filter((id) => id === match)).toHaveLength(1);

    const byValue = await svc.listDocuments(
      ORG_A,
      { tagKey: "campaign", tagValue: "hit" },
      undefined,
      undefined,
    );
    expect(byValue.items.map((d) => d.id)).toEqual([match]);
  });

  it("F-060: RLS — org B cannot list org A's tags, and its tag filter never crosses the tenant", async () => {
    const docId = await seedDocument(ORG_A);
    await svc.addTag(ORG_A, ACTOR, docId, {
      tagKind: "free",
      tagKey: "private",
      tagValue: "org A only",
    });
    // The document itself is a non-leaking 404 for org B, so its tags cannot even be asked for.
    await expect(svc.listTags(ORG_B, docId, undefined, undefined)).rejects.toMatchObject({
      statusCode: 404,
    });
    const crossTenant = await svc.listDocuments(ORG_B, { tagKey: "private" }, undefined, undefined);
    expect(crossTenant.items).toHaveLength(0);
  });

  it("RLS: org B cannot patch or read org A's document (404 under the chartwarden_app policy)", async () => {
    const docId = await seedDocument(ORG_A);
    await expect(svc.getDocument(ORG_B, docId)).rejects.toMatchObject({ statusCode: 404 });
    await expect(svc.patchDocument(ORG_B, ACTOR, docId, { title: "hijack" })).rejects.toMatchObject(
      {
        statusCode: 404,
      },
    );
  });

  it("#655: a single-request upload for a patient that does not exist in the org is refused (404), storing nothing", async () => {
    const mem = createInMemoryObjectStore();
    const uploads = createServerUploadService({
      db: handle.db,
      objects: mem.store,
      logger: { warn: () => undefined },
    });
    const backend = createDbDocumentBackend(handle.db, {}, uploads).service;
    const ghost = "99999999-9999-4999-8999-999999999999";
    await expect(
      backend.uploadDocument(ORG_A as never, ACTOR, {
        patientId: ghost,
        admissionId: null,
        retentionClass: "clinical_record",
        aggregateType: "other",
        aggregateId: null,
        title: "ghost patient",
        patientFacing: false,
        tags: [],
        content: { bytes: new TextEncoder().encode("%PDF-1.7 655"), mimeType: "application/pdf" },
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(mem.objects.size).toBe(0);
  });

  it("GAP-068: single-request upload stores the object and commits document + v1 + v2 with verified size/hash", async () => {
    const mem = createInMemoryObjectStore();
    const uploads = createServerUploadService({
      db: handle.db,
      objects: mem.store,
      logger: { warn: () => undefined },
    });
    const backend = createDbDocumentBackend(handle.db, {}, uploads).service;
    const pdf = new TextEncoder().encode("%PDF-1.7 gap-068 live");
    const doc = await backend.uploadDocument(ORG_A as never, ACTOR, {
      patientId: PATIENT,
      admissionId: null,
      retentionClass: "clinical_record",
      aggregateType: "other",
      aggregateId: null,
      title: "GAP-068 upload",
      patientFacing: false,
      tags: [{ tagKind: "free", tagKey: "gap068", tagValue: null }],
      content: { bytes: pdf, mimeType: "application/pdf" },
    });
    expect(mem.objects.size).toBe(1);
    const v1 = await backend.listVersions(ORG_A as never, doc.id, undefined, 10);
    expect(v1.items).toHaveLength(1);
    expect(v1.items[0]).toMatchObject({ versionNumber: 1, byteSize: pdf.byteLength });
    const next = await backend.uploadVersion(ORG_A as never, ACTOR, doc.id, {
      content: { bytes: pdf, mimeType: "application/pdf" },
    });
    expect(next.versionNumber).toBe(2);
    await expect(
      backend.uploadVersion(ORG_B as never, ACTOR, doc.id, {
        content: { bytes: pdf, mimeType: "application/pdf" },
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});
