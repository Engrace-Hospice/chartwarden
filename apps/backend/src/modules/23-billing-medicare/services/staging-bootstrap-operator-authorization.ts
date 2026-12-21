import { randomUUID } from "node:crypto";
import { type AuditContext, audit } from "@chartwarden/audit";
import { isStepUpRecent, resolveActorPermissions } from "@chartwarden/auth";
import type { DbClient } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { STEP_UP_POLICY, type SessionContextResolver } from "@chartwarden/types";
import { StagingSyntheticProvenanceRefused } from "./staging-synthetic-provenance";
import type { StediTestStagingRuntime } from "./stedi-test-staging-runtime";

const SUBMIT_PERMISSION = "billing.claim.submit";

/** Actor fields are copied from the authenticated server request context, never a request body. */
export interface StagingBootstrapOperatorActor {
  readonly organizationId: string;
  readonly userId: string;
  readonly membershipId: string;
  readonly providerEntityId: string;
  readonly sessionId: string;
  readonly actorKind: string;
  readonly correlationId?: string;
  readonly requestId?: string;
  readonly sourceIp?: string;
  readonly userAgent?: string;
}

/** Safe proof returned after server-side session, membership, permission and step-up checks. */
export interface StagingBootstrapOperatorAuthorization {
  readonly userId: string;
  readonly membershipId: string;
  readonly sessionStepUpAt: Date;
  readonly roleKeys: readonly string[];
  readonly correlationId: string;
}

export interface StagingBootstrapOperatorAuthorizationService {
  authorize(input: {
    readonly actor: StagingBootstrapOperatorActor;
    readonly runtime: StediTestStagingRuntime;
  }): Promise<StagingBootstrapOperatorAuthorization>;
}

function auditContext(actor: StagingBootstrapOperatorActor, correlationId: string): AuditContext {
  return {
    organizationId: actor.organizationId,
    userId: actor.userId,
    actorKind: "user",
    correlationId,
    ...(actor.requestId ? { requestId: actor.requestId } : {}),
    ...(actor.sourceIp ? { sourceIp: actor.sourceIp } : {}),
    ...(actor.userAgent ? { userAgent: actor.userAgent } : {}),
  };
}

/**
 * Re-check the server-owned M2 session context, M3 permission resolver, provider scope and M2's
 * normal step-up policy. The service has no caller-supplied permission, role, membership or MFA
 * result. A missing or stale resolver state denies the bootstrap.
 */
export function buildStagingBootstrapOperatorAuthorizationService(input: {
  readonly db: DbClient;
  readonly sessionContextResolver: SessionContextResolver;
  /** Trusted composition-time clock seam; request callers cannot choose the freshness instant. */
  readonly clock?: () => Date;
}): StagingBootstrapOperatorAuthorizationService {
  return {
    async authorize({ actor, runtime }) {
      const now = input.clock?.() ?? new Date();
      const correlationId = actor.correlationId ?? randomUUID();
      const identity =
        runtime.deployment === "staging" ? (runtime.identity ?? runtime.target ?? null) : null;
      let denial:
        | "staging_operator_mismatch"
        | "staging_operator_unauthorized"
        | "staging_operator_step_up_required"
        | null = null;
      let resolved: Awaited<ReturnType<SessionContextResolver["resolveActor"]>> = null;
      let permissionGranted = false;
      let lastStepUpAt: Date | null = null;
      let stepUpFresh = false;

      if (
        !identity ||
        actor.actorKind !== "user" ||
        actor.organizationId !== identity.organizationId ||
        actor.userId !== identity.operatorUserId ||
        actor.providerEntityId !== identity.providerEntityId ||
        !actor.membershipId ||
        !actor.sessionId
      ) {
        denial = "staging_operator_mismatch";
      } else {
        try {
          resolved = await input.sessionContextResolver.resolveActor(
            { orgId: identity.organizationId },
            actor.sessionId,
          );
          const [stepUpState, stepUpPolicy] = await Promise.all([
            input.sessionContextResolver.resolveStepUpState(
              { orgId: identity.organizationId },
              actor.sessionId,
            ),
            input.sessionContextResolver.resolveStepUpPolicy(
              { orgId: identity.organizationId },
              SUBMIT_PERMISSION,
            ),
          ]);
          lastStepUpAt = stepUpState?.lastStepUpAt ?? null;
          stepUpFresh = isStepUpRecent(
            stepUpState,
            {
              ...STEP_UP_POLICY,
              qualifyingFactors: stepUpPolicy.qualifyingFactors,
              defaultMaxAgeSec: stepUpPolicy.maxAgeSec,
            },
            now.getTime(),
          );
          if (
            !resolved ||
            resolved.userId !== identity.operatorUserId ||
            resolved.organizationId !== identity.organizationId ||
            resolved.membershipId !== actor.membershipId ||
            resolved.sessionClass !== "staff" ||
            !resolved.providerEntityIds.includes(identity.providerEntityId)
          ) {
            denial = "staging_operator_unauthorized";
          } else {
            permissionGranted = (
              await resolveActorPermissions({
                organizationId: identity.organizationId,
                userId: identity.operatorUserId,
              })
            ).has(SUBMIT_PERMISSION);
            if (!permissionGranted) denial = "staging_operator_unauthorized";
          }
        } catch {
          denial = "staging_operator_unauthorized";
        }
      }

      if (denial === null && !stepUpFresh) denial = "staging_operator_step_up_required";

      if (actor.organizationId && actor.userId) {
        await withOrgContext(
          input.db,
          { organizationId: actor.organizationId, userId: actor.userId },
          async (tx) => {
            await audit(tx as never, auditContext(actor, correlationId), {
              eventType: "m23.staging.bootstrap.operator_authorization",
              resourceKind: "staging_test_bootstrap",
              outcome: denial === null ? "success" : "denied",
              severity: denial === null ? "info" : "warn",
              retentionClass: "compliance",
              context: {
                permission: SUBMIT_PERMISSION,
                providerEntityId: actor.providerEntityId,
                fixtureId: identity?.fixtureId ?? null,
                decision: denial ?? "authorized",
                sessionResolved: resolved !== null,
                permissionGranted,
              },
            });
          },
        );
      }

      if (denial) throw new StagingSyntheticProvenanceRefused(denial);
      if (!identity || !resolved?.membershipId || !lastStepUpAt) {
        throw new StagingSyntheticProvenanceRefused("staging_operator_unauthorized");
      }
      return {
        userId: resolved.userId,
        membershipId: resolved.membershipId,
        sessionStepUpAt: lastStepUpAt,
        roleKeys: resolved.roles,
        correlationId,
      };
    },
  };
}
