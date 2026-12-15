// apps/backend/src/modules/22-documents/routes/server-upload.ts — GAP-068: the single-request document
// upload behind `POST /api/v1/documents` and `POST /api/v1/documents/:id/versions`.
//
// The bytes arrive in the request (base64 in the JSON body — the platform has no multipart parser, and the
// presigned two-step flow in ./verified-upload.ts stays the path for browser uploads). This service is the
// ONLY place those bytes become an object + rows, and it does in order:
//   1. validate (fail closed, before any IO): size 1..MAX_DOCUMENT_UPLOAD_BYTES, MIME allowlist, the
//      content's magic bytes match the declared MIME, and — when the caller declared a SHA-256 — the
//      server-computed digest equals it. The digest and size persisted are ALWAYS the server-computed ones.
//   2. malware posture: when `scanRequired` is set a scanner MUST be bound, otherwise the upload is refused
//      503 (never stored unscanned). An infected verdict is a 422 and nothing is stored.
//      An image is then stripped of its location and descriptive metadata (IMAGE_METADATA_STRIP_ENABLED, on by default); an image that
//      cannot be stripped is a 422 and nothing is stored. The size and SHA-256 recorded are those of the stored (stripped) bytes.
//   3. store the object under the tenant bucket (`putObject`, which also enforces the SHA-256 at the store),
//      then insert document + version (+ tags) in ONE org-scoped transaction under the actor's audit
//      identity. If the transaction fails the object is destroyed best-effort (nothing references it).
// No store bound -> 503 `document-storage` (the only remaining DegradedError). Org and actor are server
// facts handed in by the route; nothing here reads them from the body.
import { createHash, randomUUID } from "node:crypto";
import { type DbClient, schema } from "@chartwarden/db";
import { stripImageMetadata } from "@chartwarden/shared/image-metadata";
import { withOrgContext } from "@chartwarden/tenancy";
import type { DocumentAggregateType, OrgId } from "@chartwarden/types";
import { ChartWardenError, DegradedError, NotFoundError } from "@chartwarden/types";
import { and, eq, isNull, sql } from "drizzle-orm";
import { isDefiniteDatabaseRefusal } from "../../../bootstrap/redact-database-error";
import {
  assertNotInternalOnlyForWrite,
  assertNotOrgLibraryForEdit,
  assertOrgLibraryIsOrgLevel,
} from "../internal-documents";
import { deriveTenantBucket } from "../lifecycle/storage";
import type { ObjectStorePort } from "../seams/store";
import type { DocumentContentScanner } from "./document-content-scanner";
import { assertKindWritable } from "./immutable-kinds";
import type {
  DocumentWriteActor,
  UploadDocumentArgs,
  UploadVersionArgs,
  UploadedContent,
} from "./service";
import { MAX_DOCUMENT_UPLOAD_BYTES, type ReferralAccessReader } from "./verified-upload";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** The default bound on what a call makes the caller wait while it holds a transaction (see `heldTimeoutMs`). */
const HELD_TIMEOUT_MS = 30_000;
const ALLOWED_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/tiff",
  DOCX_MIME,
] as const;
type AllowedMime = (typeof ALLOWED_MIME_TYPES)[number];

/** Leading-byte signatures per MIME (DOCX is an OOXML zip container). */
const MAGIC_PREFIXES: Readonly<Record<AllowedMime, readonly (readonly number[])[]>> = {
  "application/pdf": [[0x25, 0x50, 0x44, 0x46]],
  "image/jpeg": [[0xff, 0xd8, 0xff]],
  "image/png": [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  "image/tiff": [
    [0x49, 0x49, 0x2a, 0x00],
    [0x4d, 0x4d, 0x00, 0x2a],
  ],
  [DOCX_MIME]: [[0x50, 0x4b, 0x03, 0x04]],
};

export interface UploadLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

export interface ServerUploadDeps {
  readonly db: DbClient;
  readonly objects: ObjectStorePort | null;
  readonly referralReader?: ReferralAccessReader;
  readonly scanner?: DocumentContentScanner | null;
  /** Fail closed when no scanner is bound (always true in production). */
  readonly scanRequired?: boolean;
  /**
   * REQUIRED: every "best effort" in this file is only as good as the warning that says it did not work (an orphan object, a put that was
   * abandoned), and an optional logger made those warnings silent in production.
   */
  readonly logger: UploadLogger;
  /**
   * How long `createDocumentOn` makes the CALLER wait on things that leave the process while it holds a transaction (and, for the
   * onboarding writes, the shared onboarding advisory lock). The malware scan and the object store's put share ONE deadline of this length
   * (default 30 s); the clean-up of an object after a failure gets its own bound of the same length (it is needed precisely because that
   * deadline ran out), so the worst case is twice this (about 60 s). A store or scanner that never answers must not hold the transaction
   * and the lock: the caller stops waiting (a call that ignores its abort signal is abandoned, not awaited), and the upload is a 503
   * (`document-storage` / `document-scanner`). The clean-up is best effort: when it fails or times out the object is an orphan, a warning
   * names its objectKey, and no sweep exists yet (reconcile by objectKey).
   */
  readonly heldTimeoutMs?: number;
  /**
   * Strip location and descriptive metadata from an image before it is stored (default ON; `imageMetadataStripEnabled(process.env)`
   * at the composition root; production refuses the setting off at boot).
   */
  readonly stripImageMetadata?: boolean;
  readonly now?: () => Date;
  readonly randomId?: () => string;
}

export interface CommittedUpload {
  readonly documentId: string;
  readonly versionId: string;
  readonly versionNumber: number;
}

/** A document filed on the CALLER's transaction: what was verified, and the way to take the object back out. */
export interface FiledUpload extends CommittedUpload {
  /** The stored object's key: what a log line names if the object is ever orphaned (no sweep exists yet; reconcile by objectKey). */
  readonly objectKey: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256Hex: string;
  /**
   * Destroy the stored object. For the caller whose transaction rolls back after `createDocumentOn` returned: the rows go with the
   * rollback, the object would not. Best effort (a failure is logged, never thrown).
   */
  discard(): Promise<void>;
}

export interface ServerUploadService {
  createDocument(
    organizationId: OrgId,
    actor: DocumentWriteActor,
    args: UploadDocumentArgs,
  ): Promise<CommittedUpload>;
  /**
   * The same upload (content gate, scan, object store) with the document and version rows written on `tx`: a transaction the caller
   * opened, ALREADY scoped to `organizationId`, and owns (it commits or rolls back with the caller's own rows, an audit row for one).
   * The object is destroyed here only when the insert itself fails; a caller that fails afterwards calls `discard()`.
   */
  createDocumentOn(
    tx: DbClient,
    organizationId: OrgId,
    actor: DocumentWriteActor,
    args: UploadDocumentArgs,
  ): Promise<FiledUpload>;
  createVersion(
    organizationId: OrgId,
    actor: DocumentWriteActor,
    documentId: string,
    args: UploadVersionArgs,
  ): Promise<CommittedUpload>;
}

export interface VerifiedContent {
  readonly mimeType: AllowedMime;
  readonly byteSize: number;
  readonly sha256Hex: string;
}

/** Pure content gate: size, MIME allowlist, magic bytes, declared digest. Throws a typed 4xx. */
export function verifyUploadContent(content: UploadedContent): VerifiedContent {
  const { bytes, mimeType, sha256Hex } = content;
  if (!(ALLOWED_MIME_TYPES as readonly string[]).includes(mimeType)) {
    throw new ChartWardenError("UNSUPPORTED_MEDIA_TYPE", "unsupported document MIME type", 415);
  }
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_DOCUMENT_UPLOAD_BYTES) {
    throw new ChartWardenError(
      "UPLOAD_SIZE_INVALID",
      `document byteSize must be between 1 and ${MAX_DOCUMENT_UPLOAD_BYTES}`,
      422,
    );
  }
  const allowed = mimeType as AllowedMime;
  const matchesMagic = MAGIC_PREFIXES[allowed].some((prefix) =>
    prefix.every((byte, i) => bytes[i] === byte),
  );
  if (!matchesMagic) {
    throw new ChartWardenError(
      "UPLOAD_CONTENT_MISMATCH",
      "document content does not match the declared MIME type",
      415,
    );
  }
  const computed = createHash("sha256").update(bytes).digest("hex");
  if (sha256Hex !== undefined && sha256Hex !== computed) {
    throw new ChartWardenError(
      "UPLOAD_INTEGRITY_MISMATCH",
      "document content does not match the declared SHA-256",
      422,
    );
  }
  return { mimeType: allowed, byteSize: bytes.byteLength, sha256Hex: computed };
}

/** Strict base64 decode (the body field is attacker-shaped; `Buffer.from` alone is lenient). */
export function decodeBase64Content(contentBase64: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(contentBase64) || contentBase64.length % 4 !== 0) {
    throw new ChartWardenError("VALIDATION_FAILED", "contentBase64 is not valid base64", 422);
  }
  return new Uint8Array(Buffer.from(contentBase64, "base64"));
}

const scanTimedOut = () =>
  new DegradedError("document-scanner", "the malware scanner did not answer in time");
const storageTimedOut = () =>
  new DegradedError("document-storage", "the object store did not answer in time");

/** What a caller that holds a transaction waits for: scan and put share `deadline`, the clean-up gets `cleanupMs`. */
interface HeldBounds {
  readonly deadline: AbortSignal;
  readonly cleanupMs: number;
}

/** `work`, unless `signal` aborts first (then `onAbort()` is thrown): the caller stops waiting for something that cannot be aborted. */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal, onAbort: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(onAbort());
    if (signal.aborted) {
      work.catch(() => undefined); // the abandoned call may still reject later: that must not be an unhandled rejection
      return abort();
    }
    signal.addEventListener("abort", abort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

export function createServerUploadService(deps: ServerUploadDeps): ServerUploadService {
  const now = deps.now ?? (() => new Date());
  const randomId = deps.randomId ?? randomUUID;
  const D = schema.documents;
  const V = schema.documentVersions;
  const TAG = schema.documentTags;
  const LH = schema.documentLegalHold;

  const inOrg = <T>(organizationId: OrgId, userId: string, fn: (tx: DbClient) => Promise<T>) =>
    withOrgContext(deps.db, { organizationId, userId }, (tx) => fn(tx as DbClient));

  function requireStore(): ObjectStorePort {
    if (!deps.objects) {
      throw new DegradedError(
        "document-storage",
        "document upload requires the configured MinIO/S3 adapter",
      );
    }
    return deps.objects;
  }

  async function assertScanned(
    content: UploadedContent,
    verified: VerifiedContent,
    deadline?: AbortSignal,
  ) {
    if (!deps.scanner) {
      if (deps.scanRequired) {
        throw new DegradedError(
          "document-scanner",
          "document upload requires a malware scanner and none is bound",
        );
      }
      return;
    }
    const scan = deps.scanner.scan({
      bytes: content.bytes,
      mimeType: verified.mimeType,
      ...(deadline ? { signal: deadline } : {}),
    });
    const result = deadline ? await raceAbort(scan, deadline, scanTimedOut) : await scan;
    if (result.verdict !== "clean") {
      throw new ChartWardenError(
        "UPLOAD_REJECTED",
        "the uploaded file was rejected by content scan",
        422,
      );
    }
  }

  /**
   * What is STORED: an image minus its location and descriptive metadata (IMAGE_METADATA_STRIP_ENABLED, on unless exactly `false`; the
   * production boot refuses `false`). Runs after the checksum check and the scan, both over the original bytes. An image that cannot be
   * stripped is refused (422), never stored as sent. The size and SHA-256 recorded for the version are those of the stored bytes.
   */
  function prepareForStorage(
    content: UploadedContent,
    verified: VerifiedContent,
  ): { readonly content: UploadedContent; readonly verified: VerifiedContent } {
    if (deps.stripImageMetadata === false || !verified.mimeType.startsWith("image/")) {
      return { content, verified };
    }
    const result = stripImageMetadata(content.bytes, verified.mimeType);
    if (result.kind === "unparseable") {
      throw new ChartWardenError(
        "UPLOAD_IMAGE_UNPARSEABLE",
        "the image could not be processed safely; save it again as a standard JPEG, PNG or TIFF and retry",
        422,
      );
    }
    if (result.kind === "unchanged") return { content, verified };
    return {
      content: { ...content, bytes: result.bytes },
      verified: {
        mimeType: verified.mimeType,
        byteSize: result.bytes.byteLength,
        sha256Hex: createHash("sha256").update(result.bytes).digest("hex"),
      },
    };
  }

  async function assertReferralAccess(
    organizationId: OrgId,
    userId: string,
    aggregateType: string,
    aggregateId: string | null,
  ) {
    if (aggregateType !== "referral") return;
    if (!aggregateId) {
      throw new ChartWardenError(
        "VALIDATION_FAILED",
        "aggregateId is required for referral documents",
        422,
      );
    }
    if (!deps.referralReader) {
      throw new DegradedError(
        "referral-reader",
        "referral document uploads require the M6 ReferralReader seam",
      );
    }
    const ok = await deps.referralReader.canAccessReferral({
      organizationId,
      userId,
      referralId: aggregateId,
    });
    if (!ok) throw new NotFoundError("referral");
  }

  /** Lock the document row and refuse a write onto an immutable / held document. Returns its facts. */
  async function lockWritableDocument(
    tx: DbClient,
    organizationId: OrgId,
    documentId: string,
    expectedPatientId?: string | null,
  ) {
    await tx.execute(sql`select id from document where id = ${documentId} for update`);
    const [doc] = await tx
      .select({
        id: D.id,
        status: D.status,
        aggregateType: D.aggregateType,
        activeVersionId: D.activeVersionId,
        patientId: D.patientId,
      })
      .from(D)
      .where(and(eq(D.id, documentId), eq(D.organizationId, organizationId)))
      .limit(1);
    if (!doc) throw new NotFoundError("document");
    // #641 — the route's scope check saw this patient; a row that has since moved is out of scope.
    if (expectedPatientId !== undefined && doc.patientId !== expectedPatientId)
      throw new NotFoundError("document");
    // A kind that a dedicated route files once (the signed BAA) takes no new version from this route, whoever holds documents.upload.
    assertKindWritable(doc.aggregateType);
    assertNotInternalOnlyForWrite(doc.aggregateType);
    assertNotOrgLibraryForEdit(doc.aggregateType);
    const [hold] = await tx
      .select({ id: LH.id })
      .from(LH)
      .where(and(eq(LH.documentId, documentId), isNull(LH.releasedAt)))
      .limit(1);
    if (hold || doc.status === "legal_hold" || doc.status === "destroyed_tombstone") {
      throw new ChartWardenError("DOCUMENT_IMMUTABLE", "document cannot accept a new version", 409);
    }
    return doc;
  }

  function objectKeyFor(aggregateType: string): string {
    return `uploads/${randomId()}/${aggregateType}-${randomId().slice(0, 12)}`;
  }

  /**
   * Store the object, run `commit`, and destroy the object if the commit certainly failed (nothing references it). `commitMayHaveLanded`
   * tells a failure of the COMMIT ITSELF (the callback finished, the commit then failed: the rows may be there) from one inside the
   * callback (rolled back): after an ambiguous commit failure the object is kept and the failure logged, because destroying the file
   * of a document that did commit would lose it. `held`: the caller holds a transaction, so the put is raced against the shared deadline
   * (a store that ignores the abort signal is abandoned, not awaited) and its clean-up is bounded.
   */
  async function storeThenCommit(
    organizationId: OrgId,
    objectKey: string,
    content: UploadedContent,
    verified: VerifiedContent,
    commit: () => Promise<CommittedUpload>,
    options: { readonly held?: HeldBounds; readonly commitMayHaveLanded?: () => boolean } = {},
  ): Promise<CommittedUpload> {
    const objects = requireStore();
    const bucket = deriveTenantBucket(organizationId);
    const { held } = options;
    // The scan may have spent the whole deadline: the store is not even asked (nothing to clean up).
    if (held?.deadline.aborted) throw storageTimedOut();
    let stored: { readonly sha256Hex: string };
    let put: Promise<{ readonly sha256Hex: string }> | undefined;
    try {
      put = objects.putObject({
        bucket,
        objectKey,
        bytes: content.bytes,
        mimeType: verified.mimeType,
        ...(held ? { signal: held.deadline } : {}),
      });
      stored = held ? await raceAbort(put, held.deadline, storageTimedOut) : await put;
    } catch (error) {
      if (!held?.deadline.aborted) throw error;
      deps.logger.warn(
        { organizationId, objectKey },
        "m22 upload: the object store's put was abandoned at the deadline and may still land; a clean-up is attempted now and again if the put settles late (no sweep exists yet; reconcile by objectKey)",
      );
      await destroyQuietly(organizationId, objectKey, held.cleanupMs);
      // The abandoned put may settle LATER and leave the object behind the clean-up above: delete it then, too (best effort, never throws).
      void put?.then(
        () => destroyQuietly(organizationId, objectKey, held.cleanupMs),
        () => undefined, // it failed: nothing landed
      );
      throw storageTimedOut();
    }
    if (stored.sha256Hex !== verified.sha256Hex) {
      await destroyQuietly(organizationId, objectKey, held?.cleanupMs);
      throw new ChartWardenError(
        "UPLOAD_INTEGRITY_MISMATCH",
        "stored object does not match the verified checksum",
        422,
      );
    }
    try {
      return await commit();
    } catch (error) {
      // Ambiguous when the callback finished and the failure is not a refusal the database answered with a definite error class (a
      // serialization failure, a deferred constraint: it rolled back, so the object points at nothing). A socket or connection loss, or
      // a connection-class or server-error SQLSTATE, leaves it unknown whether the commit landed.
      if (options.commitMayHaveLanded?.() && !isDefiniteDatabaseRefusal(error)) {
        deps.logger.warn(
          { organizationId, objectKey },
          "m22 upload: the commit failed after the rows were written, so the object is kept (the commit may have landed); if it did not, the object is an orphan (no sweep exists yet; reconcile by objectKey)",
        );
      } else {
        await destroyQuietly(organizationId, objectKey, held?.cleanupMs);
      }
      throw error;
    }
  }

  /**
   * Remove the object, best effort: a failure is logged with the objectKey, never thrown, and the object is then an orphan (no sweep
   * exists yet; reconcile by objectKey).
   * `boundMs`: where the caller holds a transaction, the delete is aborted AND abandoned after that long (a store that ignores the
   * signal cannot hold the transaction).
   */
  async function destroyQuietly(
    organizationId: OrgId,
    objectKey: string,
    boundMs?: number,
  ): Promise<void> {
    try {
      const signal = boundMs === undefined ? undefined : AbortSignal.timeout(boundMs);
      const destroy = requireStore().destroyAllVersions({
        bucket: deriveTenantBucket(organizationId),
        objectKey,
        organizationId,
        ...(signal ? { signal } : {}),
      });
      await (signal
        ? raceAbort(destroy, signal, () => new Error("the object store did not answer in time"))
        : destroy);
    } catch {
      deps.logger.warn(
        { organizationId, objectKey },
        "m22 upload: an object could not be removed (best effort); it stays as an orphan (no sweep exists yet; reconcile by objectKey)",
      );
    }
  }

  async function insertVersion(
    tx: DbClient,
    organizationId: OrgId,
    actor: DocumentWriteActor,
    documentId: string,
    versionNumber: number,
    replacesVersionId: string | null,
    objectKey: string,
    verified: VerifiedContent,
  ): Promise<string> {
    const [version] = await tx
      .insert(V)
      .values({
        organizationId,
        documentId,
        versionNumber: String(versionNumber),
        replacesVersionId,
        objectKey,
        mimeType: verified.mimeType,
        byteSize: String(verified.byteSize),
        sha256Hex: verified.sha256Hex,
        sha256VerifiedAt: now(),
        uploadedByMembershipId: actor.membershipId,
        uploadedByKind: "user",
      })
      .returning({ id: V.id });
    if (!version) throw new Error("document version insert returned no row");
    return version.id;
  }

  /** Verify, scan and store the bytes, then insert the document + version(+ tags) through `scope` (the caller's way into a transaction). */
  async function fileDocument(
    organizationId: OrgId,
    actor: DocumentWriteActor,
    args: UploadDocumentArgs,
    scope: <T>(fn: (tx: DbClient) => Promise<T>) => Promise<T>,
    options: { readonly heldTimeoutMs?: number } = {},
  ): Promise<CommittedUpload & VerifiedContent & { readonly objectKey: string }> {
    assertNotInternalOnlyForWrite(args.aggregateType);
    assertOrgLibraryIsOrgLevel(args.aggregateType, args.patientId, args.admissionId);
    requireStore();
    const verified = verifyUploadContent(args.content);
    await assertReferralAccess(organizationId, actor.userId, args.aggregateType, args.aggregateId);
    // The caller's transaction is open from here: the clock starts now and runs through the scan and the put together.
    const held: HeldBounds | undefined =
      options.heldTimeoutMs === undefined
        ? undefined
        : {
            deadline: AbortSignal.timeout(options.heldTimeoutMs),
            cleanupMs: options.heldTimeoutMs,
          };
    await assertScanned(args.content, verified, held?.deadline);
    const stored = prepareForStorage(args.content, verified);
    const objectKey = objectKeyFor(args.aggregateType);
    let bodyDone = false;
    const committed = await storeThenCommit(
      organizationId,
      objectKey,
      stored.content,
      stored.verified,
      () =>
        scope(async (tx) => {
          const [doc] = await tx
            .insert(D)
            .values({
              organizationId,
              patientId: args.patientId,
              admissionId: args.admissionId,
              retentionClass: args.retentionClass,
              sourceKind: "user_upload",
              aggregateType: args.aggregateType as DocumentAggregateType,
              aggregateId: args.aggregateId,
              title: args.title,
              patientFacing: args.patientFacing,
              metadata: null,
              createdByMembershipId: actor.membershipId,
            })
            .returning({ id: D.id });
          if (!doc) throw new Error("document insert returned no row");
          const versionId = await insertVersion(
            tx,
            organizationId,
            actor,
            doc.id,
            1,
            null,
            objectKey,
            stored.verified,
          );
          await tx
            .update(D)
            .set({ activeVersionId: versionId, updatedAt: now() })
            .where(eq(D.id, doc.id));
          for (const t of args.tags) {
            await tx.insert(TAG).values({
              organizationId,
              documentId: doc.id,
              tagKind: t.tagKind,
              tagKey: t.tagKey,
              tagValue: t.tagValue,
              addedByMembershipId: actor.membershipId,
            });
          }
          bodyDone = true;
          return { documentId: doc.id, versionId, versionNumber: 1 };
        }),
      { ...(held ? { held } : {}), commitMayHaveLanded: () => bodyDone },
    );
    return { ...committed, ...stored.verified, objectKey };
  }

  return {
    async createDocument(organizationId, actor, args) {
      // The tenant-facing upload never files an operator-filed kind (the signed BAA): that door is `createDocumentOn`, for the onboarding port.
      assertKindWritable(args.aggregateType);
      const { documentId, versionId, versionNumber } = await fileDocument(
        organizationId,
        actor,
        args,
        (fn) => inOrg(organizationId, actor.userId, fn),
      );
      return { documentId, versionId, versionNumber };
    },

    async createDocumentOn(tx, organizationId, actor, args) {
      const heldTimeoutMs = deps.heldTimeoutMs ?? HELD_TIMEOUT_MS;
      const filed = await fileDocument(organizationId, actor, args, (fn) => fn(tx), {
        heldTimeoutMs,
      });
      return {
        documentId: filed.documentId,
        versionId: filed.versionId,
        versionNumber: filed.versionNumber,
        objectKey: filed.objectKey,
        mimeType: filed.mimeType,
        byteSize: filed.byteSize,
        sha256Hex: filed.sha256Hex,
        discard: () => destroyQuietly(organizationId, filed.objectKey, heldTimeoutMs),
      };
    },

    async createVersion(organizationId, actor, documentId, args) {
      requireStore();
      const verified = verifyUploadContent(args.content);
      const target = await inOrg(organizationId, actor.userId, (tx) =>
        lockWritableDocument(tx, organizationId, documentId, args.expectedPatientId),
      );
      await assertScanned(args.content, verified);
      const stored = prepareForStorage(args.content, verified);
      const objectKey = objectKeyFor(target.aggregateType);
      let bodyDone = false;
      return storeThenCommit(
        organizationId,
        objectKey,
        stored.content,
        stored.verified,
        () =>
          inOrg(organizationId, actor.userId, async (tx) => {
            const doc = await lockWritableDocument(
              tx,
              organizationId,
              documentId,
              args.expectedPatientId,
            );
            const rows = await tx
              .select({ versionNumber: V.versionNumber })
              .from(V)
              .where(eq(V.documentId, documentId));
            const versionNumber =
              rows.reduce((max, row) => Math.max(max, Number(row.versionNumber)), 0) + 1;
            const versionId = await insertVersion(
              tx,
              organizationId,
              actor,
              documentId,
              versionNumber,
              doc.activeVersionId,
              objectKey,
              stored.verified,
            );
            await tx
              .update(D)
              .set({
                activeVersionId: versionId,
                updatedAt: now(),
                ...(args.title !== undefined ? { title: args.title } : {}),
              })
              .where(eq(D.id, documentId));
            bodyDone = true;
            return { documentId, versionId, versionNumber };
          }),
        { commitMayHaveLanded: () => bodyDone },
      );
    },
  };
}
