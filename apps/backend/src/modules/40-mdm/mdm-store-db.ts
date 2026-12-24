// apps/backend/src/modules/40-mdm — PRODUCTION MDM data adapters over Drizzle (FB-T02).
//
// The `MdmEntityProvider` / `BaaStatusProvider` seams (packages/mdm) are PURE ORCHESTRATION over
// data ports (`MdmStore` / `BaaStore`); the routes' write/admin surface goes through
// `MdmRouteService`. The boot slice + unit tests inject the in-memory backends; production injects
// THESE, which read the real M40 tables. Mirrors the FB-T01 `TerminologyStore` + the M5
// `patient-route-service-db.ts` live-store pattern: small factories that close over the DbClient.
//
// RLS shape (M40-T03, §3.6, migration 0019):
//   • CANONICAL (external_physician / facility / payer) + entity_relationship are org-less platform
//     master data — read-all via the `USING (true)` policy, so reads run directly on the pooled
//     `chartwarden_app` handle (no org context). They are writable ONLY via the `mdm_canonical_writer`
//     SECURITY DEFINER functions (§7.4); `chartwarden_app` can never mutate them.
//   • ORG-SCOPED (external_physician_tenant_overlay / mdm_provisional / mdm_baa_record /
//     mdm_baa_required) carry app.org_id RLS, so their reads/writes run inside `withOrgContext`.
//   • PLATFORM-OPS (merge_request / nppes_sync_log) are chartwarden_admin break-glass surfaces with NO
//     chartwarden_app grant. The §7.6 governance surface — merge approve/reject, provisional promotion,
//     AND the dedup-queue read — therefore routes through migration 0205's `mdm_canonical_writer_*`
//     SECURITY DEFINER functions. GAP-060: all three writes used to throw a blanket 501 behind live,
//     fully-enriched admin routes, and `listMergeRequests` read `merge_request` directly on the app
//     pool, which is a `permission denied` 500 — so the queue could be neither seen nor acted on.
import { type DbClient, schema } from "@chartwarden/db";
import type {
  BaaEntityKind,
  BaaRecordRow,
  BaaRegisterEntry,
  BaaStore,
  CanonicalFields,
  CanonicalRedirectRow,
  IdentifyingFields,
  MdmBaaGateResult,
  MdmEntityKind,
  MdmRouteService,
  MdmStore,
  MergeRequestRow,
  NppesSyncRun,
  OverlayFields,
  OverlayPhysicianFields,
  SearchSpec,
} from "@chartwarden/mdm";
import { withOrgContext } from "@chartwarden/tenancy";
import { ChartWardenError } from "@chartwarden/types";
import { type SQL, and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";

/** Rows the platform-ops NPPES console shows (the DB function clamps it again at 200). */
const NPPES_SYNC_LOG_LIMIT = 50;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_EVIDENCE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:-]{5,127}$/;

function isRealIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function assertPhysicianLicenseEvidenceInput(input: {
  jurisdiction: string;
  validFrom: string;
  validThrough: string;
  sourceReference: string;
  licenseIdentifier?: string;
}): string {
  const jurisdiction = input.jurisdiction.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(jurisdiction)) {
    throw new ChartWardenError(
      "VALIDATION_ERROR",
      "license jurisdiction must be a two-letter state",
      400,
    );
  }
  if (
    !isRealIsoDate(input.validFrom) ||
    !isRealIsoDate(input.validThrough) ||
    input.validFrom > input.validThrough
  ) {
    throw new ChartWardenError("VALIDATION_ERROR", "license validity dates are invalid", 400);
  }
  if (!SAFE_EVIDENCE_REFERENCE.test(input.sourceReference)) {
    throw new ChartWardenError(
      "VALIDATION_ERROR",
      "license evidence reference must be an opaque reference",
      400,
    );
  }
  if (
    input.licenseIdentifier !== undefined &&
    (input.licenseIdentifier.trim() === "" || input.licenseIdentifier.length > 64)
  ) {
    throw new ChartWardenError("VALIDATION_ERROR", "license identifier is invalid", 400);
  }
  return jurisdiction;
}

interface NppesSyncLogRow {
  readonly id: string;
  readonly mode: string;
  readonly outcome: string;
}

const PH = schema.externalPhysicians;
const FAC = schema.facilities;
const PAY = schema.payers;
const MEDICAID_PAYER_CLASS = schema.medicaidPayerProgramClassification;
const OVERLAY = schema.externalPhysicianOverlay;
const PROV = schema.mdmProvisional;
const REL = schema.entityRelationships;
const BAA = schema.mdmBaaRecords;
const BAA_REQ = schema.mdmBaaRequired;
const MERGE = schema.mergeRequests;
const LICENSE_EVIDENCE = schema.mdmPhysicianLicenseEvidence;

/**
 * The migration-0205 promotion function consumes the kind-specific canonical fields at the top
 * level of `proposed_fields`. The public seam keeps those fields under `proposed`, so flatten only
 * the supported canonical-table kinds here and translate their public identifier to the column
 * name the writer function expects.
 */
export function provisionalPromotionFields<K extends MdmEntityKind>(
  kind: K,
  identifying: IdentifyingFields<K>,
): Record<string, unknown> {
  const proposed = (identifying.proposed ?? {}) as Record<string, unknown>;
  if (kind === "physician") {
    return Object.fromEntries(
      Object.entries({
        npi: identifying.identifierValue,
        firstName: proposed.firstName,
        lastName: proposed.lastName,
        credentials: proposed.credentials,
        specialtyTaxonomy: proposed.specialtyTaxonomy,
      }).filter(([, value]) => value !== undefined),
    );
  }
  if (kind === "payer") {
    return Object.fromEntries(
      Object.entries({
        payerId: identifying.identifierValue,
        name: proposed.displayName,
        kind: proposed.kind,
        stateCode: proposed.stateCode,
      }).filter(([, value]) => value !== undefined),
    );
  }
  return identifying as unknown as Record<string, unknown>;
}

const SEARCH_DEFAULT_LIMIT = 25;
const SEARCH_MAX_LIMIT = 100;

/** Only physician/facility/payer materialize a canonical table in Phase 1 (manifest §3.3). The four
 *  forward-declared kinds have no table, so every canonical read for them resolves empty — the same
 *  shape the in-memory slice gives an unseeded kind. */
function hasCanonicalTable(kind: MdmEntityKind): kind is "physician" | "facility" | "payer" {
  return kind === "physician" || kind === "facility" || kind === "payer";
}

// ── canonical row → typed CanonicalFields<K> projection (§4.5) ─────────────────────────────────

function mapPhysician(r: typeof PH.$inferSelect): CanonicalFields<"physician"> {
  return {
    id: r.id,
    identifierType: "npi",
    identifierValue: r.npi,
    displayName: `${r.firstName} ${r.lastName}`.trim(),
    firstName: r.firstName,
    lastName: r.lastName,
    credentials: r.credentials,
    isNp: r.isNp,
    specialtyTaxonomy: r.specialtyTaxonomy,
    licenseStates: r.licenseStates ?? null,
  };
}

function mapFacility(r: typeof FAC.$inferSelect): CanonicalFields<"facility"> {
  return {
    id: r.id,
    identifierType: "ccn",
    identifierValue: r.ccn,
    displayName: r.name,
    ccn: r.ccn,
    npi: r.npi,
    sendingFacilityCodes: r.sendingFacilityCodes ?? [],
  };
}

function mapPayer(r: typeof PAY.$inferSelect): CanonicalFields<"payer"> {
  return {
    id: r.id,
    identifierType: "x12_payer_id",
    identifierValue: r.payerId,
    displayName: r.name,
    x12PayerId: r.payerId,
    kind: r.kind,
    stateCode: r.stateCode,
  };
}

/** The §2.5 redirect projection (`id`/`status`/`mergedIntoId`) drives the T04 `followMerge` chase. */
function redirectOf(r: {
  id: string;
  status: CanonicalRedirectRow["status"];
  mergedIntoId: string | null;
}): CanonicalRedirectRow {
  return { id: r.id, status: r.status, mergedIntoId: r.mergedIntoId };
}

/**
 * Build the production {@link MdmStore}. Canonical reads run on the pooled handle (the `USING (true)`
 * policy admits them); the org-scoped overlay / provisional / BAA-gate methods run inside
 * `withOrgContext` so RLS scopes by `app.org_id`.
 */
export function createDbMdmStore(db: DbClient): MdmStore {
  return {
    async canonicalRedirect(kind, id) {
      if (!hasCanonicalTable(kind)) return null;
      const t = kind === "physician" ? PH : kind === "facility" ? FAC : PAY;
      const rows = await db
        .select({ id: t.id, status: t.status, mergedIntoId: t.mergedIntoId })
        .from(t)
        .where(eq(t.id, id))
        .limit(1);
      return rows[0] ? redirectOf(rows[0]) : null;
    },

    async canonicalFields<K extends MdmEntityKind>(kind: K, id: string) {
      if (!hasCanonicalTable(kind)) return null;
      if (kind === "physician") {
        const rows = await db.select().from(PH).where(eq(PH.id, id)).limit(1);
        return (rows[0] ? mapPhysician(rows[0]) : null) as CanonicalFields<K> | null;
      }
      if (kind === "facility") {
        const rows = await db.select().from(FAC).where(eq(FAC.id, id)).limit(1);
        return (rows[0] ? mapFacility(rows[0]) : null) as CanonicalFields<K> | null;
      }
      const rows = await db.select().from(PAY).where(eq(PAY.id, id)).limit(1);
      return (rows[0] ? mapPayer(rows[0]) : null) as CanonicalFields<K> | null;
    },

    async physicianLicenseEvidence(orgId, canonicalPhysicianId, jurisdiction) {
      const rows = await withOrgContext(db, { organizationId: orgId, userId: "" }, (tx) =>
        tx
          .select()
          .from(LICENSE_EVIDENCE)
          .where(
            and(
              eq(LICENSE_EVIDENCE.organizationId, orgId),
              eq(LICENSE_EVIDENCE.canonicalPhysicianId, canonicalPhysicianId),
              eq(LICENSE_EVIDENCE.licenseState, jurisdiction),
            ),
          )
          .orderBy(asc(LICENSE_EVIDENCE.recordedAt), asc(LICENSE_EVIDENCE.id)),
      );
      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        physicianId: row.canonicalPhysicianId,
        jurisdiction: row.licenseState,
        licenseIdentifier: row.licenseIdentifier,
        validFrom: row.validFrom,
        validThrough: row.validThrough,
        verificationStatus: row.verificationStatus,
        evidenceSourceType: row.evidenceSourceType,
        sourceReference: row.sourceReference,
        verifiedAt: row.verifiedAt?.toISOString() ?? null,
        verifiedBy: row.verifiedBy,
        provenance: row.provenance,
        supersedesEvidenceId: row.supersedesEvidenceId,
        supersededAt: row.supersededAt?.toISOString() ?? null,
        supersededBy: row.supersededBy,
        revokedAt: row.revokedAt?.toISOString() ?? null,
        revokedBy: row.revokedBy,
        recordedAt: row.recordedAt.toISOString(),
        recordedBy: row.recordedBy,
      }));
    },

    async medicaidPayerProgramClassifications(
      canonicalPayerId,
      stateCode,
      _serviceFrom,
      _serviceTo,
    ) {
      // EVERY row for the (payer, state), deliberately not narrowed to the service window. The table is append-only,
      // so a classification is end-dated only by a superseding row, and that superseder may lie entirely outside the
      // window (a row open since January, superseded with an end of March, asked about for May). Drop it here and the
      // superseded row looks current and qualifies. M24's qualifyMedicaidProgramClassification derives the superseded
      // set from the rows it is given and does the window logic itself; this is small global reference data.
      const rows = await db
        .select()
        .from(MEDICAID_PAYER_CLASS)
        .where(
          and(
            eq(MEDICAID_PAYER_CLASS.canonicalPayerId, canonicalPayerId),
            eq(MEDICAID_PAYER_CLASS.stateCode, stateCode),
          ),
        );
      return rows.map((r) => ({
        id: r.id,
        canonicalPayerId: r.canonicalPayerId,
        stateCode: r.stateCode,
        classification: r.classification as
          | "oregon_ffs"
          | "medicaid_cco"
          | "other_managed_care"
          | "unsupported",
        effectiveFrom: r.effectiveFrom,
        effectiveTo: r.effectiveTo,
        verificationStatus: r.verificationStatus as
          | "unverified"
          | "verified"
          | "rejected"
          | "revoked"
          | "superseded",
        sourceKind: r.sourceKind,
        sourceReference: r.sourceReference,
        supersedesId: r.supersedesId,
        verifiedAt:
          typeof r.verifiedAt === "string" ? r.verifiedAt : (r.verifiedAt?.toISOString() ?? null),
        verifiedBy: r.verifiedBy,
        recordedAt: typeof r.recordedAt === "string" ? r.recordedAt : r.recordedAt.toISOString(),
      }));
    },

    async overlay<K extends MdmEntityKind>(kind: K, orgId: string, canonicalId: string) {
      // Only the physician kind ships a Phase-1 overlay table; every other kind resolves to null.
      if (kind !== "physician") return null;
      const rows = await withOrgContext(db, { organizationId: orgId, userId: "" }, (tx) =>
        tx
          .select()
          .from(OVERLAY)
          .where(
            and(eq(OVERLAY.externalPhysicianId, canonicalId), eq(OVERLAY.organizationId, orgId)),
          )
          .limit(1),
      );
      const o = rows[0];
      if (!o) return null;
      const overlay: OverlayPhysicianFields = {
        preferredContactPhone: o.preferredContactPhone,
        preferredContactEmail: o.preferredContactEmail,
        relationshipNotes: o.relationshipNotes,
        doNotRefer: o.doNotRefer,
        isPreferred: o.isPreferred,
        preferredRank: o.preferredRank,
      };
      // Generic K can't narrow to "physician" here, but the guard above proves it — mirror the
      // in-memory store's cast (only the physician kind reaches this point).
      return overlay as OverlayFields<K>;
    },

    async canonicalIdByIdentifier(kind, value) {
      if (!hasCanonicalTable(kind)) return null;
      const t = kind === "physician" ? PH : kind === "facility" ? FAC : PAY;
      const idCol = kind === "physician" ? PH.npi : kind === "facility" ? FAC.ccn : PAY.payerId;
      const rows = await db.select({ id: t.id }).from(t).where(eq(idCol, value)).limit(1);
      return rows[0]?.id ?? null;
    },

    async searchCanonicalIds<K extends MdmEntityKind>(kind: K, q: SearchSpec<K>) {
      if (!hasCanonicalTable(kind)) return [];
      const limit = Math.min(
        SEARCH_MAX_LIMIT,
        Math.max(1, Math.floor(q.limit ?? SEARCH_DEFAULT_LIMIT)),
      );
      const t = kind === "physician" ? PH : kind === "facility" ? FAC : PAY;
      const nameExpr =
        kind === "physician"
          ? (sql`(${PH.firstName} || ' ' || ${PH.lastName})` as SQL)
          : kind === "facility"
            ? (FAC.name as unknown as SQL)
            : (PAY.name as unknown as SQL);
      const idCol = kind === "physician" ? PH.npi : kind === "facility" ? FAC.ccn : PAY.payerId;
      const filters: (SQL | undefined)[] = [
        // §4.2: search excludes merged rows (the redirect survivor is what a consumer ever sees).
        sql`${t.status} <> 'merged'`,
      ];
      if (q.identifier !== undefined) filters.push(eq(idCol, q.identifier));
      if (q.text) {
        const needle = `%${q.text}%`;
        filters.push(or(ilike(nameExpr, needle), ilike(idCol, needle)) as SQL);
      }
      const rows = await db
        .select({ id: t.id })
        .from(t)
        .where(and(...filters))
        .limit(limit);
      return rows.map((r) => r.id);
    },

    async createProvisional<K extends MdmEntityKind>(
      orgId: string,
      kind: K,
      identifying: IdentifyingFields<K>,
      actorUserId: string,
    ) {
      const inserted = await withOrgContext(
        db,
        { organizationId: orgId, userId: actorUserId },
        (tx) =>
          tx
            .insert(PROV)
            .values({
              organizationId: orgId,
              entityKind: kind,
              proposedFields: provisionalPromotionFields(kind, identifying),
              proposedBy: actorUserId || null,
            })
            .returning({ id: PROV.id }),
      );
      return { provisionalId: inserted[0]!.id };
    },

    async parentId(kind, id) {
      // A `parent` edge means src_id's parent is dst_id (canonical hierarchy, org-less).
      const rows = await db
        .select({ dstId: REL.dstId })
        .from(REL)
        .where(and(eq(REL.entityKind, kind), eq(REL.srcId, id), eq(REL.relationship, "parent")))
        .limit(1);
      return rows[0]?.dstId ?? null;
    },

    async childIds(kind, id) {
      const rows = await db
        .select({ srcId: REL.srcId })
        .from(REL)
        .where(and(eq(REL.entityKind, kind), eq(REL.dstId, id), eq(REL.relationship, "parent")));
      return rows.map((r) => r.srcId);
    },

    async baaGate(orgId, kind, canonicalId): Promise<MdmBaaGateResult> {
      // The omnibus convenience gate over the recorded record (the real as-of decision is the
      // focused BaaStatusProvider seam, below). Newest executed-on first.
      const rows = await withOrgContext(db, { organizationId: orgId, userId: "" }, (tx) =>
        tx
          .select({ baaStatus: BAA.baaStatus, expiresOn: BAA.expiresOn })
          .from(BAA)
          .where(
            and(
              eq(BAA.organizationId, orgId),
              eq(BAA.entityKind, kind),
              eq(BAA.canonicalId, canonicalId),
            ),
          )
          .orderBy(desc(BAA.executedOn))
          .limit(1),
      );
      const r = rows[0];
      if (!r) return { required: true, status: "missing", expiresOn: null };
      return { required: true, status: r.baaStatus, expiresOn: r.expiresOn };
    },
  };
}

/**
 * Build the production {@link BaaStore} for the focused §7.7 BAA gate. The facility lookup is org-less
 * (canonical reference, pooled handle); the per-(org) policy + records run inside `withOrgContext`.
 */
export function createDbBaaStore(db: DbClient): BaaStore {
  return {
    async facilityIdBySendingFacility(sendingFacility) {
      // Case-insensitive containment over the jsonb `sending_facility_codes` array (§7.9).
      const rows = await db
        .select({ id: FAC.id })
        .from(FAC)
        .where(
          sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${FAC.sendingFacilityCodes}) AS code WHERE upper(code) = upper(${sendingFacility}))`,
        )
        .limit(1);
      return rows[0]?.id ?? null;
    },

    async isBaaRequired(orgId, kind: BaaEntityKind) {
      const rows = await withOrgContext(db, { organizationId: orgId, userId: "" }, (tx) =>
        tx
          .select({ required: BAA_REQ.required })
          .from(BAA_REQ)
          .where(and(eq(BAA_REQ.organizationId, orgId), eq(BAA_REQ.kind, kind)))
          .limit(1),
      );
      return rows[0]?.required ?? null;
    },

    async baaRecords(orgId, kind: BaaEntityKind, canonicalId): Promise<readonly BaaRecordRow[]> {
      const rows = await withOrgContext(db, { organizationId: orgId, userId: "" }, (tx) =>
        tx
          .select({
            id: BAA.id,
            baaStatus: BAA.baaStatus,
            executedOn: BAA.executedOn,
            expiresOn: BAA.expiresOn,
          })
          .from(BAA)
          .where(
            and(
              eq(BAA.organizationId, orgId),
              eq(BAA.entityKind, kind),
              eq(BAA.canonicalId, canonicalId),
            ),
          ),
      );
      return rows.map((r) => ({
        id: r.id,
        baaStatus: r.baaStatus,
        executedOn: r.executedOn,
        expiresOn: r.expiresOn,
      }));
    },
  };
}

/** One row of the migration-0205 `mdm_canonical_writer_list_merge_requests()` projection (snake_case,
 *  as Postgres returns it — this is a raw `db.execute`, not a Drizzle select). */
interface MergeQueueRow {
  readonly id: string;
  readonly entity_kind: string;
  readonly canonical_id: string;
  readonly duplicate_id: string;
  readonly status: string;
  readonly evidence: unknown;
}

/**
 * Build the production {@link MdmRouteService}. The org-scoped surface (physician overlay upsert, the
 * tenant BAA register) is live Drizzle under `withOrgContext`; the platform-ops READS (merge queue /
 * NPPES sync-log / on-demand NPI match) are live reads; the canonical-mutating governance writes
 * (merge approve/reject, provisional promote) defer to the §7.6 canonical-writer surface.
 */
export function createDbMdmRouteService(db: DbClient): MdmRouteService {
  return {
    async upsertPhysicianOverlay(orgId, canonicalId, fields: OverlayPhysicianFields, actorUserId) {
      await withOrgContext(db, { organizationId: orgId, userId: actorUserId }, (tx) =>
        tx
          .insert(OVERLAY)
          .values({
            externalPhysicianId: canonicalId,
            organizationId: orgId,
            preferredContactPhone: fields.preferredContactPhone,
            preferredContactEmail: fields.preferredContactEmail,
            relationshipNotes: fields.relationshipNotes,
            doNotRefer: fields.doNotRefer,
            isPreferred: fields.isPreferred,
            preferredRank: fields.preferredRank,
            createdBy: actorUserId || null,
          })
          .onConflictDoUpdate({
            target: [OVERLAY.externalPhysicianId, OVERLAY.organizationId],
            set: {
              preferredContactPhone: fields.preferredContactPhone,
              preferredContactEmail: fields.preferredContactEmail,
              relationshipNotes: fields.relationshipNotes,
              doNotRefer: fields.doNotRefer,
              isPreferred: fields.isPreferred,
              preferredRank: fields.preferredRank,
              updatedAt: sql`now()`,
            },
          }),
      );
      return { applied: true };
    },

    async listBaa(orgId): Promise<readonly BaaRegisterEntry[]> {
      const rows = await withOrgContext(db, { organizationId: orgId, userId: "" }, (tx) =>
        tx
          .select({
            id: BAA.id,
            kind: BAA.entityKind,
            canonicalId: BAA.canonicalId,
            baaStatus: BAA.baaStatus,
            executedOn: BAA.executedOn,
            expiresOn: BAA.expiresOn,
          })
          .from(BAA)
          .where(eq(BAA.organizationId, orgId)),
      );
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind as BaaEntityKind,
        canonicalId: r.canonicalId,
        baaStatus: r.baaStatus,
        executedOn: r.executedOn,
        expiresOn: r.expiresOn,
      }));
    },

    async recordBaa(orgId, input, actorUserId) {
      const inserted = await withOrgContext(
        db,
        { organizationId: orgId, userId: actorUserId },
        (tx) =>
          tx
            .insert(BAA)
            .values({
              organizationId: orgId,
              entityKind: input.kind,
              canonicalId: input.canonicalId,
              baaStatus: input.baaStatus,
              executedOn: input.executedOn,
              expiresOn: input.expiresOn,
            })
            .onConflictDoUpdate({
              target: [BAA.organizationId, BAA.entityKind, BAA.canonicalId],
              set: {
                baaStatus: input.baaStatus,
                executedOn: input.executedOn,
                expiresOn: input.expiresOn,
                updatedAt: sql`now()`,
              },
            })
            .returning({ id: BAA.id }),
      );
      return { id: inserted[0]!.id };
    },

    async recordLicense(orgId, input, actorUserId) {
      // GAP-173 — a real write now: the Phase-1 manual license entry (D6) lands in `mdm_license_record`
      // (migration 0473), one row per (org, entity, state) so re-entering a renewed expiry updates in place.
      // It used to be a documented no-op that still answered 201 — a fake success with nothing for the
      // `mdm.license_expiration_scan` to read.
      const LIC = schema.mdmLicenseRecords;
      await withOrgContext(db, { organizationId: orgId, userId: actorUserId }, (tx) =>
        tx
          .insert(LIC)
          .values({
            organizationId: orgId,
            entityKind: input.kind,
            canonicalId: input.canonicalId,
            licenseState: input.licenseState.toUpperCase(),
            expiresOn: input.expiresOn,
            enteredBy: actorUserId,
          })
          .onConflictDoUpdate({
            target: [LIC.organizationId, LIC.entityKind, LIC.canonicalId, LIC.licenseState],
            set: { expiresOn: input.expiresOn, enteredBy: actorUserId, updatedAt: new Date() },
          }),
      );
      return { recorded: true };
    },

    async recordPhysicianLicenseVerification(orgId, input, actorUserId) {
      const jurisdiction = assertPhysicianLicenseEvidenceInput(input);
      if (!actorUserId) {
        throw new ChartWardenError("FORBIDDEN", "a human M40 verifier is required", 403);
      }
      return withOrgContext(db, { organizationId: orgId, userId: actorUserId }, async (tx) => {
        // Serialize an empty chain too: a row lock cannot protect two concurrent first verifications.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${orgId}:${input.canonicalPhysicianId}:${jurisdiction}`}, 0))`,
        );
        const [physician] = await tx
          .select({ id: PH.id })
          .from(PH)
          .where(
            and(
              eq(PH.id, input.canonicalPhysicianId),
              eq(PH.status, "active"),
              isNull(PH.mergedIntoId),
            ),
          )
          .limit(1);
        if (!physician) {
          throw new ChartWardenError("NOT_FOUND", "canonical physician not found", 404);
        }
        const currentRows = await tx
          .select()
          .from(LICENSE_EVIDENCE)
          .where(
            and(
              eq(LICENSE_EVIDENCE.organizationId, orgId),
              eq(LICENSE_EVIDENCE.canonicalPhysicianId, input.canonicalPhysicianId),
              eq(LICENSE_EVIDENCE.licenseState, jurisdiction),
              ne(LICENSE_EVIDENCE.verificationStatus, "superseded"),
            ),
          )
          .for("update")
          .limit(2);
        if (currentRows.length > 1) {
          throw new ChartWardenError(
            "CONFLICT",
            "physician license evidence has multiple current records",
            409,
          );
        }
        const current = currentRows[0];
        if (current?.provenance === "synthetic_test") {
          throw new ChartWardenError(
            "CONFLICT",
            "synthetic license evidence cannot be promoted to genuine verification",
            409,
          );
        }
        const now = new Date();
        const [created] = await tx
          .insert(LICENSE_EVIDENCE)
          .values({
            organizationId: orgId,
            canonicalPhysicianId: input.canonicalPhysicianId,
            licenseState: jurisdiction,
            licenseIdentifier: input.licenseIdentifier?.trim() ?? null,
            validFrom: input.validFrom,
            validThrough: input.validThrough,
            verificationStatus: "verified",
            evidenceSourceType: input.evidenceSourceType,
            sourceReference: input.sourceReference,
            verifiedAt: now,
            verifiedBy: actorUserId,
            provenance: "genuine",
            supersedesEvidenceId: current?.id ?? null,
            recordedBy: actorUserId,
          })
          .returning({ id: LICENSE_EVIDENCE.id });
        if (current) {
          await tx
            .update(LICENSE_EVIDENCE)
            .set({
              verificationStatus: "superseded",
              supersededAt: now,
              supersededBy: actorUserId,
            })
            .where(eq(LICENSE_EVIDENCE.id, current.id));
        }
        if (!created) throw new Error("physician license evidence insert returned no row");
        return { id: created.id };
      });
    },

    async revokePhysicianLicenseEvidence(orgId, evidenceId, sourceReference, actorUserId) {
      if (!actorUserId || !SAFE_EVIDENCE_REFERENCE.test(sourceReference)) {
        throw new ChartWardenError("VALIDATION_ERROR", "revocation evidence is invalid", 400);
      }
      return withOrgContext(db, { organizationId: orgId, userId: actorUserId }, async (tx) => {
        const [current] = await tx
          .select()
          .from(LICENSE_EVIDENCE)
          .where(
            and(
              eq(LICENSE_EVIDENCE.id, evidenceId),
              eq(LICENSE_EVIDENCE.organizationId, orgId),
              eq(LICENSE_EVIDENCE.verificationStatus, "verified"),
              eq(LICENSE_EVIDENCE.provenance, "genuine"),
            ),
          )
          .for("update")
          .limit(1);
        if (!current) {
          throw new ChartWardenError(
            "NOT_FOUND",
            "current genuine physician license evidence not found",
            404,
          );
        }
        const now = new Date();
        const [created] = await tx
          .insert(LICENSE_EVIDENCE)
          .values({
            organizationId: current.organizationId,
            canonicalPhysicianId: current.canonicalPhysicianId,
            licenseState: current.licenseState,
            validFrom: current.validFrom,
            validThrough: current.validThrough,
            verificationStatus: "revoked",
            evidenceSourceType: "manual_state_board_review",
            sourceReference,
            provenance: "genuine",
            supersedesEvidenceId: current.id,
            recordedBy: actorUserId,
            revokedAt: now,
            revokedBy: actorUserId,
          })
          .returning({ id: LICENSE_EVIDENCE.id });
        await tx
          .update(LICENSE_EVIDENCE)
          .set({
            verificationStatus: "superseded",
            supersededAt: now,
            supersededBy: actorUserId,
          })
          .where(eq(LICENSE_EVIDENCE.id, current.id));
        if (!created) throw new Error("physician license revocation insert returned no row");
        return { id: created.id };
      });
    },

    async listMergeRequests(): Promise<readonly MergeRequestRow[]> {
      // Platform-ops read (chartwarden_admin break-glass surface; no chartwarden_app grant). The open dedup
      // queue, newest first.
      // GAP-060 — through the migration-0205 SECURITY DEFINER reader. This USED to be a direct
      // `db.select().from(MERGE)`, which is a hard `permission denied` on the app pool: migration 0019
      // gave `merge_request` GRANT ALL to `chartwarden_admin` and NO `chartwarden_app` grant at all (the comment
      // two lines up said so while the query below ignored it). So the dedup queue 500'd next to the
      // three 501s — an admin could not see the merges they could not approve.
      const result = await db.execute(
        sql`SELECT * FROM mdm_canonical_writer_list_merge_requests()`,
      );
      const rows =
        (result as unknown as { rows?: readonly MergeQueueRow[] }).rows ?? ([] as MergeQueueRow[]);
      return rows.map((r) => ({
        id: r.id,
        kind: r.entity_kind as MdmEntityKind,
        canonicalId: r.canonical_id,
        duplicateId: r.duplicate_id,
        status: r.status as MergeRequestRow["status"],
        evidence: (r.evidence ?? {}) as Readonly<Record<string, unknown>>,
      }));
    },

    // GAP-060 — the §7.6 governance writes, live. Each runs ONE migration-0205 SECURITY DEFINER
    // function that does the whole state change atomically (claim the row FOR UPDATE, move the
    // canonical, settle the workflow row) — the alternative, doing it in three app-side statements,
    // would leave a window where the duplicate redirects but the merge still reads `pending`.
    async approveMerge(mergeId, actorUserId) {
      const result = await db.execute(
        sql`SELECT * FROM mdm_canonical_writer_approve_merge(${mergeId}, ${actorUserId})`,
      );
      const row = (
        result as unknown as { rows?: Array<{ duplicate_id: string; canonical_id: string }> }
      ).rows?.[0];
      // The function raises on every refusal path (unknown / not-pending / unsupported kind / survivor
      // absent or itself merged), so a zero-row return means a contract change, not a business outcome.
      if (!row) throw new Error(`merge approval for ${mergeId} returned no row`);
      return { duplicateId: row.duplicate_id, canonicalId: row.canonical_id };
    },

    async rejectMerge(mergeId, reason, actorUserId) {
      const result = await db.execute(
        sql`SELECT mdm_canonical_writer_reject_merge(${mergeId}, ${reason}, ${actorUserId}) AS settled`,
      );
      const settled = Number(
        (result as unknown as { rows?: Array<{ settled?: number }> }).rows?.[0]?.settled ?? 0,
      );
      // 0 rows = the proposal is absent or already settled. A silent success there would tell an admin
      // acting on a stale queue that they rejected something they did not.
      if (settled === 0) {
        throw new ChartWardenError(
          "NOT_FOUND",
          `merge request ${mergeId} is not open for rejection`,
          404,
        );
      }
    },

    async promoteProvisional(provisionalId, actorUserId) {
      const result = await db.execute(
        sql`SELECT mdm_canonical_writer_promote_provisional(${provisionalId}, ${actorUserId}) AS canonical_id`,
      );
      const canonicalId = (result as unknown as { rows?: Array<{ canonical_id?: string }> })
        .rows?.[0]?.canonical_id;
      if (!canonicalId) throw new Error(`promotion of ${provisionalId} returned no canonical id`);
      return { canonicalId };
    },

    async nppesLookup(npi) {
      // On-demand single-NPI match against the canonical physician set (a read — the canonical write
      // path is the §4.3 nightly job / §7.6 writer surface). `matched` ⇔ a canonical NPI exists.
      const rows = await db.select({ id: PH.id }).from(PH).where(eq(PH.npi, npi)).limit(1);
      const canonicalId = rows[0]?.id ?? null;
      return { matched: canonicalId !== null, canonicalId };
    },

    async nppesSyncLog(): Promise<readonly NppesSyncRun[]> {
      // GAP-174 — through the migration-0470 SECURITY DEFINER reader. This USED to be a direct
      // `db.select().from(SYNC)`, a hard `permission denied` (500) on the app pool: migration 0019 §6 gave
      // `nppes_sync_log` GRANT ALL to `chartwarden_admin` and NO `chartwarden_app` grant. Same defect GAP-060 fixed
      // for `merge_request`, same remedy.
      const result = await db.execute(
        sql`SELECT * FROM mdm_canonical_writer_list_nppes_sync_log(${NPPES_SYNC_LOG_LIMIT})`,
      );
      const rows =
        (result as unknown as { rows?: readonly NppesSyncLogRow[] }).rows ??
        ([] as NppesSyncLogRow[]);
      return rows.map((r) => ({
        id: r.id,
        mode: r.mode as NppesSyncRun["mode"],
        outcome: r.outcome as NppesSyncRun["outcome"],
      }));
    },
  };
}
