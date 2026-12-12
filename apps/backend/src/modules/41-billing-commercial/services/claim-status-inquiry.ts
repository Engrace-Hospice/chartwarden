// M41's transient claim-status facts. Reads only persisted claim/plan identity plus M5/M1 reader seams; member data is
// handed to one transport call and is never returned, stored or logged by this module.
import { schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import type { PatientCoverageReader, PatientReader } from "@chartwarden/types";
import type { ClaimStatusInquiry } from "@chartwarden/x12-837-client";
import { and, eq } from "drizzle-orm";
import type { CommercialDb } from "./types";

export interface CommercialClaimStatusScope {
  readonly organizationId: string;
  readonly providerEntityId: string;
}

export interface CommercialClaimStatusInquiryReader {
  inquiryFor(
    scope: CommercialClaimStatusScope,
    claimId: string,
  ): Promise<ClaimStatusInquiry | null>;
}

export function buildCommercialClaimStatusInquiryReader(
  db: CommercialDb,
  deps: {
    readonly coverage: Pick<PatientCoverageReader, "coveragesForPatient">;
    readonly patients: () => Pick<PatientReader, "findById">;
    readonly providers: {
      providerForEligibility(
        organizationId: string,
        providerEntityId: string,
      ): Promise<{ readonly npi: string; readonly organizationName: string } | null>;
    };
    readonly canonicalPayerX12Id: (
      organizationId: string,
      canonicalPayerId: string,
    ) => Promise<string | null>;
  },
): CommercialClaimStatusInquiryReader {
  return {
    async inquiryFor(scope, claimId) {
      const stored = await withOrgContext(
        db,
        { organizationId: scope.organizationId, userId: "system" },
        async (tx) => {
          const [row] = await tx
            .select({
              id: schema.commercialClaims.id,
              providerEntityId: schema.commercialClaims.providerEntityId,
              patientId: schema.commercialClaims.patientId,
              primaryPatientPayerId: schema.commercialClaims.primaryPatientPayerId,
              claimControlNumber: schema.commercialClaims.claimControlNumber,
              payerClaimNumber: schema.commercialClaims.payerIcn,
              serviceFrom: schema.commercialClaims.serviceFrom,
              serviceTo: schema.commercialClaims.serviceTo,
              planPayerId: schema.commercialPayerPlan.payerId,
            })
            .from(schema.commercialClaims)
            .innerJoin(
              schema.commercialPayerPlan,
              and(
                eq(schema.commercialPayerPlan.id, schema.commercialClaims.planId),
                eq(
                  schema.commercialPayerPlan.organizationId,
                  schema.commercialClaims.organizationId,
                ),
              ),
            )
            .where(
              and(
                eq(schema.commercialClaims.id, claimId),
                eq(schema.commercialClaims.organizationId, scope.organizationId),
                eq(schema.commercialClaims.providerEntityId, scope.providerEntityId),
              ),
            )
            .limit(1);
          return row ?? null;
        },
      );
      if (!stored) return null;

      const coverages = await deps.coverage.coveragesForPatient({
        organizationId: scope.organizationId,
        patientId: stored.patientId,
      });
      const coverage = coverages.find((item) => item.id === stored.primaryPatientPayerId);
      if (
        !coverage ||
        coverage.payerId !== stored.planPayerId ||
        coverage.effectiveFrom > stored.serviceFrom ||
        (coverage.effectiveTo !== null && coverage.effectiveTo < stored.serviceTo) ||
        !coverage.subscriberId.trim()
      ) {
        return null;
      }

      const [patient, provider, canonicalPayerX12Id] = await Promise.all([
        deps.patients().findById({ organizationId: scope.organizationId, id: stored.patientId }),
        deps.providers.providerForEligibility(scope.organizationId, scope.providerEntityId),
        deps.canonicalPayerX12Id(scope.organizationId, stored.planPayerId),
      ]);
      if (
        !patient ||
        !provider ||
        (patient.providerEntityId !== undefined &&
          patient.providerEntityId !== null &&
          patient.providerEntityId !== scope.providerEntityId)
      ) {
        return null;
      }

      return {
        patientControlNumber: stored.claimControlNumber,
        ...(canonicalPayerX12Id ? { canonicalPayerId: canonicalPayerX12Id } : {}),
        ...(stored.payerClaimNumber ? { payerClaimNumber: stored.payerClaimNumber } : {}),
        billingProvider: { organizationName: provider.organizationName, npi: provider.npi },
        subscriber: {
          memberId: coverage.subscriberId.trim(),
          firstName: patient.firstName,
          lastName: patient.lastName,
          dateOfBirth: patient.dateOfBirth,
          ...(patient.administrativeSex === "M" || patient.administrativeSex === "F"
            ? { gender: patient.administrativeSex }
            : {}),
        },
        serviceFrom: stored.serviceFrom,
        serviceTo: stored.serviceTo,
      };
    },
  };
}
