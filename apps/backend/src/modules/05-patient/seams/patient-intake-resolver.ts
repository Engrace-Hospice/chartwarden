import crypto from "node:crypto";
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import {
  type PatientCreateFromIntakeInput,
  type PatientIdentity,
  type PatientIntakeResolver,
  type PatientIntakeSubject,
  isValidMedicareNumber,
  normalizeMedicareNumber,
} from "@chartwarden/types";
import { and, eq, gte, isNull, or, sql } from "drizzle-orm";
import { ensureAdmittingAssignment } from "../assignments-db";
import { type MatchCandidate, runMatch } from "../matching/matcher";
import { normalizeSubject } from "../matching/normalize";
import { createDrizzlePatientReaderStore } from "./drizzle-stores";
import { createPatientReader } from "./patient-reader";

const P = schema.patients;
const ID = schema.patientIdentifiers;
const CREATE_CORRELATION = schema.patientIntakeCreationCorrelations;
const SEAM_SYSTEM_USER_ID = "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const M6_REFERRAL_CORRELATION =
  /^m6-referral:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:patient$/i;

function splitReceiptName(name: string): { firstName: string; lastName: string } {
  const cleaned = name.trim().replace(/\s+/g, " ");
  const comma = cleaned
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (comma.length >= 2)
    return { lastName: comma[0]!, firstName: comma[1]!.split(" ")[0] ?? "Unknown" };
  const parts = cleaned.split(" ").filter(Boolean);
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "Unknown" };
  return { firstName: parts[0]!, lastName: parts.slice(1).join(" ") };
}

function subjectFor(input: PatientIntakeSubject) {
  const name = splitReceiptName(input.patientNameAtReceipt);
  return {
    firstName: name.firstName,
    lastName: name.lastName,
    dob: input.patientDobAtReceipt ?? "1900-01-01",
    mbi: input.medicareNumberAtReceipt ?? null,
  };
}

/** The intake MBI, normalized, or null when absent / not a CMS-format MBI (never written then). */
function intakeMbi(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const mbi = normalizeMedicareNumber(raw);
  return isValidMedicareNumber(mbi) ? mbi : null;
}

function toIdentity(row: {
  id: string;
  organizationId: string;
  mrn: string;
  legalFirstName: string;
  legalLastName: string;
  dob: string;
  sexAssignedAtBirth: string;
  providerEntityId: string | null;
}): PatientIdentity {
  return {
    id: row.id,
    organizationId: row.organizationId,
    mrn: row.mrn,
    externalMrns: [],
    firstName: row.legalFirstName,
    lastName: row.legalLastName,
    dateOfBirth: row.dob,
    administrativeSex: row.sexAssignedAtBirth,
    providerEntityId: row.providerEntityId,
  };
}

export function createDbPatientIntakeResolver(db: DbClient): PatientIntakeResolver {
  const reader = createPatientReader(createDrizzlePatientReaderStore(db));

  return {
    async findPatientCandidates(input) {
      if (!input.patientDobAtReceipt) return { outcome: "no_match", candidates: [] };
      return withOrgContext(
        db,
        { organizationId: input.organizationId, userId: SEAM_SYSTEM_USER_ID },
        async (tx) => {
          const subject = subjectFor(input);
          const rows = await tx
            .select({
              id: P.id,
              lastName: P.legalLastName,
              firstName: P.legalFirstName,
              dob: P.dob,
              mbi: ID.value,
            })
            .from(P)
            .leftJoin(ID, and(eq(ID.patientId, P.id), eq(ID.kind, "mbi")))
            .where(eq(P.organizationId, input.organizationId));
          const candidates: MatchCandidate[] = rows.map((r) => ({
            ...normalizeSubject({
              lastName: r.lastName,
              firstName: r.firstName,
              dob: r.dob,
              mbi: r.mbi,
            }),
            id: r.id,
          }));
          const result = runMatch(normalizeSubject(subject), candidates);
          if (result.outcome === "hard_block") {
            return {
              outcome: "deterministic_match",
              candidates: [
                {
                  patientId: result.existingPatientId,
                  confidence: "deterministic",
                  matchedOn: result.matchedOn,
                  score: result.score,
                },
              ],
            };
          }
          if (result.outcome === "soft_review") {
            return {
              outcome: "possible_match",
              candidates: result.reviewCandidates.map((c) => ({
                patientId: c.id,
                confidence: "probable",
                score: c.score,
              })),
            };
          }
          return { outcome: "no_match", candidates: [] };
        },
      );
    },

    async recordMedicareNumberIfMissing(input) {
      const mbi = intakeMbi(input.medicareNumber);
      if (!mbi) return "already_on_chart";
      return withOrgContext(
        db,
        { organizationId: input.organizationId, userId: SEAM_SYSTEM_USER_ID },
        async (tx) => {
          const today = new Date().toISOString().slice(0, 10);
          const active = await tx
            .select({ value: ID.value })
            .from(ID)
            .where(
              and(
                eq(ID.patientId, input.patientId),
                eq(ID.kind, "mbi"),
                or(isNull(ID.effectiveTo), gte(ID.effectiveTo, today)),
              ),
            );
          if (active.some((row) => row.value === mbi)) return "already_on_chart";
          if (active.length > 0) return "different_on_chart";
          await tx.insert(ID).values({
            patientId: input.patientId,
            organizationId: input.organizationId,
            kind: "mbi",
            value: mbi,
            issuer: "referral_intake",
            effectiveFrom: today,
          });
          return "added";
        },
      );
    },

    confirmPatient(input) {
      return reader.findById({ organizationId: input.organizationId, id: input.patientId });
    },

    async grantAdmittingAccess(input) {
      // `clinician_user_id` is a uuid column: a machine principal or empty actor has no caseload to join.
      if (!UUID.test(input.userId)) return;
      await withOrgContext(
        db,
        { organizationId: input.organizationId, userId: input.userId },
        (tx) =>
          ensureAdmittingAssignment(tx, {
            ...input,
            reason: "Started the admission from a referral",
          }),
      );
    },

    async createPatientFromIntake(input: PatientCreateFromIntakeInput) {
      const name = splitReceiptName(input.patientNameAtReceipt);
      const dob = input.patientDobAtReceipt;
      if (!dob)
        throw new Error("patient DOB is required to create a canonical patient from intake");
      const actorUserId = input.createdByUserId || SEAM_SYSTEM_USER_ID;
      return withOrgContext(
        db,
        { organizationId: input.organizationId, userId: actorUserId },
        async (tx) => {
          if (input.creationCorrelationKey !== undefined) {
            if (!M6_REFERRAL_CORRELATION.test(input.creationCorrelationKey)) {
              throw new Error("patient intake creation correlation is invalid");
            }
            // M6 uses its immutable referral ID. Serializing only this opaque
            // owner-issued key closes the M5-commit/M6-link crash window without storing PHI.
            await tx.execute(sql`
              SELECT pg_advisory_xact_lock(
                hashtextextended(${`${input.organizationId}:${input.creationCorrelationKey}`}, 0)
              )
            `);
            const [existing] = await tx
              .select({
                id: P.id,
                organizationId: P.organizationId,
                mrn: P.mrn,
                legalFirstName: P.legalFirstName,
                legalLastName: P.legalLastName,
                dob: P.dob,
                sexAssignedAtBirth: P.sexAssignedAtBirth,
                providerEntityId: P.providerEntityId,
              })
              .from(CREATE_CORRELATION)
              .innerJoin(P, eq(P.id, CREATE_CORRELATION.patientId))
              .where(
                and(
                  eq(CREATE_CORRELATION.organizationId, input.organizationId),
                  eq(CREATE_CORRELATION.correlationKey, input.creationCorrelationKey),
                ),
              )
              .limit(1);
            if (existing) return toIdentity(existing);
          }
          const mrn = `MRN-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
          const today = new Date().toISOString().slice(0, 10);
          const [row] = await tx
            .insert(P)
            .values({
              organizationId: input.organizationId,
              mrn,
              legalFirstName: name.firstName,
              legalLastName: name.lastName,
              dob,
              sexAssignedAtBirth: input.administrativeSex ?? "U",
              status: "prospective",
              ...(input.providerEntityId
                ? { providerEntityId: input.providerEntityId, locationId: input.locationId ?? null }
                : {}),
            })
            .returning({
              id: P.id,
              organizationId: P.organizationId,
              mrn: P.mrn,
              legalFirstName: P.legalFirstName,
              legalLastName: P.legalLastName,
              dob: P.dob,
              sexAssignedAtBirth: P.sexAssignedAtBirth,
              providerEntityId: P.providerEntityId,
            });
          if (!row) throw new Error("patient insert returned no row");
          await tx.insert(ID).values({
            patientId: row.id,
            organizationId: input.organizationId,
            kind: "mrn",
            value: mrn,
            effectiveFrom: today,
          });
          const mbi = intakeMbi(input.medicareNumberAtReceipt);
          if (mbi) {
            await tx.insert(ID).values({
              patientId: row.id,
              organizationId: input.organizationId,
              kind: "mbi",
              value: mbi,
              issuer: "referral_intake",
              effectiveFrom: today,
            });
          }
          if (input.createdByUserId) {
            await ensureAdmittingAssignment(tx, {
              organizationId: input.organizationId,
              patientId: row.id,
              userId: input.createdByUserId,
            });
          }
          if (input.creationCorrelationKey) {
            await tx.insert(CREATE_CORRELATION).values({
              organizationId: input.organizationId,
              correlationKey: input.creationCorrelationKey,
              patientId: row.id,
            });
          }
          return toIdentity(row);
        },
      );
    },
  };
}
