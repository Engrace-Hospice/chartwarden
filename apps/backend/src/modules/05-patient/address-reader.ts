// apps/backend/src/modules/05-patient/address-reader.ts — M5 `PatientAddressReader` seam impl
// (TASK-015/ARCH-018).
//
// The single fact the M31 `state_two_party_recording_consent_present` ABAC predicate needs (D9/§3.8):
// the patient's current residence state, to check against the two-party recording-consent matrix. A
// seam, not a shared service import, so M31 gains no schema edge into M5 (ADR-0005) — mirrors the
// `PatientCoverageReader` precedent (`coverage-reader.ts`).
//
// Reads run under `withOrgContext` so Postgres RLS scopes them to the calling org. "Current" means the
// row with `effective_to IS NULL` (M5's append-only address-history convention); "primary" is the
// `is_primary` flag M5 maintains as at most one true row per patient.
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import type { PatientAddressReader } from "@chartwarden/types";
import { and, asc, desc, eq, gte, isNull, lte, or } from "drizzle-orm";
import { assertTxScopedToOrg } from "../../bootstrap/onboarding-credential-port";

export function buildPatientAddressReader(db: DbClient): PatientAddressReader {
  const ADDRESS = schema.patientAddresses;
  const PATIENT = schema.patients;

  const fullPrimaryAddress = async (
    organizationId: string,
    patientId: string,
    asOfDate: string | null,
  ) =>
    withOrgContext(db, { organizationId, userId: "system" }, async (tx) => {
      const effective =
        asOfDate === null
          ? isNull(ADDRESS.effectiveTo)
          : and(
              lte(ADDRESS.effectiveFrom, asOfDate),
              or(isNull(ADDRESS.effectiveTo), gte(ADDRESS.effectiveTo, asOfDate)),
            );
      const [row] = await tx
        .select({
          kind: ADDRESS.kind,
          facilityId: ADDRESS.facilityId,
          line1: ADDRESS.line1,
          line2: ADDRESS.line2,
          city: ADDRESS.city,
          state: ADDRESS.state,
          postalCode: ADDRESS.postalCode,
          country: ADDRESS.country,
          county: ADDRESS.county,
        })
        .from(ADDRESS)
        .where(
          and(
            eq(ADDRESS.organizationId, organizationId),
            eq(ADDRESS.patientId, patientId),
            eq(ADDRESS.isPrimary, true),
            effective,
          ),
        )
        .orderBy(desc(ADDRESS.effectiveFrom), desc(ADDRESS.createdAt))
        .limit(1);
      return row
        ? {
            kind: row.kind,
            facilityId: row.facilityId ?? null,
            line1: row.line1,
            line2: row.line2 ?? null,
            city: row.city,
            state: row.state ?? null,
            postalCode: row.postalCode,
            country: row.country,
            county: row.county ?? null,
          }
        : null;
    });

  return {
    async primaryAddress(organizationId, patientId) {
      // F-229 — the full current PRIMARY address (street-level PHI). Org-explicit predicate on top of RLS;
      // the caller is typically an outbox consumer with no request context, hence its own withOrgContext.
      return fullPrimaryAddress(organizationId, patientId, null);
    },
    async primaryAddressAt(organizationId, patientId, asOfDate) {
      return fullPrimaryAddress(organizationId, patientId, asOfDate);
    },
    async primaryResidenceState(organizationId, patientId) {
      return withOrgContext(db, { organizationId, userId: "system" }, async (tx) => {
        const [row] = await tx
          .select({ state: ADDRESS.state })
          .from(ADDRESS)
          .where(
            and(
              eq(ADDRESS.organizationId, organizationId),
              eq(ADDRESS.patientId, patientId),
              eq(ADDRESS.isPrimary, true),
              isNull(ADDRESS.effectiveTo),
            ),
          )
          .limit(1);
        return row?.state ?? null;
      });
    },
    async residenceAt(organizationId, patientId, asOfDate) {
      return withOrgContext(db, { organizationId, userId: "system" }, async (tx) => {
        const [row] = await tx
          .select({
            kind: ADDRESS.kind,
            facilityId: ADDRESS.facilityId,
            postalCode: ADDRESS.postalCode,
          })
          .from(ADDRESS)
          .where(
            and(
              eq(ADDRESS.organizationId, organizationId),
              eq(ADDRESS.patientId, patientId),
              eq(ADDRESS.isPrimary, true),
              lte(ADDRESS.effectiveFrom, asOfDate),
              or(isNull(ADDRESS.effectiveTo), gte(ADDRESS.effectiveTo, asOfDate)),
            ),
          )
          .orderBy(desc(ADDRESS.effectiveFrom), desc(ADDRESS.createdAt))
          .limit(1);
        return row
          ? { kind: row.kind, facilityId: row.facilityId, postalCode: row.postalCode ?? null }
          : null;
      });
    },
    async residencesBetween(organizationId, patientId, from, to) {
      // Org-explicit predicate on top of RLS (a second wall — the F-209 `claimDiagnosesForOrg` posture).
      // Projects kind + facility id + the effective window only; never a street/city/postal/state.
      return withOrgContext(db, { organizationId, userId: "system" }, async (tx) => {
        const rows = await tx
          .select({
            addressId: ADDRESS.id,
            kind: ADDRESS.kind,
            facilityId: ADDRESS.facilityId,
            effectiveFrom: ADDRESS.effectiveFrom,
            effectiveTo: ADDRESS.effectiveTo,
          })
          .from(ADDRESS)
          .where(
            and(
              eq(ADDRESS.organizationId, organizationId),
              eq(ADDRESS.patientId, patientId),
              eq(ADDRESS.isPrimary, true),
              lte(ADDRESS.effectiveFrom, to),
              or(isNull(ADDRESS.effectiveTo), gte(ADDRESS.effectiveTo, from)),
            ),
          )
          .orderBy(asc(ADDRESS.effectiveFrom), asc(ADDRESS.createdAt));
        return rows.map((r) => ({
          addressId: r.addressId,
          kind: r.kind,
          facilityId: r.facilityId,
          effectiveFrom: r.effectiveFrom,
          effectiveTo: r.effectiveTo ?? null,
        }));
      });
    },
    async residencesBetweenInTransaction(transaction, organizationId, patientId, from, to) {
      const tx = transaction as DbClient;
      await assertTxScopedToOrg(tx, organizationId);
      // The patient row is the M5 residence-history namespace lock. Address writers acquire FOR UPDATE
      // on this same row before closing/inserting primary spans, so a billing transaction can safely
      // classify an entire date window without an address-history phantom appearing before commit.
      const [patient] = await tx
        .select({ id: PATIENT.id })
        .from(PATIENT)
        .where(and(eq(PATIENT.organizationId, organizationId), eq(PATIENT.id, patientId)))
        .limit(1)
        .for("share");
      if (!patient) return [];
      const rows = await tx
        .select({
          addressId: ADDRESS.id,
          kind: ADDRESS.kind,
          facilityId: ADDRESS.facilityId,
          effectiveFrom: ADDRESS.effectiveFrom,
          effectiveTo: ADDRESS.effectiveTo,
        })
        .from(ADDRESS)
        .where(
          and(
            eq(ADDRESS.organizationId, organizationId),
            eq(ADDRESS.patientId, patientId),
            eq(ADDRESS.isPrimary, true),
            lte(ADDRESS.effectiveFrom, to),
            or(isNull(ADDRESS.effectiveTo), gte(ADDRESS.effectiveTo, from)),
          ),
        )
        .orderBy(asc(ADDRESS.effectiveFrom), asc(ADDRESS.createdAt))
        // Address history may be closed while a claim is being assembled. Keep the effective facts stable
        // until the claim and its snapshot commit; no street-level fields are selected.
        .for("share");
      return rows.map((r) => ({
        addressId: r.addressId,
        kind: r.kind,
        facilityId: r.facilityId,
        effectiveFrom: r.effectiveFrom,
        effectiveTo: r.effectiveTo ?? null,
      }));
    },
    async serviceAddressCoordinate(organizationId, patientId, patientAddressId) {
      // GAP-054 — the EVV geofence baseline. Org + patient are both explicit predicates (a second wall on top
      // of RLS) so a caller-supplied address id can never resolve another patient's coordinate. Without an
      // address id: the current primary address. `numeric` columns arrive as strings → parsed and
      // range-checked; anything unreadable is "no baseline" (null), never a zero pair.
      return withOrgContext(db, { organizationId, userId: "system" }, async (tx) => {
        const scope = [
          eq(ADDRESS.organizationId, organizationId),
          eq(ADDRESS.patientId, patientId),
        ];
        const target = patientAddressId
          ? [...scope, eq(ADDRESS.id, patientAddressId)]
          : [...scope, eq(ADDRESS.isPrimary, true), isNull(ADDRESS.effectiveTo)];
        const [row] = await tx
          .select({ lat: ADDRESS.geocodeLat, lng: ADDRESS.geocodeLng })
          .from(ADDRESS)
          .where(and(...target))
          .orderBy(desc(ADDRESS.effectiveFrom), desc(ADDRESS.createdAt))
          .limit(1);
        if (!row || row.lat === null || row.lng === null) return null;
        const lat = Number(row.lat);
        const lng = Number(row.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
        return { lat, lng };
      });
    },
  };
}

/** The current residence address row M6 snapshots onto an admission's service address. */
export interface CurrentResidenceAddress {
  readonly id: string;
  readonly line1: string;
  readonly line2: string | null;
  readonly city: string;
  readonly state: string | null;
  readonly postalCode: string;
  readonly country: string;
}

/**
 * The patient's CURRENT residence (`effective_to IS NULL`, `kind = 'home'` or `is_primary`), primary first
 * then most-recently effective — the address M6 snapshots onto an admission as its service address.
 *
 * Unlike {@link buildPatientAddressReader}'s seam methods (which open their own `withOrgContext`), this
 * runs on the CALLER's org-context tx: M6 (which lists M5 in `dependsOn`) reads it inside the same
 * admission-update transaction that writes the snapshot, so RLS scope and snapshot are the caller's.
 */
export async function readCurrentResidenceAddress(
  tx: DbClient,
  organizationId: string,
  patientId: string,
): Promise<CurrentResidenceAddress | null> {
  const ADDRESS = schema.patientAddresses;
  const [addr] = await tx
    .select({
      id: ADDRESS.id,
      line1: ADDRESS.line1,
      line2: ADDRESS.line2,
      city: ADDRESS.city,
      state: ADDRESS.state,
      postalCode: ADDRESS.postalCode,
      country: ADDRESS.country,
    })
    .from(ADDRESS)
    .where(
      and(
        eq(ADDRESS.organizationId, organizationId),
        eq(ADDRESS.patientId, patientId),
        isNull(ADDRESS.effectiveTo),
        or(eq(ADDRESS.kind, "home"), eq(ADDRESS.isPrimary, true)),
      ),
    )
    .orderBy(desc(ADDRESS.isPrimary), desc(ADDRESS.effectiveFrom))
    .limit(1);
  return addr ?? null;
}
