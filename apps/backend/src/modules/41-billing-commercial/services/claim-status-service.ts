// M41's explicit, read-only claim-status inquiry (#820). The route re-loads every claim, submission and binding identity;
// request data cannot select a tenant, provider, payer, member or clearinghouse. A 277 result is returned as status evidence
// only and never changes a claim, acknowledgment, remittance or payment record.
import { schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { NotFoundError } from "@chartwarden/types";
import {
  CH,
  type ClaimStatus,
  type ClearinghouseContext,
  type ClearinghouseTransport,
  isCredentialRejection,
} from "@chartwarden/x12-837-client";
import { and, desc, eq } from "drizzle-orm";
import type { CommercialContextPort } from "../eligibility/service";
import type { CommercialClaimStatusInquiryReader } from "./claim-status-inquiry";
import { resolveBinding } from "./org-binding";
import { assertRowReachable } from "./scope-guard";
import type { CommercialActor, CommercialDb } from "./types";

export interface CommercialClaimStatusBinding {
  readonly vendor: string | null;
  /** Opaque fingerprint of the credential/account on the currently resolved binding. */
  readonly accountReference?: string;
  readonly transport: Pick<ClearinghouseTransport, "fetchClaimStatus">;
  readonly forOrg?: (organizationId: string) => Promise<CommercialClaimStatusBinding>;
}

type Actor = Pick<CommercialActor, "organizationId" | "userId" | "billingScope">;

export type ClaimStatusUnavailableReason =
  | "claim_not_received"
  | "payer_not_accepted"
  | "clearinghouse_unbound"
  | "submission_route_changed"
  | "submission_source_unavailable"
  | "submission_account_changed"
  | "submission_mode_changed"
  | "status_unsupported"
  | "production_only"
  | "payer_context_unavailable"
  | "claim_information_incomplete"
  | "status_identity_mismatch"
  | "status_ambiguous"
  | "status_unrecognized"
  | "clearinghouse_unavailable"
  | "payer_enrollment_required"
  | "account_not_provisioned"
  | "credential_rejected"
  | "status_request_invalid";

export interface CommercialClaimStatusCapability {
  readonly claimId: string;
  readonly available: boolean;
  readonly reasonCode: ClaimStatusUnavailableReason | null;
  readonly message: string;
  readonly clearinghouseKey: string | null;
  readonly payerId: string | null;
  readonly submissionId: string | null;
}

export interface CommercialClaimStatusResult extends CommercialClaimStatusCapability {
  readonly requestedAt: string;
  readonly result: "matched" | "no_match" | "unavailable" | "unsupported";
  readonly state: ClaimStatus["state"] | null;
  readonly categoryCode: string | null;
  readonly statusCode: string | null;
  readonly payerClaimNumber: string | null;
  readonly transactionControlNumber: string | null;
}

export interface CommercialClaimStatusService {
  capability(actor: Actor, claimId: string): Promise<CommercialClaimStatusCapability>;
  request(actor: Actor, claimId: string): Promise<CommercialClaimStatusResult>;
}

interface PreparedStatus {
  readonly claimId: string;
  readonly providerEntityId: string;
  readonly controlNumber: string;
  readonly payerId: string;
  readonly clearinghouseKey: string;
  readonly submissionId: string;
  readonly context: ClearinghouseContext;
  readonly inquiry: NonNullable<
    Awaited<ReturnType<CommercialClaimStatusInquiryReader["inquiryFor"]>>
  >;
  readonly binding: CommercialClaimStatusBinding;
}

const reasonMessage: Record<ClaimStatusUnavailableReason, string> = {
  claim_not_received: "The clearinghouse has not confirmed receipt of this claim.",
  payer_not_accepted: "A payer acceptance is required before requesting real-time claim status.",
  clearinghouse_unbound: "No clearinghouse is currently bound to this organization.",
  submission_route_changed: "The claim was sent through a different clearinghouse or payer route.",
  submission_source_unavailable:
    "The original submission has no verified account and mode provenance, so a status inquiry is unavailable.",
  submission_account_changed:
    "The currently configured clearinghouse account differs from the account that sent this claim.",
  submission_mode_changed:
    "The currently configured clearinghouse mode differs from the mode used to send this claim.",
  status_unsupported: "The selected clearinghouse does not support claim-status inquiries.",
  production_only:
    "Stedi real-time claim status requires a production claim and production credential.",
  payer_context_unavailable: "The payer and provider routing context is unavailable.",
  claim_information_incomplete:
    "Required claim, subscriber or provider information is unavailable.",
  status_identity_mismatch:
    "The clearinghouse response did not match this payer or billing provider.",
  status_ambiguous: "More than one payer claim matched. No result was applied to this claim.",
  status_unrecognized: "The clearinghouse response could not be safely interpreted.",
  clearinghouse_unavailable:
    "The clearinghouse could not answer. Review the claim before retrying.",
  payer_enrollment_required: "The provider needs payer enrollment for real-time claim status.",
  account_not_provisioned:
    "The clearinghouse account is not provisioned for claim-status inquiries.",
  credential_rejected:
    "The clearinghouse rejected its configured credential or authorization for this inquiry.",
  status_request_invalid: "The claim information is not sufficient for a claim-status inquiry.",
};

function unavailable(
  claimId: string,
  reasonCode: ClaimStatusUnavailableReason,
  fields: Partial<
    Pick<CommercialClaimStatusCapability, "clearinghouseKey" | "payerId" | "submissionId">
  > = {},
): CommercialClaimStatusCapability {
  return {
    claimId,
    available: false,
    reasonCode,
    message: reasonMessage[reasonCode],
    clearinghouseKey: fields.clearinghouseKey ?? null,
    payerId: fields.payerId ?? null,
    submissionId: fields.submissionId ?? null,
  };
}

function statusReason(code: string): ClaimStatusUnavailableReason {
  if (code === CH.NOT_WIRED) return "status_unsupported";
  if (code === CH.NOT_PROVISIONED) return "account_not_provisioned";
  if (code === CH.NOT_ENROLLED) return "payer_enrollment_required";
  if (code === CH.IDENTITY_MISMATCH) return "status_identity_mismatch";
  if (code === CH.AMBIGUOUS_RESPONSE) return "status_ambiguous";
  if (code === CH.INVALID_RESPONSE) return "status_unrecognized";
  if (code === CH.INVALID_REQUEST) return "status_request_invalid";
  return "clearinghouse_unavailable";
}

export function buildCommercialClaimStatusService(
  db: CommercialDb,
  deps: {
    readonly caseload: {
      isInCaseload(input: {
        organizationId: string;
        userId: string;
        patientId: string;
      }): Promise<boolean>;
    };
    readonly inquiries: CommercialClaimStatusInquiryReader;
    readonly binding: CommercialClaimStatusBinding;
    readonly contexts: CommercialContextPort;
    readonly now?: () => Date;
  },
): CommercialClaimStatusService {
  const prepare = async (
    actor: Actor,
    claimId: string,
  ): Promise<PreparedStatus | CommercialClaimStatusCapability> => {
    const data = await withOrgContext(
      db,
      { organizationId: actor.organizationId, userId: actor.userId },
      async (tx) => {
        const [claim] = await tx
          .select()
          .from(schema.commercialClaims)
          .where(
            and(
              eq(schema.commercialClaims.id, claimId),
              eq(schema.commercialClaims.organizationId, actor.organizationId),
            ),
          )
          .limit(1);
        if (!claim) return null;
        await assertRowReachable(actor, deps.caseload, claim);
        const [submission] = await tx
          .select({
            id: schema.commercialSubmissions.id,
            controlNumber: schema.commercialSubmissions.controlNumber,
            clearinghouseKey: schema.commercialSubmissions.clearinghouseKey,
            clearinghousePayerId: schema.commercialSubmissions.clearinghousePayerId,
            clearinghouseAccountReference:
              schema.commercialSubmissions.clearinghouseAccountReference,
            clearinghouseUsage: schema.commercialSubmissions.clearinghouseUsage,
            status: schema.commercialSubmissions.status,
          })
          .from(schema.commercialSubmissions)
          .where(
            and(
              eq(schema.commercialSubmissions.claimId, claim.id),
              eq(schema.commercialSubmissions.organizationId, actor.organizationId),
              eq(schema.commercialSubmissions.providerEntityId, claim.providerEntityId),
            ),
          )
          .orderBy(desc(schema.commercialSubmissions.requestedAt))
          .limit(1);
        const accepted = submission
          ? await tx
              .select({ id: schema.commercialAcknowledgments.id })
              .from(schema.commercialAcknowledgments)
              .where(
                and(
                  eq(schema.commercialAcknowledgments.claimId, claim.id),
                  eq(schema.commercialAcknowledgments.submissionId, submission.id),
                  eq(schema.commercialAcknowledgments.stage, "payer"),
                  eq(schema.commercialAcknowledgments.disposition, "accepted"),
                ),
              )
              .limit(1)
          : [];
        return { claim, submission: submission ?? null, payerAccepted: accepted.length > 0 };
      },
    );
    if (!data) throw new NotFoundError("commercial claim");
    if (data.submission?.status !== "sent") {
      return unavailable(claimId, "claim_not_received", {
        clearinghouseKey: data.submission?.clearinghouseKey,
        payerId: data.submission?.clearinghousePayerId,
        submissionId: data.submission?.id,
      });
    }
    const fields = {
      clearinghouseKey: data.submission.clearinghouseKey,
      payerId: data.submission.clearinghousePayerId,
      submissionId: data.submission.id,
    };
    if (!data.payerAccepted) return unavailable(claimId, "payer_not_accepted", fields);

    let binding: CommercialClaimStatusBinding;
    try {
      binding = await resolveBinding(deps.binding, actor.organizationId);
    } catch {
      return unavailable(claimId, "payer_context_unavailable", fields);
    }
    if (!binding.vendor) return unavailable(claimId, "clearinghouse_unbound", fields);
    if (binding.vendor !== data.submission.clearinghouseKey) {
      return unavailable(claimId, "submission_route_changed", fields);
    }
    if (binding.vendor === "direct_mac") return unavailable(claimId, "status_unsupported", fields);
    if (!data.submission.clearinghouseAccountReference || !data.submission.clearinghouseUsage) {
      return unavailable(claimId, "submission_source_unavailable", fields);
    }
    if (
      !binding.accountReference ||
      binding.accountReference !== data.submission.clearinghouseAccountReference
    ) {
      return unavailable(claimId, "submission_account_changed", fields);
    }
    let context: ClearinghouseContext | null;
    try {
      context = await deps.contexts.contextFor(
        actor.organizationId,
        data.claim.providerEntityId,
        data.submission.clearinghousePayerId,
      );
    } catch {
      context = null;
    }
    if (
      context === null ||
      context.organizationId !== actor.organizationId ||
      context.providerEntityId !== data.claim.providerEntityId ||
      context.payerId !== data.submission.clearinghousePayerId
    ) {
      return unavailable(claimId, "payer_context_unavailable", fields);
    }
    if (binding.vendor === "stedi" && context.usage !== "production") {
      return unavailable(claimId, "production_only", fields);
    }
    if (context.usage !== data.submission.clearinghouseUsage) {
      return unavailable(claimId, "submission_mode_changed", fields);
    }

    const inquiry = await deps.inquiries.inquiryFor(
      { organizationId: actor.organizationId, providerEntityId: data.claim.providerEntityId },
      claimId,
    );
    if (!inquiry || inquiry.patientControlNumber !== data.submission.controlNumber) {
      return unavailable(claimId, "claim_information_incomplete", fields);
    }
    return {
      claimId,
      providerEntityId: data.claim.providerEntityId,
      controlNumber: data.submission.controlNumber,
      payerId: data.submission.clearinghousePayerId,
      clearinghouseKey: data.submission.clearinghouseKey,
      submissionId: data.submission.id,
      context,
      inquiry,
      binding,
    };
  };

  return {
    async capability(actor, claimId) {
      const ready = await prepare(actor, claimId);
      return "context" in ready
        ? {
            claimId,
            available: true,
            reasonCode: null,
            message:
              "A payer-stage accepted claim and its current clearinghouse route are available.",
            clearinghouseKey: ready.clearinghouseKey,
            payerId: ready.payerId,
            submissionId: ready.submissionId,
          }
        : ready;
    },
    async request(actor, claimId) {
      const prepared = await prepare(actor, claimId);
      const requestedAt = (deps.now ?? (() => new Date()))().toISOString();
      if (!("context" in prepared)) {
        return {
          ...prepared,
          requestedAt,
          result: "unsupported",
          state: null,
          categoryCode: null,
          statusCode: null,
          payerClaimNumber: null,
          transactionControlNumber: null,
        };
      }

      let result: Awaited<
        ReturnType<CommercialClaimStatusBinding["transport"]["fetchClaimStatus"]>
      >;
      try {
        result = await prepared.binding.transport.fetchClaimStatus(
          prepared.context,
          prepared.controlNumber,
          prepared.inquiry,
        );
      } catch {
        const reasonCode = "clearinghouse_unavailable" as const;
        return {
          ...unavailable(claimId, reasonCode, prepared),
          requestedAt,
          result: "unavailable",
          state: null,
          categoryCode: null,
          statusCode: null,
          payerClaimNumber: null,
          transactionControlNumber: null,
        };
      }
      if (!result.ok) {
        const reasonCode = isCredentialRejection(result)
          ? "credential_rejected"
          : statusReason(result.degraded.code);
        return {
          ...unavailable(claimId, reasonCode, prepared),
          requestedAt,
          result: reasonCode === "status_unsupported" ? "unsupported" : "unavailable",
          state: null,
          categoryCode: null,
          statusCode: null,
          payerClaimNumber: null,
          transactionControlNumber: null,
        };
      }
      const answer = result.data;
      return {
        claimId,
        available: true,
        reasonCode: null,
        message:
          answer.match === "no_match"
            ? "The payer returned no matching claim. This does not prove the original submission was not received."
            : "Payer claim status received. This result does not create an acknowledgment, ERA or payment posting.",
        clearinghouseKey: prepared.clearinghouseKey,
        payerId: prepared.payerId,
        submissionId: prepared.submissionId,
        requestedAt,
        result: answer.match === "no_match" ? "no_match" : "matched",
        state: answer.state,
        categoryCode: answer.categoryCode ?? null,
        statusCode: answer.statusCode ?? null,
        payerClaimNumber: answer.payerClaimNumber ?? null,
        transactionControlNumber: answer.transactionControlNumber ?? null,
      };
    },
  };
}
