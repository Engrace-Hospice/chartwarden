import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { ChartWardenError } from "@chartwarden/types";
import { and, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import type { OfflineClearinghouseExecution } from "../offline-clearinghouse-execution";
import type { M23WriteActor } from "./actor";

/** Internal fixture capability. This is not registered as an HTTP route. */
export function buildOfflineClaimMdRouteProvisioner(input: {
  readonly db: DbClient;
  readonly execution: OfflineClearinghouseExecution;
  readonly activePayerById: (
    tx: DbClient,
    payerId: string,
  ) => Promise<{ id: string; x12PayerId: string | null } | null>;
}) {
  return {
    async provision(
      actor: M23WriteActor,
      route: {
        readonly providerEntityId: string;
        readonly payerId: string;
        readonly externalPayerId: string;
        readonly effectiveFrom: string;
        readonly effectiveTo: string | null;
      },
    ): Promise<{ routeId: string; enrollmentId: string; status: "synthetic_uat" }> {
      const execution = input.execution;
      if (
        actor.actorKind !== "user" ||
        actor.organizationId !== execution.organizationId ||
        actor.membershipId.length < 1 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(route.effectiveFrom) ||
        (route.effectiveTo !== null && route.effectiveTo < route.effectiveFrom) ||
        !/^[A-Za-z0-9._-]{1,40}$/.test(route.externalPayerId)
      ) {
        throw new ChartWardenError(
          "OFFLINE_ROUTE_SCOPE_REFUSED",
          "Offline payer route scope is not authorized",
          403,
        );
      }
      return withOrgContext(
        input.db,
        { organizationId: actor.organizationId, userId: actor.userId },
        async (tx) => {
          const [config] = await tx
            .select({
              organizationId: schema.tenantClearinghouseConfig.organizationId,
              vendor: schema.tenantClearinghouseConfig.vendor,
              mode: schema.tenantClearinghouseConfig.mode,
              status: schema.tenantClearinghouseConfig.status,
              credentialFingerprint: schema.tenantClearinghouseConfig.credentialFingerprint,
              credentialFingerprintKeyId:
                schema.tenantClearinghouseConfig.credentialFingerprintKeyId,
              baaVendor: schema.tenantClearinghouseConfig.baaVendor,
              baaEffectiveDate: schema.tenantClearinghouseConfig.baaEffectiveDate,
              baaDocumentRef: schema.tenantClearinghouseConfig.baaDocumentRef,
              baaVerifiedAt: schema.tenantClearinghouseConfig.baaVerifiedAt,
              baaRevokedAt: schema.tenantClearinghouseConfig.baaRevokedAt,
              hasSecretCipher: sql<boolean>`${schema.tenantClearinghouseConfig.secretCipher} IS NOT NULL`,
            })
            .from(schema.tenantClearinghouseConfig)
            .where(eq(schema.tenantClearinghouseConfig.organizationId, actor.organizationId))
            .limit(1);
          if (!config || !(await execution.authorizeConfiguration(actor.organizationId, config))) {
            throw new ChartWardenError(
              "OFFLINE_ACCOUNT_NOT_AUTHORIZED",
              "Synthetic Test account is not authorized",
              403,
            );
          }
          // The capability resolves its provider only after checking the actual NOBYPASSRLS database and fictional tenant.
          // Do not compare against its not-yet-initialized synchronous identity accessor above.
          if (route.providerEntityId !== execution.providerEntityId) {
            throw new ChartWardenError(
              "OFFLINE_ROUTE_SCOPE_REFUSED",
              "Offline payer route provider is not authorized",
              403,
            );
          }
          const payer = await input.activePayerById(tx as DbClient, route.payerId);
          if (!payer || payer.x12PayerId !== route.externalPayerId) {
            throw new ChartWardenError(
              "CLAIMMD_M40_PAYER_INVALID",
              "The synthetic payer identifier must match the active canonical Medicare payer",
              422,
            );
          }
          const jurisdictions = await tx
            .select({ macJurisdiction: schema.medicareProviderRouting.macJurisdiction })
            .from(schema.medicareProviderRouting)
            .where(
              and(
                eq(schema.medicareProviderRouting.organizationId, actor.organizationId),
                eq(schema.medicareProviderRouting.providerEntityId, route.providerEntityId),
                lte(schema.medicareProviderRouting.effectiveFrom, route.effectiveFrom),
                or(
                  isNull(schema.medicareProviderRouting.effectiveTo),
                  gte(schema.medicareProviderRouting.effectiveTo, route.effectiveFrom),
                ),
              ),
            )
            .limit(2);
          if (jurisdictions.length !== 1 || !jurisdictions[0]) {
            throw new ChartWardenError(
              "MEDICARE_ROUTING_AMBIGUOUS",
              "A unique effective Medicare jurisdiction is required",
              422,
            );
          }
          const macJurisdiction = jurisdictions[0].macJurisdiction;
          if (
            !(await execution.authorizeRoute({
              organizationId: actor.organizationId,
              providerEntityId: route.providerEntityId,
              accountReference: execution.accountReference,
              usage: "test",
              transactionType: "837i",
              provenance: "offline_uat_contract",
            }))
          )
            throw new ChartWardenError(
              "OFFLINE_ROUTE_SCOPE_REFUSED",
              "Offline route provenance is not authorized",
              403,
            );

          const routes = await tx
            .select()
            .from(schema.claimmdMedicarePayerRoute)
            .where(
              and(
                eq(schema.claimmdMedicarePayerRoute.organizationId, actor.organizationId),
                eq(schema.claimmdMedicarePayerRoute.providerEntityId, route.providerEntityId),
                eq(schema.claimmdMedicarePayerRoute.payerId, payer.id),
                eq(schema.claimmdMedicarePayerRoute.accountReference, execution.accountReference),
                eq(schema.claimmdMedicarePayerRoute.usage, "test"),
                eq(schema.claimmdMedicarePayerRoute.transactionType, "837i"),
                eq(schema.claimmdMedicarePayerRoute.effectiveFrom, route.effectiveFrom),
              ),
            )
            .limit(2);
          if (routes.length > 1)
            throw new ChartWardenError(
              "OFFLINE_ROUTE_AMBIGUOUS",
              "Synthetic route is ambiguous",
              409,
            );
          let routeId = routes[0]?.id;
          if (routes[0]) {
            const old = routes[0];
            if (
              old.provenance !== "offline_uat_contract" ||
              old.status !== "active" ||
              old.externalPayerId !== route.externalPayerId ||
              old.effectiveTo !== route.effectiveTo ||
              old.macJurisdiction !== macJurisdiction
            ) {
              throw new ChartWardenError(
                "OFFLINE_ROUTE_CONFLICT",
                "A conflicting route already exists",
                409,
              );
            }
          } else {
            const [created] = await tx
              .insert(schema.claimmdMedicarePayerRoute)
              .values({
                organizationId: actor.organizationId,
                providerEntityId: route.providerEntityId,
                payerId: payer.id,
                macJurisdiction,
                accountReference: execution.accountReference,
                usage: "test",
                externalPayerId: route.externalPayerId,
                transactionType: "837i",
                effectiveFrom: route.effectiveFrom,
                effectiveTo: route.effectiveTo,
                status: "active",
                provenance: "offline_uat_contract",
                createdByMembershipId: actor.membershipId,
              })
              .returning({ id: schema.claimmdMedicarePayerRoute.id });
            if (!created) throw new Error("offline route insert returned no identity");
            routeId = created.id;
          }
          const enrollments = await tx
            .select()
            .from(schema.claimmdMedicarePayerEnrollment)
            .where(
              and(
                eq(schema.claimmdMedicarePayerEnrollment.organizationId, actor.organizationId),
                eq(schema.claimmdMedicarePayerEnrollment.providerEntityId, route.providerEntityId),
                eq(schema.claimmdMedicarePayerEnrollment.payerId, payer.id),
                eq(
                  schema.claimmdMedicarePayerEnrollment.accountReference,
                  execution.accountReference,
                ),
                eq(schema.claimmdMedicarePayerEnrollment.usage, "test"),
                eq(schema.claimmdMedicarePayerEnrollment.transactionType, "837i"),
                eq(schema.claimmdMedicarePayerEnrollment.effectiveFrom, route.effectiveFrom),
              ),
            )
            .limit(2);
          if (enrollments.length > 1)
            throw new ChartWardenError(
              "OFFLINE_ENROLLMENT_AMBIGUOUS",
              "Synthetic enrollment is ambiguous",
              409,
            );
          let enrollmentId = enrollments[0]?.id;
          if (enrollments[0]) {
            const old = enrollments[0];
            if (
              old.status !== "pending" ||
              old.verificationSource !== "offline_uat_contract" ||
              old.verificationRef !== `offline:${execution.runtimeProject}:837i` ||
              old.effectiveTo !== route.effectiveTo ||
              old.verifiedByMembershipId !== null ||
              old.verifiedAt !== null
            ) {
              throw new ChartWardenError(
                "OFFLINE_ENROLLMENT_CONFLICT",
                "Synthetic enrollment conflicts with existing evidence",
                409,
              );
            }
          } else {
            const [created] = await tx
              .insert(schema.claimmdMedicarePayerEnrollment)
              .values({
                organizationId: actor.organizationId,
                providerEntityId: route.providerEntityId,
                payerId: payer.id,
                accountReference: execution.accountReference,
                usage: "test",
                transactionType: "837i",
                status: "pending",
                verificationSource: "offline_uat_contract",
                verificationRef: `offline:${execution.runtimeProject}:837i`,
                effectiveFrom: route.effectiveFrom,
                effectiveTo: route.effectiveTo,
              })
              .returning({ id: schema.claimmdMedicarePayerEnrollment.id });
            if (!created) throw new Error("offline enrollment insert returned no identity");
            enrollmentId = created.id;
          }
          return {
            routeId: routeId!,
            enrollmentId: enrollmentId!,
            status: "synthetic_uat" as const,
          };
        },
      );
    },
  };
}
