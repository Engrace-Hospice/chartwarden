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
import type { PatientAddressReader, PatientServiceJurisdictionSpan } from "@chartwarden/types";
import { and, asc, desc, eq, gte, isNull, lte, or } from "drizzle-orm";
import { assertTxScopedToOrg } from "../../bootstrap/onboarding-credential-port";

type ServiceJurisdictionAddress = {
  readonly country: string;
  readonly state: string | null;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
};

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function nextIsoDate(value: string): string {
  return new Date(new Date(`${value}T00:00:00.000Z`).getTime() + 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Convert address history to state-only service-jurisdiction spans; gaps and overlaps deny the answer. */
export function serviceJurisdictionSpansFromAddressHistory(
  rows: readonly ServiceJurisdictionAddress[],
  from: string,
  to: string,
): readonly PatientServiceJurisdictionSpan[] | null {
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) return null;
  const sorted = [...rows].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const spans: PatientServiceJurisdictionSpan[] = [];
  let expected = from;
  for (const row of sorted) {
    if (
      !isIsoDate(row.effectiveFrom) ||
      (row.effectiveTo !== null && !isIsoDate(row.effectiveTo))
    ) {
      return null;
    }
    if (row.effectiveTo !== null && row.effectiveTo < row.effectiveFrom) return null;
    const start = row.effectiveFrom < from ? from : row.effectiveFrom;
    const end = row.effectiveTo === null || row.effectiveTo > to ? to : row.effectiveTo;
    if (start > end || end < from || start > to) continue;
    if (
      start !== expected ||
      row.country !== "US" ||
      !row.state ||
      !/^[A-Za-z]{2}$/.test(row.state)
    ) {
      return null;
    }
    const jurisdiction = row.state.toUpperCase();
    const previous = spans.at(-1);
    if (previous?.jurisdiction === jurisdiction) {
      spans[spans.length - 1] = { ...previous, serviceTo: end };
    } else {
      spans.push({ jurisdiction, serviceFrom: start, serviceTo: end });
    }
    expected = nextIsoDate(end);
  }
  return expected > to && spans.length > 0 ? spans : null;
}

export function buildPatientAddressReader(db: DbClient): PatientAddressReader {
  const ADDRESS = schema.patientAddresses;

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
    async serviceJurisdictionsBetween(organizationId, patientId, from, to) {
      if (!isIsoDate(from) || !isIsoDate(to) || from > to) return null;
      const rows = await withOrgContext(db, { organizationId, userId: "system" }, (tx) =>
        tx
          .select({
            country: ADDRESS.country,
            state: ADDRESS.state,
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
          .orderBy(asc(ADDRESS.effectiveFrom), asc(ADDRESS.createdAt)),
      );
      return serviceJurisdictionSpansFromAddressHistory(rows, from, to);
    },
    async residencesBetweenInTransaction(transaction, organizationId, patientId, from, to) {
      const tx = transaction as DbClient;
      await assertTxScopedToOrg(tx, organizationId);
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
