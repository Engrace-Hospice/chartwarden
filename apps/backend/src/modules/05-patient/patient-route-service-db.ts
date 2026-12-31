// apps/backend/src/modules/05-patient — PRODUCTION PatientRouteService, READ-first (M5 §4.2).
//
// The census + chart-resolve READS (list / getPatient) run on a real Drizzle query over the M5-owned
// `patient` table inside withOrgContext, so RLS scopes by app.org_id. The census fields (mrn, legal
// name, dob, status) are PLAINTEXT on `patient` (mrn is denormalised there for exactly this hot path;
// only ssn/state_id/mbi are envelope-encrypted, on `patient_identifier`) — so no per-row decryption.
//
// All WRITES are real: admit (§7.1 matcher + patient/identifier insert), addAddress (§7.4), and the
// amendment lifecycle (§7.7 submit/decide) run under withOrgContext/RLS. Each write publishes its spec'd
// `m5.patient.*` event (GAP-016) through the injected m5 outbox port ON THE SAME TRANSACTION, so a failed
// publish rolls the write back. Remaining follow-ups: SSN + name-alias storage on admit, soft_review
// match-review rows.
import { audit } from "@chartwarden/audit";
import { type DbClient, schema } from "@chartwarden/db";
import { decodeCursor, encodeCursor } from "@chartwarden/shared/route-kit";
import { withOrgContext } from "@chartwarden/tenancy";
import { ChartWardenError, NotFoundError, ValidationError } from "@chartwarden/types";
import { type SQL, and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import {
  assertAdmitDemographicsStorable,
  insertAdmitContactDetails,
  loadMatchCandidates,
} from "./admit-matching-db";
import { changeToApply, isAmendableField, normalizeRequestedChange } from "./amendments";
import { addDaysIso, payerRankConflictAs409, replacementClosesOn } from "./coverage-intervals";
import type { M5OutboxPort } from "./deceased-db";
import {
  type PatientIdentifierCipher,
  UNBOUND_IDENTIFIER_CIPHER,
} from "./identifiers/identifier-cipher";
import {
  type PreparedSensitiveIdentifier,
  findSsnHitPatientIds,
  insertPreparedIdentifier,
  prepareSensitiveIdentifier,
} from "./identifiers/sensitive-identifiers-db";
import { insertSoftMatchReviews } from "./match-review-db";
import { runMatch } from "./matching/matcher";
import { normalizeSubject } from "./matching/normalize";
import { type PrivacyFlag, isSudReadAllowed } from "./privacy/index";
import type {
  AddAddressInput,
  AddPatientPayerInput,
  AddressView,
  AdmissionCensusSummaryPort,
  AdmitInput,
  AdmitResult,
  AssignmentView,
  CareTeamView,
  CensusMetrics,
  CreatePatientAssignmentInput,
  DemographicsView,
  IdentifierView,
  PatientPayerView,
  PatientPayerVoidReason,
  PatientRouteService,
  PatientView,
  PrivacyFlagsView,
} from "./routes/service";
import { ADMITTING_STAFF_ASSIGNMENT_ROLE } from "./seams/care-team-provider";

const ID = schema.patientIdentifiers;
const ADDR = schema.patientAddresses;
const PAYER = schema.patientPayers;
const ALIAS = schema.patientNameAliases;
const COMM = schema.patientCommunicationPreferences;
const ASSIGN = schema.patientAssignments;
const PCG = schema.patientCaregivers;
const CG = schema.caregivers;
const EC = schema.emergencyContacts;
const PFS = schema.patientPrivacyFlagSnapshots;
const MEM = schema.memberships;
const USR = schema.users;
const SENSITIVE_KINDS = new Set(["ssn", "state_id"]);

const P = schema.patients;
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

interface ListQuery {
  readonly q?: string;
  readonly status?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

const VIEW_COLUMNS = {
  id: P.id,
  organizationId: P.organizationId,
  mrn: P.mrn,
  lastName: P.legalLastName,
  firstName: P.legalFirstName,
  dob: P.dob,
  status: P.status,
} as const;

function toView(r: {
  id: string;
  organizationId: string;
  mrn: string;
  lastName: string;
  firstName: string;
  dob: string;
  status: string;
}): PatientView {
  return {
    id: r.id,
    organizationId: r.organizationId,
    mrn: r.mrn,
    lastName: r.lastName,
    firstName: r.firstName,
    dob: r.dob,
    status: r.status,
  };
}

/**
 * The signed keyset payload: only the id of the last row of the previous page. Its sort key (legal name) is
 * re-read in SQL, so no patient name travels in a URL (proxy logs, history, Referer).
 */
interface PatientCursor {
  readonly id: string;
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isPatientCursor = (value: unknown): value is PatientCursor =>
  typeof (value as Partial<PatientCursor> | null)?.id === "string" &&
  UUID_SHAPE.test((value as PatientCursor).id);

/** Build the production PatientRouteService — reads + writes are real Drizzle over the patient tables. */
const NOOP_OUTBOX: M5OutboxPort = { publish: async () => undefined };
export interface PatientPayerClaimReferencePort {
  hasNonVoidClaim(tx: DbClient, organizationId: string, payerRowId: string): Promise<boolean>;
}

const UNBOUND_PAYER_CLAIM_REFERENCES: PatientPayerClaimReferencePort = {
  async hasNonVoidClaim() {
    throw new ChartWardenError(
      "PAYER_CLAIM_REFERENCE_CHECK_UNBOUND",
      "Payer coverage cannot be voided until the claim-reference check is available.",
      503,
    );
  },
};

export function createDbPatientRouteService(
  db: DbClient,
  outbox: M5OutboxPort = NOOP_OUTBOX,
  ports: {
    readonly admissionSummary?: AdmissionCensusSummaryPort;
    /** GAP-010: the per-tenant DEK envelope for ssn / state_id. Unbound by default: SSN capture then answers 503. */
    readonly identifierCipher?: PatientIdentifierCipher;
    /** #874: cross-module logical claim references, resolved at the composition root on this transaction. */
    readonly payerClaimReferences?: PatientPayerClaimReferencePort;
  } = {},
): PatientRouteService {
  const identifierCipher = ports.identifierCipher ?? UNBOUND_IDENTIFIER_CIPHER;
  const payerClaimReferences = ports.payerClaimReferences ?? UNBOUND_PAYER_CLAIM_REFERENCES;
  const list = async (
    organizationId: string,
    query: ListQuery,
    scope: readonly string[] | null,
  ) => {
    const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(query.limit ?? DEFAULT_LIMIT)));
    const c = decodeCursor(organizationId, query.cursor, isPatientCursor);
    // §7.5 (F-096) — the caseload narrowing, IN THE SQL. `scope === null` is the org-wide reader; a
    // named set becomes `patient.id = ANY(:ids)`, which is the filter the spec asks for by name.
    //
    // The empty set returns a constant-false predicate rather than NO predicate. That is the whole security property:
    // `if (scope.length > 0)` reads as a harmless guard against an empty `IN ()` and means an actor with
    // no caseload reads the entire tenant — the fail-open this narrowing exists to prevent, aimed at
    // exactly the actor who should see least. Drizzle's `inArray` with an empty array is itself a
    // no-op in some versions, so the constant is written out rather than relied upon.
    const narrowing =
      scope === null
        ? undefined
        : scope.length === 0
          ? (sql`false` as SQL)
          : (inArray(P.id, [...scope]) as SQL);
    const where = and(
      narrowing,
      query.status ? eq(P.status, query.status as typeof P.$inferSelect.status) : undefined,
      query.q
        ? (or(
            ilike(P.legalLastName, `%${query.q}%`),
            ilike(P.legalFirstName, `%${query.q}%`),
            ilike(P.mrn, `%${query.q}%`),
          ) as SQL)
        : undefined,
      // ascending (lastName, firstName, id) strictly after the cursor row, its key read under the same RLS
      c
        ? (sql`(${P.legalLastName}, ${P.legalFirstName}, ${P.id}) > (SELECT p2.legal_last_name, p2.legal_first_name, p2.id FROM ${P} p2 WHERE p2.id = ${c.id}::uuid)` as SQL)
        : undefined,
    );
    return withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const rows = await tx
        .select(VIEW_COLUMNS)
        .from(P)
        .where(where)
        .orderBy(asc(P.legalLastName), asc(P.legalFirstName), asc(P.id))
        .limit(limit + 1);
      const views = rows.map(toView);
      if (views.length > limit) {
        const page = views.slice(0, limit);
        const last = page[page.length - 1]!;
        const anchor: PatientCursor = { id: last.id };
        return { items: page, nextCursor: encodeCursor(organizationId, anchor) };
      }
      return { items: views, nextCursor: null };
    });
  };

  // §4.2 census KPI strip — a single COUNT…GROUP BY status, org-scoped by RLS under withOrgContext.
  const censusMetrics = async (organizationId: string): Promise<CensusMetrics> => {
    const counts = await withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const rows = await tx
        .select({ status: P.status, n: sql<number>`count(*)::int` })
        .from(P)
        .groupBy(P.status);
      const byStatus: Record<string, number> = {};
      let total = 0;
      for (const r of rows) {
        byStatus[r.status] = r.n;
        total += r.n;
      }
      return { total, byStatus };
    });
    // GAP-119 — the admission-owned KPIs come from M6's published summary (org-explicit, counts only). Its
    // own transaction, after the census one is closed; a failure degrades the strip, it never fails the read.
    let admissions: CensusMetrics["admissions"] = null;
    if (ports.admissionSummary) {
      try {
        admissions = await ports.admissionSummary(organizationId);
      } catch {
        admissions = null;
      }
    }
    return { ...counts, admissions };
  };

  const getPatient = async (organizationId: string, id: string): Promise<PatientView | null> =>
    withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const rows = await tx.select(VIEW_COLUMNS).from(P).where(eq(P.id, id)).limit(1);
      return rows[0] ? toView(rows[0]) : null;
    });

  // §3.3 Demographics tab: legal name parts + DOB + the USCDI SOGI/race/ethnicity/marital codes
  // (M38 value-set labels resolved on the client) + preferred language (a left-join on the
  // one-row-per-patient comm preference) + name aliases. RLS scopes everything to app.org_id.
  const getDemographics = async (
    organizationId: string,
    id: string,
  ): Promise<DemographicsView | null> =>
    withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const rows = await tx
        .select({
          id: P.id,
          mrn: P.mrn,
          legalFirstName: P.legalFirstName,
          legalMiddleName: P.legalMiddleName,
          legalLastName: P.legalLastName,
          legalNameSuffix: P.legalNameSuffix,
          dob: P.dob,
          status: P.status,
          sexAssignedAtBirth: P.sexAssignedAtBirth,
          genderIdentityCode: P.genderIdentityCode,
          sexualOrientationCode: P.sexualOrientationCode,
          pronounsCode: P.pronounsCode,
          maritalStatusCode: P.maritalStatusCode,
          raceCodes: P.raceCodes,
          ethnicityCodes: P.ethnicityCodes,
          preferredLanguageCode: COMM.preferredLanguageCode,
        })
        .from(P)
        .leftJoin(COMM, eq(COMM.patientId, P.id))
        .where(eq(P.id, id))
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      const aliases = await tx
        .select({
          kind: ALIAS.kind,
          fullName: ALIAS.fullName,
          firstName: ALIAS.firstName,
          middleName: ALIAS.middleName,
          lastName: ALIAS.lastName,
        })
        .from(ALIAS)
        .where(eq(ALIAS.patientId, id))
        .orderBy(asc(ALIAS.kind));
      return {
        id: r.id,
        mrn: r.mrn,
        legalFirstName: r.legalFirstName,
        legalMiddleName: r.legalMiddleName ?? null,
        legalLastName: r.legalLastName,
        legalNameSuffix: r.legalNameSuffix ?? null,
        dob: r.dob,
        status: r.status,
        sexAssignedAtBirth: r.sexAssignedAtBirth,
        genderIdentityCode: r.genderIdentityCode ?? null,
        sexualOrientationCode: r.sexualOrientationCode ?? null,
        pronounsCode: r.pronounsCode ?? null,
        maritalStatusCode: r.maritalStatusCode ?? null,
        raceCodes: r.raceCodes ?? [],
        ethnicityCodes: r.ethnicityCodes ?? [],
        preferredLanguageCode: r.preferredLanguageCode ?? null,
        aliases: aliases.map((a) => ({
          kind: a.kind,
          fullName: a.fullName ?? null,
          firstName: a.firstName ?? null,
          middleName: a.middleName ?? null,
          lastName: a.lastName ?? null,
        })),
      };
    });

  // §3.3/§2.2 Identifiers tab. MASKED BY CONSTRUCTION: ssn/state_id rows return `value: null` and only
  // the `value_last4` tail — the `value_encrypted` ciphertext is NEVER selected here, so no decryption
  // and no leak. Full reveal is a separate `phi.read_ssn`-gated read (M5 SSN decryption follow-up).
  const getIdentifiers = async (
    organizationId: string,
    id: string,
  ): Promise<IdentifierView[] | null> =>
    withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const exists = await tx.select({ id: P.id }).from(P).where(eq(P.id, id)).limit(1);
      if (!exists[0]) return null;
      const rows = await tx
        .select({
          id: ID.id,
          kind: ID.kind,
          value: ID.value,
          valueLast4: ID.valueLast4,
          issuer: ID.issuer,
          effectiveFrom: ID.effectiveFrom,
          effectiveTo: ID.effectiveTo,
        })
        .from(ID)
        .where(eq(ID.patientId, id))
        .orderBy(asc(ID.kind), asc(ID.effectiveFrom));
      return rows.map((r) => {
        const sensitive = SENSITIVE_KINDS.has(r.kind);
        return {
          id: r.id,
          kind: r.kind,
          value: sensitive ? null : r.value,
          last4: sensitive ? (r.valueLast4 ?? null) : null,
          sensitive,
          issuer: r.issuer ?? null,
          effectiveFrom: r.effectiveFrom,
          effectiveTo: r.effectiveTo ?? null,
        };
      });
    });

  // Insert the patient row (+ its mrn / mbi identifiers and primary address / phone / email) — the census
  // reads patient.mrn (denormalised), patient_identifier is the source of truth. SSN is refused upstream
  // (GAP-010: no envelope-encrypted writer yet); name_alias is a follow-up. Returns the new patient id.
  type Tx = Parameters<Parameters<DbClient["transaction"]>[0]>[0];
  const emitPatientEvent = (
    tx: Tx,
    organizationId: string,
    patientId: string,
    eventName: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> =>
    outbox.publish(tx as unknown as DbClient, {
      eventName,
      payload: { patientId, organizationId, ...extra },
      organizationId,
      aggregateKind: "patient",
      aggregateId: patientId,
    });

  async function insertPatient(
    tx: Tx,
    organizationId: string,
    input: AdmitInput,
    bypass?: { readonly actorUserId: string; readonly justification: string | null },
    ssn?: PreparedSensitiveIdentifier | null,
  ): Promise<string> {
    const mrn = `MRN-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
    const today = new Date().toISOString().slice(0, 10);
    const inserted = (await tx
      .insert(P)
      .values({
        organizationId,
        mrn,
        legalFirstName: input.firstName,
        legalLastName: input.lastName,
        dob: input.dob,
        sexAssignedAtBirth: input.administrativeSex,
        status: "prospective",
      })
      .returning({ id: P.id })) as Array<{ id: string }>;
    const patientId = inserted[0]!.id;
    await tx
      .insert(ID)
      .values({ patientId, organizationId, kind: "mrn", value: mrn, effectiveFrom: today });
    if (input.mbi) {
      await tx
        .insert(ID)
        .values({ patientId, organizationId, kind: "mbi", value: input.mbi, effectiveFrom: today });
    }
    // GAP-010: the SSN was validated, sealed and blind-indexed BEFORE this transaction wrote anything; this is
    // only the INSERT of that envelope (value NULL, ciphertext + last4 + index + DEK version).
    if (ssn) await insertPreparedIdentifier(tx, organizationId, patientId, ssn, today);
    await insertAdmitContactDetails(tx, organizationId, patientId, input, today);
    if (bypass) {
      await audit(
        tx,
        {
          organizationId,
          userId: bypass.actorUserId,
          correlationId: `patient-create-bypass:${patientId}`,
        },
        {
          eventType: "patient.create_bypass_match",
          resourceKind: "patient",
          resourceId: patientId,
          outcome: "success",
          severity: "critical",
          context: { patientId, byUserId: bypass.actorUserId, justification: bypass.justification },
        },
      );
    }
    await emitPatientEvent(tx, organizationId, patientId, "m5.patient.created", { mrn });
    return patientId;
  }

  // §7.1 admission: run the matcher against the org's existing patients (name + dob + plaintext MBI;
  // SSN feeds only the deterministic SSN+DOB rule, fed from the blind index — no row is decrypted).
  // hard_block → 409 at the route; otherwise insert and return created/soft_review.
  const admit = async (
    organizationId: string,
    input: AdmitInput,
    actorUserId: string,
  ): Promise<AdmitResult> =>
    withOrgContext(db, { organizationId, userId: actorUserId }, async (tx) => {
      assertAdmitDemographicsStorable(input);
      const incoming = normalizeSubject(input);
      // GAP-010: seal + index the SSN FIRST. An unbound / destroyed key ring throws here, before any row is
      // written, so the request is refused (503 at the route) and no patient exists without the SSN it asked to keep.
      const ssn = incoming.ssn
        ? await prepareSensitiveIdentifier(identifierCipher, organizationId, {
            kind: "ssn",
            value: incoming.ssn,
          })
        : null;
      // GAP-009: a bypass is only reachable through the route's patient.create_bypass_match + step-up
      // gate; the critical audit rides the same transaction as the row it let through.
      if (input.bypassMatchReview) {
        const patientId = await insertPatient(
          tx,
          organizationId,
          input,
          { actorUserId, justification: input.bypassJustification ?? null },
          ssn,
        );
        return { outcome: "created", patientId };
      }
      const ssnProbe = incoming.ssn
        ? {
            ssn: incoming.ssn,
            hitPatientIds: await findSsnHitPatientIds(
              tx,
              identifierCipher,
              organizationId,
              incoming.ssn,
            ),
          }
        : undefined;
      const result = runMatch(incoming, await loadMatchCandidates(tx, ssnProbe));
      if (result.outcome === "hard_block") {
        // GAP-010: an SSN+DOB block is a probe of "does this SSN exist in my tenant", so it leaves a trail. The
        // block RETURNS (never throws) so this row commits. Rule name + the existing id only — never the SSN or token.
        if (result.matchedOn === "ssn_dob") {
          await audit(
            tx,
            {
              organizationId,
              userId: actorUserId,
              correlationId: `patient-admit-ssn-dob-block:${result.existingPatientId}`,
            },
            {
              eventType: "patient.create_blocked_ssn_dob",
              resourceKind: "patient",
              resourceId: result.existingPatientId,
              outcome: "denied",
              severity: "warn",
              context: { existingPatientId: result.existingPatientId, rule: "ssn_dob" },
            },
          );
        }
        return {
          outcome: "hard_block",
          existingPatientId: result.existingPatientId,
          matchedOn: String(result.matchedOn),
        };
      }
      const patientId = await insertPatient(tx, organizationId, input, undefined, ssn);
      // §7.3 (GAP-019): one open patient_match_review per soft candidate, in this same transaction.
      if (result.outcome === "soft_review") {
        const matchReviewIds = await insertSoftMatchReviews(
          tx,
          organizationId,
          patientId,
          incoming,
          result.reviewCandidates,
        );
        return { outcome: "soft_review", patientId, matchReviewIds };
      }
      return { outcome: "created", patientId };
    });

  const SIXTY_DAYS_MS = 60 * 24 * 3600 * 1000;

  // §3.3 / D5: the append-only address history. `current` (effective_to IS NULL) rows render as the
  // live addresses; closed rows render as history. RLS scopes by app.org_id. 404 (null) when the
  // patient is absent / out of org (§7.5 no-leak), mirroring getIdentifiers.
  const listAddresses = async (
    organizationId: string,
    patientId: string,
  ): Promise<AddressView[] | null> =>
    withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const exists = await tx.select({ id: P.id }).from(P).where(eq(P.id, patientId)).limit(1);
      if (!exists[0]) return null;
      const rows = await tx
        .select({
          id: ADDR.id,
          kind: ADDR.kind,
          line1: ADDR.line1,
          line2: ADDR.line2,
          city: ADDR.city,
          state: ADDR.state,
          postalCode: ADDR.postalCode,
          country: ADDR.country,
          county: ADDR.county,
          isPrimary: ADDR.isPrimary,
          effectiveFrom: ADDR.effectiveFrom,
          effectiveTo: ADDR.effectiveTo,
          geocodeLat: ADDR.geocodeLat,
          geocodeLng: ADDR.geocodeLng,
        })
        .from(ADDR)
        .where(eq(ADDR.patientId, patientId))
        // current first (effective_to NULLS FIRST via the boolean), then primary, then newest.
        .orderBy(asc(ADDR.effectiveTo), desc(ADDR.isPrimary), desc(ADDR.effectiveFrom));
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        line1: r.line1,
        line2: r.line2 ?? null,
        city: r.city,
        state: r.state ?? null,
        postalCode: r.postalCode,
        country: r.country,
        county: r.county ?? null,
        isPrimary: r.isPrimary,
        current: r.effectiveTo === null,
        effectiveFrom: r.effectiveFrom,
        effectiveTo: r.effectiveTo ?? null,
        geocodeLat: r.geocodeLat ?? null,
        geocodeLng: r.geocodeLng ?? null,
      }));
    });

  // §3.4 Coverage / Payers tab: the patient's insurance coverages, ranked (1 = primary). `payer_id`
  // names an M40 canonical Payer — the display NAME is resolved on the client via the MDM client/seam
  // (no cross-module schema import here). RLS scopes by app.org_id; 404 (null) when the patient is
  // absent / out of org (§7.5 no-leak), mirroring listAddresses. Active coverages first, then by rank.
  const listPayers = async (
    organizationId: string,
    patientId: string,
  ): Promise<PatientPayerView[] | null> =>
    withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const exists = await tx.select({ id: P.id }).from(P).where(eq(P.id, patientId)).limit(1);
      if (!exists[0]) return null;
      const rows = await tx
        .select({
          id: PAYER.id,
          payerId: PAYER.payerId,
          rank: PAYER.rank,
          coverageKind: PAYER.coverageKind,
          subscriberId: PAYER.subscriberId,
          groupNumber: PAYER.groupNumber,
          binPcn: PAYER.binPcn,
          effectiveFrom: PAYER.effectiveFrom,
          effectiveTo: PAYER.effectiveTo,
        })
        .from(PAYER)
        .where(eq(PAYER.patientId, patientId))
        // active first (effective_to NULLS FIRST via the boolean), then by rank ascending.
        .orderBy(asc(PAYER.effectiveTo), asc(PAYER.rank));
      return rows.map((r) => ({
        id: r.id,
        payerId: r.payerId,
        rank: r.rank,
        coverageKind: r.coverageKind,
        subscriberId: r.subscriberId,
        groupNumber: r.groupNumber ?? null,
        binPcn: r.binPcn ?? null,
        current: r.effectiveTo === null,
        effectiveFrom: r.effectiveFrom,
        effectiveTo: r.effectiveTo ?? null,
      }));
    });

  const addPayer = async (
    organizationId: string,
    patientId: string,
    input: AddPatientPayerInput,
    actorUserId: string,
  ): Promise<PatientPayerView> =>
    payerRankConflictAs409(() =>
      withOrgContext(
        db,
        {
          organizationId,
          userId: actorUserId,
        },
        async (tx) => {
          /*
           * Fail closed if the patient does not belong to the current
           * organization / is not visible under RLS.
           */
          const [patient] = await tx
            .select({
              id: P.id,
            })
            .from(P)
            .where(eq(P.id, patientId))
            .limit(1)
            // #877 — this is the exclusive side of the per-patient coverage namespace lock.
            // Claim assembly holds FOR SHARE on the same stable row while it snapshots coverage
            // and writes the claim, preventing a previously absent higher-priority rank from being
            // inserted as a phantom before the claim commits.
            .for("update");

          if (!patient) {
            throw new Error(`patient ${patientId} not found`);
          }

          /*
           * #845 — one inclusive interval convention (`coverage-intervals.ts`): the current coverage at this rank
           * closes the day BEFORE its replacement starts, so the two never share a day. History is preserved (the
           * old row is closed, never rewritten). The row is locked first so a concurrent replacement waits and then
           * finds no open row; its insert then trips `patient_payer_active_rank_unique` / the 1291 exclusion
           * constraint and is mapped to a typed 409 below, never a second overlapping coverage.
           */
          const [current] = await tx
            .select({ id: PAYER.id, effectiveFrom: PAYER.effectiveFrom })
            .from(PAYER)
            .where(
              and(
                eq(PAYER.patientId, patientId),
                eq(PAYER.rank, input.rank),
                isNull(PAYER.effectiveTo),
              ),
            )
            .for("update");
          if (current) {
            await tx
              .update(PAYER)
              .set({ effectiveTo: replacementClosesOn(current.effectiveFrom, input.effectiveFrom) })
              .where(eq(PAYER.id, current.id));
          } else {
            addDaysIso(input.effectiveFrom, 0); // reject a non-date before it reaches the date column as a 500
          }

          const [inserted] = await tx
            .insert(PAYER)
            .values({
              organizationId,
              patientId,

              payerId: input.payerId,

              rank: input.rank,

              coverageKind: input.coverageKind as typeof PAYER.$inferInsert.coverageKind,

              subscriberId: input.subscriberId,

              groupNumber: input.groupNumber ?? null,

              binPcn: input.binPcn ?? null,

              effectiveFrom: input.effectiveFrom,

              effectiveTo: null,
            })
            .returning({
              id: PAYER.id,
              payerId: PAYER.payerId,
              rank: PAYER.rank,
              coverageKind: PAYER.coverageKind,
              subscriberId: PAYER.subscriberId,
              groupNumber: PAYER.groupNumber,
              binPcn: PAYER.binPcn,
              effectiveFrom: PAYER.effectiveFrom,
              effectiveTo: PAYER.effectiveTo,
            });

          if (!inserted) {
            throw new Error("patient payer insert failed");
          }

          await emitPatientEvent(tx, organizationId, patientId, "m5.patient.payer_changed");

          return {
            id: inserted.id,
            payerId: inserted.payerId,
            rank: inserted.rank,
            coverageKind: inserted.coverageKind,
            subscriberId: inserted.subscriberId,
            groupNumber: inserted.groupNumber ?? null,
            binPcn: inserted.binPcn ?? null,
            current: inserted.effectiveTo === null,
            effectiveFrom: inserted.effectiveFrom,
            effectiveTo: inserted.effectiveTo ?? null,
          };
        },
      ),
    );

  const voidPayer = async (
    organizationId: string,
    patientId: string,
    payerRowId: string,
    reason: PatientPayerVoidReason,
    actorUserId: string,
  ): Promise<PatientPayerView> =>
    withOrgContext(db, { organizationId, userId: actorUserId }, async (tx) => {
      // Same namespace lock and order as #877: patient first, payer row second. Claim assembly's
      // FOR SHARE lock therefore finishes before this correction checks references and changes history.
      const [patient] = await tx
        .select({ id: P.id })
        .from(P)
        .where(and(eq(P.id, patientId), eq(P.organizationId, organizationId)))
        .limit(1)
        .for("update");
      if (!patient) throw new NotFoundError("patient payer");

      const [row] = await tx
        .select({
          id: PAYER.id,
          payerId: PAYER.payerId,
          rank: PAYER.rank,
          coverageKind: PAYER.coverageKind,
          subscriberId: PAYER.subscriberId,
          groupNumber: PAYER.groupNumber,
          binPcn: PAYER.binPcn,
          effectiveFrom: PAYER.effectiveFrom,
          effectiveTo: PAYER.effectiveTo,
        })
        .from(PAYER)
        .where(
          and(
            eq(PAYER.id, payerRowId),
            eq(PAYER.patientId, patientId),
            eq(PAYER.organizationId, organizationId),
          ),
        )
        .limit(1)
        .for("update");
      if (!row) throw new NotFoundError("patient payer");
      if (row.effectiveTo !== null && row.effectiveTo < row.effectiveFrom) {
        throw new ChartWardenError(
          "PAYER_ALREADY_VOIDED",
          "This payer coverage row is already voided.",
          409,
        );
      }
      if (
        await payerClaimReferences.hasNonVoidClaim(
          tx as unknown as DbClient,
          organizationId,
          payerRowId,
        )
      ) {
        throw new ChartWardenError(
          "PAYER_ROW_IN_USE",
          "This payer coverage is referenced by a non-void claim and cannot be voided.",
          409,
        );
      }

      const effectiveTo = addDaysIso(row.effectiveFrom, -1);
      await tx
        .update(PAYER)
        .set({ effectiveTo })
        .where(
          and(
            eq(PAYER.id, payerRowId),
            eq(PAYER.patientId, patientId),
            eq(PAYER.organizationId, organizationId),
          ),
        );
      await audit(
        tx,
        {
          organizationId,
          userId: actorUserId,
          correlationId: `patient-payer-void:${payerRowId}`,
        },
        {
          eventType: "patient.payer_voided",
          resourceKind: "patient_payer",
          resourceId: payerRowId,
          outcome: "success",
          severity: "critical",
          context: { patientId, payerRowId, reason },
        },
      );
      await emitPatientEvent(tx, organizationId, patientId, "m5.patient.payer_changed");
      return {
        id: row.id,
        payerId: row.payerId,
        rank: row.rank,
        coverageKind: row.coverageKind,
        subscriberId: row.subscriberId,
        groupNumber: row.groupNumber ?? null,
        binPcn: row.binPcn ?? null,
        current: false,
        effectiveFrom: row.effectiveFrom,
        effectiveTo,
      };
    });

  // §3.4/§3.5 Care Team & Assignments tab: the clinical assignment roster (`patient_assignment`) +
  // the caregiver involvements (`patient_caregiver` ⨝ `caregiver`) + the emergency contacts. Each is
  // an M5-owned read under RLS (app.org_id). The assignment's clinician is returned as a bare
  // `clinicianUserId` — the staff NAME crosses into M2, so the client resolves it through the M2
  // roster (no cross-module schema import here), mirroring the §3.4 payer → M40 client-edge resolution.
  // 404 (null) when the patient is absent / out of org (§7.5 no-leak), like listAddresses/listPayers.
  const getCareTeam = async (
    organizationId: string,
    patientId: string,
  ): Promise<CareTeamView | null> =>
    withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const exists = await tx.select({ id: P.id }).from(P).where(eq(P.id, patientId)).limit(1);
      if (!exists[0]) return null;

      const assignmentRows = await tx
        .select({
          id: ASSIGN.id,
          clinicianUserId: ASSIGN.clinicianUserId,
          role: ASSIGN.role,
          assignedAt: ASSIGN.assignedAt,
          unassignedAt: ASSIGN.unassignedAt,
        })
        .from(ASSIGN)
        // `admitting_staff` is an access grant, not a care-team member: kept off the displayed roster.
        .where(
          and(eq(ASSIGN.patientId, patientId), ne(ASSIGN.role, ADMITTING_STAFF_ASSIGNMENT_ROLE)),
        )
        // active first (unassigned_at NULLS FIRST via the boolean), then newest assignment.
        .orderBy(asc(ASSIGN.unassignedAt), desc(ASSIGN.assignedAt));

      // Names come through the IN-ORG membership (`user` is not RLS'd): suspended members are included so past
      // assignments still resolve; a user with no membership here resolves to null. Display name only.
      const clinicianIds = [...new Set(assignmentRows.map((r) => r.clinicianUserId))];
      const nameRows =
        clinicianIds.length === 0
          ? []
          : await tx
              .select({ userId: MEM.userId, name: USR.name })
              .from(MEM)
              .innerJoin(USR, eq(USR.id, MEM.userId))
              .where(
                and(eq(MEM.organizationId, organizationId), inArray(MEM.userId, clinicianIds)),
              );
      const nameByUser = new Map(nameRows.map((r) => [r.userId, r.name]));

      const caregiverRows = await tx
        .select({
          id: PCG.id,
          caregiverId: PCG.caregiverId,
          firstName: CG.firstName,
          lastName: CG.lastName,
          phone: CG.phone,
          email: CG.email,
          relationship: PCG.relationship,
          isPrimary: PCG.isPrimary,
          isLegalRepresentative: PCG.isLegalRepresentative,
          lrAuthority: PCG.lrAuthority,
          involvementTo: PCG.involvementTo,
        })
        .from(PCG)
        .innerJoin(CG, eq(CG.id, PCG.caregiverId))
        .where(eq(PCG.patientId, patientId))
        // current first (involvement_to NULLS FIRST), then primary, then by relationship.
        .orderBy(asc(PCG.involvementTo), desc(PCG.isPrimary), asc(PCG.relationship));

      const contactRows = await tx
        .select({
          id: EC.id,
          name: EC.name,
          relationship: EC.relationship,
          phone: EC.phone,
          email: EC.email,
          priority: EC.priority,
        })
        .from(EC)
        .where(eq(EC.patientId, patientId))
        .orderBy(asc(EC.priority));

      return {
        assignments: assignmentRows.map((r) => ({
          id: r.id,
          clinicianUserId: r.clinicianUserId,
          displayName: nameByUser.get(r.clinicianUserId)?.trim() || null,
          role: r.role,
          assignedAt: r.assignedAt,
          unassignedAt: r.unassignedAt ?? null,
          current: r.unassignedAt === null,
        })),
        caregivers: caregiverRows.map((r) => ({
          id: r.id,
          caregiverId: r.caregiverId,
          firstName: r.firstName,
          lastName: r.lastName,
          relationship: r.relationship,
          isPrimary: r.isPrimary,
          isLegalRepresentative: r.isLegalRepresentative,
          lrAuthority: r.lrAuthority,
          phone: r.phone ?? null,
          email: r.email ?? null,
          current: r.involvementTo === null,
        })),
        emergencyContacts: contactRows.map((r) => ({
          id: r.id,
          name: r.name,
          relationship: r.relationship,
          phone: r.phone,
          email: r.email ?? null,
          priority: r.priority,
        })),
      };
    });

  const createAssignment = async (
    organizationId: string,
    patientId: string,
    input: CreatePatientAssignmentInput,
    _actorUserId: string,
  ): Promise<AssignmentView> =>
    withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const [patient] = await tx.select({ id: P.id }).from(P).where(eq(P.id, patientId)).limit(1);
      if (!patient) throw new ChartWardenError("NOT_FOUND", "patient not found", 404);
      const [membership] = await tx
        .select({ userId: MEM.userId, status: MEM.status })
        .from(MEM)
        .where(eq(MEM.id, input.clinicianMembershipId))
        .limit(1);
      if (!membership || membership.status !== "active")
        throw new ChartWardenError(
          "CLINICIAN_MEMBERSHIP_INVALID",
          "The selected clinician is not an active member of this organization.",
          422,
        );
      const duplicate = await tx
        .select({ id: ASSIGN.id })
        .from(ASSIGN)
        .where(
          and(
            eq(ASSIGN.patientId, patientId),
            eq(ASSIGN.clinicianUserId, membership.userId),
            eq(ASSIGN.role, input.role as never),
            isNull(ASSIGN.unassignedAt),
          ),
        )
        .limit(1);
      if (duplicate[0])
        throw new ChartWardenError(
          "ACTIVE_ASSIGNMENT_EXISTS",
          "This clinician already has this active care team role.",
          409,
        );
      const [row] = await tx
        .insert(ASSIGN)
        .values({
          patientId,
          organizationId,
          clinicianUserId: membership.userId,
          role: input.role as never,
          assignedAt: input.assignedAt ?? new Date().toISOString().slice(0, 10),
        })
        .returning();
      if (!row) throw new Error("patient assignment insert failed");
      await outbox.publish(tx as DbClient, {
        eventName: "m5.patient.assignment_created",
        payload: { organizationId, patientId, clinicianUserId: row.clinicianUserId },
        organizationId,
        aggregateKind: "patient_assignment",
        aggregateId: row.id,
      });
      return {
        id: row.id,
        clinicianUserId: row.clinicianUserId,
        role: row.role,
        assignedAt: row.assignedAt,
        unassignedAt: null,
        current: true,
      };
    });

  const endAssignment = async (
    organizationId: string,
    patientId: string,
    assignmentId: string,
    _actorUserId: string,
  ): Promise<AssignmentView> =>
    withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const [row] = await tx
        .select()
        .from(ASSIGN)
        .where(and(eq(ASSIGN.id, assignmentId), eq(ASSIGN.patientId, patientId)))
        .limit(1);
      if (!row) throw new ChartWardenError("NOT_FOUND", "care team assignment not found", 404);
      if (row.unassignedAt)
        throw new ChartWardenError(
          "ASSIGNMENT_ALREADY_ENDED",
          "This care team assignment has already ended.",
          409,
        );
      const [ended] = await tx
        .update(ASSIGN)
        .set({ unassignedAt: new Date().toISOString().slice(0, 10) })
        .where(eq(ASSIGN.id, assignmentId))
        .returning();
      if (!ended) throw new Error("patient assignment end failed");
      await outbox.publish(tx as DbClient, {
        eventName: "m5.patient.assignment_ended",
        payload: { organizationId, patientId, clinicianUserId: ended.clinicianUserId },
        organizationId,
        aggregateKind: "patient_assignment",
        aggregateId: ended.id,
      });
      return {
        id: ended.id,
        clinicianUserId: ended.clinicianUserId,
        role: ended.role,
        assignedAt: ended.assignedAt,
        unassignedAt: ended.unassignedAt,
        current: false,
      };
    });

  // §3.5 / D10 Privacy Flags tab: the patient's active privacy RESTRICTIONS, read from the
  // denormalized `patient_privacy_flag_snapshot` (recomputed from M39 `m39.consent.*` — at most one
  // live row per patient, `invalidated_at IS NULL`). A flag present = restricted. The §7.6 SUD read
  // gate is decided by the M5 privacy engine (`isSudReadAllowed`) — FAIL-CLOSED: a SUD-flagged patient
  // is non-disclosable here (the snapshot's flag is the source until the M39 consent-present signal is
  // wired live). RLS scopes by app.org_id; 404 (null) when the patient is absent / out of org
  // (§7.5 no-leak), mirroring listAddresses/listPayers/getCareTeam.
  const getPrivacyFlags = async (
    organizationId: string,
    patientId: string,
  ): Promise<PrivacyFlagsView | null> =>
    withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const exists = await tx.select({ id: P.id }).from(P).where(eq(P.id, patientId)).limit(1);
      if (!exists[0]) return null;
      const rows = await tx
        .select({ flags: PFS.flags, capturedAt: PFS.capturedAt, invalidatedAt: PFS.invalidatedAt })
        .from(PFS)
        .where(and(eq(PFS.patientId, patientId), isNull(PFS.invalidatedAt)))
        .limit(1);
      const snapshot = rows[0];
      const flags = snapshot?.flags ?? [];
      // §7.6 fail-closed: no separate consent-present signal at this layer, so the snapshot flag IS the
      // source — a SUD-restricted patient is non-disclosable (`isSudReadAllowed(flags, false)`).
      const sudDisclosable = isSudReadAllowed(flags as readonly PrivacyFlag[], false);
      return {
        flags,
        capturedAt: snapshot?.capturedAt ? snapshot.capturedAt.toISOString() : null,
        sudRestricted: flags.includes("sud"),
        sudDisclosable,
      };
    });

  // §7.4 / D5: append a patient address (US addresses require a state — patient_address CHECK) + report
  // the address-change cascade event. An `isPrimary` add performs ATOMIC primary rotation in one tx:
  // close the prior current primary (set effective_to so the partial unique index frees up), then
  // insert the new current primary. `m5.patient.address_changed` is published in the same transaction, so
  // `cascadeEmitted` is only returned when the event was really enqueued (a publish failure rolls back).
  // A write keyed by a patient id must see that patient under the caller's org (RLS). The child tables'
  // policies only compare their own organization_id, so without this a caller could attach a row — and
  // publish an event — for another tenant's patient id.
  const assertPatientVisible = async (
    tx: Tx,
    patientId: string,
    lockForUpdate = false,
  ): Promise<void> => {
    const query = tx.select({ id: P.id }).from(P).where(eq(P.id, patientId)).limit(1);
    const found = (await (lockForUpdate ? query.for("update") : query)) as Array<{ id: string }>;
    if (!found[0]) throw new NotFoundError("patient");
  };

  const addAddress = async (
    organizationId: string,
    patientId: string,
    address: AddAddressInput,
    actorUserId: string,
  ): Promise<{ addressId: string; cascadeEmitted: "m5.patient.address_changed" }> => {
    // patient_address defaults country to US and enforces a state for every US address. Validate
    // before opening the transaction so an omitted state is a client error, not a database 500.
    if (!address.state?.trim()) {
      throw new ValidationError("state is required for a US address", [
        { field: "state", code: "REQUIRED", message: "state is required for a US address" },
      ]);
    }
    return withOrgContext(db, { organizationId, userId: actorUserId }, async (tx) => {
      // Match the M5 PatientAddressReader's transaction-bound FOR SHARE lock. M24 holds that shared
      // namespace lock while it reads the effective residence window; address rotation takes the
      // exclusive side before changing primary spans, preventing a residence phantom mid-release.
      await assertPatientVisible(tx, patientId, true);
      const today = new Date().toISOString().slice(0, 10);
      if (address.isPrimary) {
        await tx
          .update(ADDR)
          .set({ effectiveTo: today })
          .where(
            and(eq(ADDR.patientId, patientId), eq(ADDR.isPrimary, true), isNull(ADDR.effectiveTo)),
          );
      }
      const inserted = (await tx
        .insert(ADDR)
        .values({
          organizationId,
          patientId,
          kind: (address.kind ?? "home") as typeof ADDR.$inferInsert.kind,
          line1: address.line1,
          line2: address.line2 ?? null,
          city: address.city,
          state: address.state ?? null,
          postalCode: address.postalCode,
          isPrimary: address.isPrimary ?? false,
          effectiveFrom: today,
        })
        .returning({ addressId: ADDR.id })) as Array<{ addressId: string }>;
      const addressId = inserted[0]!.addressId;
      await emitPatientEvent(tx, organizationId, patientId, "m5.patient.address_changed", {
        addressId,
      });
      return { addressId, cascadeEmitted: "m5.patient.address_changed" };
    });
  };

  // §7.7: open a record-amendment request; SLA due = received + 60 days. GAP-118 — a demographic request names
  // the ONE field to change and the value it should hold (closed allowlist, `./amendments`); the current value
  // is captured here so the reviewer sees what is being replaced, and an accepted request applies it.
  const submitAmendment = async (
    organizationId: string,
    patientId: string,
    input: {
      scope: string;
      rationale: string;
      requestedChange?: { fieldPath: string; requestedValue: string | null };
    },
    actorUserId: string,
  ) =>
    withOrgContext(db, { organizationId, userId: actorUserId }, async (tx) => {
      await assertPatientVisible(tx, patientId);
      const change = normalizeRequestedChange(
        input.scope,
        input.requestedChange,
        new Date().toISOString().slice(0, 10),
      );
      let requestedChanges: Record<string, unknown> = {};
      if (change) {
        let currentValue: string | null = null;
        if (isAmendableField(change.fieldPath)) {
          const col = P[change.fieldPath];
          const cur = (await tx
            .select({ current: col })
            .from(P)
            .where(eq(P.id, patientId))
            .limit(1)) as Array<{
            current: string | null;
          }>;
          currentValue = cur[0]?.current ?? null;
        }
        requestedChanges = {
          fieldPath: change.fieldPath,
          currentValue,
          requestedValue: change.requestedValue,
        };
      }
      const slaDueAt = new Date(Date.now() + SIXTY_DAYS_MS);
      const inserted = (await tx
        .insert(schema.patientAmendmentRequests)
        .values({
          organizationId,
          patientId,
          requestedByUserId: actorUserId,
          scope: input.scope,
          requestedChanges,
          rationale: input.rationale,
          status: "pending",
          slaDueAt,
        })
        .returning({
          id: schema.patientAmendmentRequests.id,
          slaDueAt: schema.patientAmendmentRequests.slaDueAt,
        })) as Array<{ id: string; slaDueAt: Date }>;
      await emitPatientEvent(
        tx,
        organizationId,
        patientId,
        "m5.patient.amendment_request_received",
        { amendmentId: inserted[0]!.id },
      );
      return {
        id: inserted[0]!.id,
        patientId,
        status: "pending" as const,
        slaDueAt: inserted[0]!.slaDueAt.toISOString(),
      };
    });

  // §7.7: accept/deny an amendment (a denial requires a reason).
  const decideAmendment = async (
    organizationId: string,
    amendmentId: string,
    decision: { accept: boolean; denialReason?: string },
    actorUserId: string,
  ) =>
    withOrgContext(db, { organizationId, userId: actorUserId }, async (tx) => {
      // GAP-118 — typed errors (a plain `Error` surfaced as a 500) and a status guard: a decided request
      // cannot be re-decided (an accepted amendment flipped to denied would rewrite the HIPAA §164.526 record).
      if (!decision.accept && !decision.denialReason)
        throw new ChartWardenError("DENIAL_REASON_REQUIRED", "A denial requires a reason.", 422);
      const rows = (await tx
        .select({
          patientId: schema.patientAmendmentRequests.patientId,
          status: schema.patientAmendmentRequests.status,
          scope: schema.patientAmendmentRequests.scope,
          requestedChanges: schema.patientAmendmentRequests.requestedChanges,
          slaDueAt: schema.patientAmendmentRequests.slaDueAt,
        })
        .from(schema.patientAmendmentRequests)
        .where(eq(schema.patientAmendmentRequests.id, amendmentId))
        .limit(1)) as Array<{
        patientId: string;
        status: string;
        scope: string;
        requestedChanges: unknown;
        slaDueAt: Date;
      }>;
      const row = rows[0];
      if (!row) throw new ChartWardenError("NOT_FOUND", "amendment request not found", 404);
      const notPending = () =>
        new ChartWardenError(
          "AMENDMENT_NOT_PENDING",
          "This amendment request has already been decided.",
          409,
        );
      if (row.status !== "pending") throw notPending();
      const status = decision.accept ? ("accepted" as const) : ("denied" as const);
      // The guard is repeated in the WHERE so two reviewers racing the same request cannot both win.
      const decided = (await tx
        .update(schema.patientAmendmentRequests)
        .set({
          status,
          denialReason: decision.denialReason ?? null,
          reviewerUserId: actorUserId || null,
          decidedAt: new Date(),
        })
        .where(
          and(
            eq(schema.patientAmendmentRequests.id, amendmentId),
            eq(schema.patientAmendmentRequests.status, "pending"),
          ),
        )
        .returning({ id: schema.patientAmendmentRequests.id })) as Array<{ id: string }>;
      if (decided.length === 0) throw notPending();
      // GAP-118 — an ACCEPTED demographic amendment changes the chart, in this same transaction. Clinical /
      // narrative amendments are recorded and linked (164.526(c)), never used to overwrite the source note.
      const applied = decision.accept ? changeToApply(row.scope, row.requestedChanges) : null;
      if (applied) {
        await tx
          .update(P)
          .set({ [applied.column]: applied.value } as Partial<typeof P.$inferInsert>)
          .where(eq(P.id, row.patientId));
        // The chart changed — M12 (DoseSpot sync) and M24 (claim revalidation) subscribe to this.
        await emitPatientEvent(tx, organizationId, row.patientId, "m5.patient.updated", {
          changed: [applied.column],
        });
      }
      await emitPatientEvent(tx, organizationId, row.patientId, "m5.patient.amendment_decided", {
        amendmentId,
        decision: status,
      });
      return {
        id: amendmentId,
        patientId: row.patientId,
        status,
        slaDueAt: row.slaDueAt.toISOString(),
      };
    });

  // `writes` (in-memory) is no longer needed — all writes are real now.

  return {
    list,
    censusMetrics,
    getPatient,
    getDemographics,
    getIdentifiers,
    listAddresses,
    listPayers,
    addPayer,
    voidPayer,
    getCareTeam,
    createAssignment,
    endAssignment,
    getPrivacyFlags,
    admit,
    addAddress,
    submitAmendment,
    decideAmendment,
  };
}
