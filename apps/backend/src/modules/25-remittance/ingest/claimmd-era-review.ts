import { createHash } from "node:crypto";
import { type DbClient, schema } from "@chartwarden/db";
import { decodeKeysetCursor, encodeCursor } from "@chartwarden/shared/route-kit";
import { withOrgContext } from "@chartwarden/tenancy";
import {
  ChartWardenError,
  DegradedError,
  NotFoundError,
  ValidationError,
} from "@chartwarden/types";
import type { ParsedRemittanceAdvice } from "@chartwarden/x12-835-client";
import { and, desc, eq, gte, lt, or, sql } from "drizzle-orm";
import type { ClaimMdProtectedPayloadCipher } from "../../../bootstrap/claimmd-payload-cipher";
import type { M25ReadActor, M25WriteActor } from "../routes/actor";

/** A page of review items plus the next signed cursor (null at the end). */
interface CursorPage<T> {
  readonly items: T[];
  readonly nextCursor: string | null;
  readonly searchWindowLimited: boolean;
}

import { classifyProviderAdjustmentReason } from "../domain/adjustment-policy";
import { projectEraFinancialReview } from "../domain/era-financial-review";
import {
  checkEraPaymentBalance,
  classifyEraClaimIdentity,
  isIdempotentMatchDecisionRetry,
} from "../domain/era-match-review";
import { providerEntityScopeCondition } from "../routes/scope";
import {
  adviceEnvelopeIdentityColumns,
  claimMdStagePayeeIdentityEvidence,
  stageEvidenceCodes,
  stageIdentityDiffersFromSealedSet,
} from "./advice-envelope-identity";
import { stagedPaymentDate } from "./claimmd-era-payment-date";
import type { M25IngestService } from "./service";
import type {
  M25ClaimMdFinancialAssessment,
  M25Tx,
  M25ValidatedClaimAssociation,
} from "./service-drizzle";
import { getM25TransactionPostingPort, m25ContentDigestOf } from "./service-drizzle";

const STAGE = schema.claimmdEraM25Stage;
const PAGE_MAX = 100;

type JsonRecord = Record<string, unknown>;
const record = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const serviceLineReference = (line: JsonRecord): string | null => {
  const ref = array(line.references).find(
    (value): value is JsonRecord =>
      record(value) && value.qualifier === "6R" && typeof value.value === "string",
  );
  return ref ? str(ref.value) : null;
};

export interface ClaimMdEraReviewItem {
  readonly id: string;
  readonly providerEntityId: string;
  readonly locationId: string | null;
  readonly eraId: string;
  readonly fileIndex: number;
  readonly transactionSetControlNumber: string;
  /** SHA-256 identity of the original immutable 835 source; not the raw remittance. */
  readonly sourceDigest: string;
  readonly state: string;
  readonly holdReason: string | null;
  readonly possibleDuplicate: boolean;
  readonly duplicateClassification: "none" | "possible" | "exact";
  readonly existingAdviceId: string | null;
  readonly createdAt: string;
  readonly detailsAvailable: boolean;
  readonly payer: { readonly name: string | null; readonly identifier: string | null };
  readonly payee: { readonly name: string | null; readonly npi: string | null };
  readonly payment: {
    readonly trace: string | null;
    readonly method: string | null;
    readonly amount: number | null;
    readonly date: string | null;
  };
  readonly claims: readonly ClaimMdEraReviewClaim[];
  readonly providerAdjustments: readonly {
    readonly reason: string | null;
    readonly reference: string | null;
    readonly amount: number | null;
    readonly providerIdentifierMasked: string | null;
    readonly fiscalPeriod: string | null;
    readonly segmentPosition: number | null;
    readonly occurrence: number | null;
    readonly classification: ReturnType<typeof classifyProviderAdjustmentReason> | "unclassified";
    readonly historicalReference: "not_verified";
    readonly policyStatus: "not_configured";
    readonly postingEligible: false;
  }[];
  readonly claimOutcomes: readonly ClaimMdEraClaimOutcome[];
  readonly reconciliationEligible: boolean;
}

export interface ClaimMdEraReviewClaim {
  readonly patientControlNumber: string | null;
  readonly payerIcn: string | null;
  readonly statusCode: number | null;
  readonly totalCharge: number | null;
  readonly totalPayment: number | null;
  readonly patientResponsibility: number | null;
  readonly serviceFrom: string | null;
  readonly serviceTo: string | null;
  readonly adjustments: readonly {
    readonly groupCode: string | null;
    readonly reasonCode: string | null;
    readonly amount: number | null;
    readonly quantity: number | null;
  }[];
  readonly serviceLines: readonly {
    readonly procedureCode: string | null;
    readonly revenueCode: string | null;
    readonly chargeAmount: number | null;
    readonly paidAmount: number | null;
    readonly paidUnits: number | null;
    readonly submittedUnits: number | null;
    readonly payerLineReference: string | null;
    readonly adjustments: readonly {
      readonly groupCode: string | null;
      readonly reasonCode: string | null;
      readonly amount: number | null;
      readonly quantity: number | null;
    }[];
    readonly remarks: readonly { readonly kind: string | null; readonly code: string | null }[];
  }[];
  readonly remarks: readonly { readonly kind: string | null; readonly code: string | null }[];
}

export interface ClaimMdEraClaimOutcome {
  readonly claimId: string | null;
  readonly patientControlNumber: string | null;
  readonly outcome: string | null;
  readonly module: string | null;
  readonly fileIndex: number | null;
  readonly transactionSetControlNumber: string | null;
  /** Internal immutable send-evidence references. They are not included in the public response schema. */
  readonly submissionEvidenceIds?: readonly string[];
}

export interface ClaimMdEraReviewSummary {
  readonly id: string;
  readonly providerEntityId: string;
  readonly locationId: string | null;
  readonly state: string;
  readonly holdReason: string | null;
  readonly possibleDuplicate: boolean;
  readonly duplicateClassification: "none" | "possible" | "exact";
  readonly existingAdviceId: string | null;
  readonly createdAt: string;
  readonly detailsAvailable: boolean;
  readonly payer: { readonly name: string | null; readonly identifier: string | null };
  readonly payee: { readonly name: string | null };
  readonly payment: {
    readonly method: string | null;
    readonly amount: number | null;
    readonly date: string | null;
  };
  readonly claimCount: number;
  readonly identityExceptionCount: number;
  readonly reconciliationEligible: boolean;
}

export type ClaimMdEraReviewHistoryOrigin =
  | "ingestion"
  | "ownership"
  | "delivery"
  | "recovery"
  | "system";

export interface ClaimMdEraReviewHistoryEvent {
  readonly eventType: string;
  readonly description: string;
  readonly occurredAt: string;
  readonly stageId: string;
  readonly fromState: string | null;
  readonly toState: string | null;
  readonly reasonCode: string | null;
  readonly origin: ClaimMdEraReviewHistoryOrigin;
  readonly actorClassification: "platform_operator" | "system" | null;
  readonly attemptCount: number | null;
}

export interface ClaimMdEraReviewHistory {
  readonly availability: "available" | "partial" | "unavailable";
  readonly events: readonly ClaimMdEraReviewHistoryEvent[];
}

export interface ClaimMdEraHistoryStageReference {
  readonly id: string;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly locationId: string | null;
  readonly sourceInboxId: string;
  readonly accountReference: string;
  readonly usage: "test" | "production";
  readonly eraId: string;
  readonly original835Digest: string;
  readonly resolutionId: string | null;
  readonly resolutionVersion: number | null;
  readonly createdAt: Date | string;
  readonly state: string;
  readonly safeReasonCode: string | null;
}

export interface ClaimMdEraReviewHistoryReader {
  tenantStageHistory(stage: ClaimMdEraHistoryStageReference): Promise<ClaimMdEraReviewHistory>;
}

export interface ClaimMdEraReviewDetail extends ClaimMdEraReviewItem {
  readonly history: ClaimMdEraReviewHistory;
}

export interface ClaimMdEraMatchReview {
  readonly stageId: string;
  readonly totalClaims: number;
  readonly verifiedSourceIdentities: number;
  readonly unresolvedSourceIdentities: number;
  readonly claims: readonly {
    readonly claimIndex: number;
    readonly patientControlNumber: string | null;
    readonly payerIcn: string | null;
    readonly serviceLines: readonly {
      readonly lineIndex: number;
      readonly payerLineReference: string | null;
      readonly outcome: "original_line_evidence_unavailable" | "payer_line_reference_missing";
    }[];
    readonly outcome: "verified" | "ambiguous" | "conflict" | "unmatched" | "unsupported";
    readonly linkedClaimId: string | null;
    readonly decision:
      | "unreviewed"
      | "confirmed_identity"
      | "human_confirmed_candidate"
      | "cleared";
    readonly decisionVersion: number;
    readonly reason: string | null;
    readonly decisionAt: string | null;
  }[];
  readonly decisionHistory: readonly {
    readonly claimIndex: number;
    readonly decisionVersion: number;
    readonly decision: "confirmed_identity" | "human_confirmed_candidate" | "cleared";
    readonly reason: string;
    readonly occurredAt: string;
    readonly actorClassification: "authorized_reviewer";
  }[];
  readonly serviceLineMatching: "not_available_without_original_line_reference";
  readonly financialReview: ReturnType<typeof projectEraFinancialReview>;
  readonly financialReviewHistory: readonly {
    readonly itemType: "era" | "claim";
    readonly itemIndex: number;
    readonly decisionVersion: number;
    readonly disposition: "note" | "follow_up" | "reviewed" | "reopened" | "completed";
    readonly reason: string;
    readonly occurredAt: string;
    readonly reviewerMembershipId: string;
    readonly currentSource: boolean;
  }[];
  readonly readOnlyBalance: ReturnType<typeof checkEraPaymentBalance>;
  readonly postingAuthorized: false;
}

export interface HistoricalMatchCandidate {
  readonly module: "M23" | "M41";
  readonly evidenceId: string;
  readonly claimId: string;
  readonly submissionId: string;
  readonly attemptKey: string;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly accountReference: string;
  readonly usage: "test" | "production";
  readonly payerId: string;
  readonly pcn: string;
  readonly claimType: string;
  readonly serviceFrom: string | null;
  readonly serviceTo: string | null;
  readonly chargeCents: number | null;
  readonly lineage: "original" | "correction" | "replacement" | "void" | "unknown";
  readonly attemptState: string;
  readonly submittedAt: string;
  readonly submittedLines: "available" | "unavailable";
  readonly supportingEvidence: readonly string[];
  readonly selectable: boolean;
}
export interface HistoricalMatchCandidatePage {
  readonly candidates: readonly HistoricalMatchCandidate[];
  readonly complete: boolean;
}

function normalizeHistoricalServiceDate(value: string | null): string | null {
  if (value && /^\d{8}$/.test(value))
    return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  return value;
}

export type HistoricalMatchCandidateReader = (input: {
  readonly tx: DbClient;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly accountReference: string;
  readonly usage: "test" | "production";
  readonly pcn: string;
}) => Promise<readonly Omit<HistoricalMatchCandidate, "supportingEvidence" | "selectable">[]>;

export function assessHistoricalMatchCandidate(input: {
  readonly candidate: Omit<HistoricalMatchCandidate, "supportingEvidence" | "selectable">;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly accountReference: string;
  readonly usage: "test" | "production";
  readonly pcn: string;
  readonly payerId: string | null;
  readonly serviceFrom: string | null;
  readonly serviceTo: string | null;
  readonly chargeCents: number | null;
}): HistoricalMatchCandidate {
  const candidate = input.candidate;
  const sameScope =
    candidate.organizationId === input.organizationId &&
    candidate.providerEntityId === input.providerEntityId &&
    candidate.accountReference === input.accountReference &&
    candidate.usage === input.usage;
  const samePcn = candidate.pcn === input.pcn;
  const samePayer = Boolean(input.payerId && candidate.payerId === input.payerId);
  const samePeriod = Boolean(
    input.serviceFrom &&
      input.serviceTo &&
      normalizeHistoricalServiceDate(candidate.serviceFrom) ===
        normalizeHistoricalServiceDate(input.serviceFrom) &&
      normalizeHistoricalServiceDate(candidate.serviceTo) ===
        normalizeHistoricalServiceDate(input.serviceTo),
  );
  const sameCharge = input.chargeCents !== null && candidate.chargeCents === input.chargeCents;
  const supportingEvidence = [
    ...(samePcn ? ["patient control number matches the immutable submitted attempt"] : []),
    ...(sameScope ? ["organization, provider, Claim.MD account and environment match"] : []),
    ...(samePayer ? ["payer identifier matches"] : []),
    ...(samePeriod ? ["service period matches"] : []),
    ...(sameCharge ? ["submitted charge matches"] : []),
  ];
  return {
    ...candidate,
    supportingEvidence,
    selectable: sameScope && samePcn && samePayer && samePeriod && sameCharge,
  };
}

function summaryOf(item: ClaimMdEraReviewItem): ClaimMdEraReviewSummary {
  return {
    id: item.id,
    providerEntityId: item.providerEntityId,
    locationId: item.locationId,
    state: item.state,
    holdReason: item.holdReason,
    possibleDuplicate: item.possibleDuplicate,
    duplicateClassification: item.duplicateClassification,
    existingAdviceId: item.existingAdviceId,
    createdAt: item.createdAt,
    detailsAvailable: item.detailsAvailable,
    payer: item.payer,
    payee: { name: item.payee.name },
    payment: {
      method: item.payment.method,
      amount: item.payment.amount,
      date: item.payment.date,
    },
    claimCount: item.claims.length,
    identityExceptionCount: item.claimOutcomes.filter((outcome) => outcome.outcome !== "verified")
      .length,
    reconciliationEligible: item.reconciliationEligible,
  };
}

export function projectClaimMdEraReviewSummary(
  row: StoredStage,
  cipher: ClaimMdProtectedPayloadCipher,
): ClaimMdEraReviewSummary {
  return summaryOf(projectClaimMdEraReviewItem(row, cipher));
}

interface StoredStage {
  id: string;
  organizationId: string;
  providerEntityId: string;
  locationId: string | null;
  sourceInboxId: string;
  idempotencyKey: string | null;
  accountReference: string;
  usage: "test" | "production";
  original835Digest: string;
  sourceFileDigest?: string | null;
  contentDigest?: string | null;
  paymentTraceDigest?: string | null;
  sourceEvidence?: unknown;
  resolutionId: string | null;
  resolutionVersion: number | null;
  protectedDetailsCipher: string | null;
  state: string;
  safeReasonCode: string | null;
  possibleDuplicateAdviceId: string | null;
  eraId: string;
  fileIndex: number;
  transactionSetControlNumber: string;
  createdAt: Date | string;
}

export function projectClaimMdEraReviewItem(
  row: StoredStage,
  cipher: ClaimMdProtectedPayloadCipher,
): ClaimMdEraReviewItem {
  let details: JsonRecord | null = null;
  if (row.protectedDetailsCipher && row.idempotencyKey) {
    try {
      const plaintext = cipher.open(
        row.sourceInboxId,
        row.idempotencyKey,
        Buffer.from(row.protectedDetailsCipher, "base64"),
      );
      const parsed: unknown = JSON.parse(plaintext);
      if (record(parsed)) details = parsed;
    } catch {
      throw new DegradedError(
        "M25 Claim.MD ERA review",
        "protected remittance details are unavailable",
      );
    }
  }
  const advice = record(details?.transactionSet) ? details.transactionSet : {};
  const payer = record(advice.payer) ? advice.payer : {};
  const payee = record(advice.payee) ? advice.payee : {};
  const claims: ClaimMdEraReviewClaim[] = array(advice.claims)
    .filter(record)
    .map((claim) => ({
      patientControlNumber: str(claim.patientControlNumber),
      payerIcn: str(claim.payerIcn),
      statusCode: num(claim.statusCode),
      totalCharge: num(claim.totalCharge),
      totalPayment: num(claim.totalPayment),
      patientResponsibility: num(claim.patientResponsibility),
      serviceFrom: str(claim.serviceFrom),
      serviceTo: str(claim.serviceTo),
      adjustments: array(claim.adjustments)
        .filter(record)
        .map(({ groupCode, reasonCode, amount, quantity }) => ({
          groupCode: str(groupCode),
          reasonCode: str(reasonCode),
          amount: num(amount),
          quantity: num(quantity),
        })),
      serviceLines: array(claim.serviceLines)
        .filter(record)
        .map((line) => ({
          procedureCode: str(line.procedureCode),
          revenueCode: str(line.revenueCode),
          chargeAmount: num(line.chargeAmount),
          paidAmount: num(line.paidAmount),
          paidUnits: num(line.paidUnits),
          submittedUnits: num(line.submittedUnits),
          payerLineReference: serviceLineReference(line),
          adjustments: array(line.adjustments)
            .filter(record)
            .map(({ groupCode, reasonCode, amount, quantity }) => ({
              groupCode: str(groupCode),
              reasonCode: str(reasonCode),
              amount: num(amount),
              quantity: num(quantity),
            })),
          remarks: array(line.remarks)
            .filter(record)
            .map((remark) => ({ kind: str(remark.kind), code: str(remark.code) })),
        })),
      remarks: array(claim.remarks)
        .filter(record)
        .map((remark) => ({ kind: str(remark.kind), code: str(remark.code) })),
    }));
  const outcomes: ClaimMdEraClaimOutcome[] = array(details?.claimOutcomes)
    .filter(record)
    .map((outcome) => ({
      claimId: str(outcome.claimId),
      patientControlNumber: str(outcome.pcn) ?? str(outcome.patientControlNumber),
      outcome: str(outcome.outcome),
      module: str(outcome.billingModule) ?? str(outcome.module),
      fileIndex: num(outcome.fileIndex),
      transactionSetControlNumber: str(outcome.transactionSetControlNumber),
      submissionEvidenceIds: array(outcome.submissionEvidenceIds).filter(
        (value): value is string => typeof value === "string",
      ),
    }));
  const date =
    row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : new Date(row.createdAt).toISOString();
  const duplicateClassification =
    row.safeReasonCode === "EXACT_CROSS_SOURCE_DUPLICATE"
      ? "exact"
      : row.state === "possible_duplicate" ||
          row.safeReasonCode === "POSSIBLE_CROSS_SOURCE_DUPLICATE"
        ? "possible"
        : "none";
  return {
    id: row.id,
    providerEntityId: row.providerEntityId,
    locationId: row.locationId,
    eraId: row.eraId,
    fileIndex: row.fileIndex,
    transactionSetControlNumber: row.transactionSetControlNumber,
    sourceDigest: row.original835Digest,
    state: row.state,
    holdReason: row.safeReasonCode,
    possibleDuplicate:
      row.state === "possible_duplicate" ||
      row.safeReasonCode === "POSSIBLE_CROSS_SOURCE_DUPLICATE",
    duplicateClassification,
    existingAdviceId: row.possibleDuplicateAdviceId,
    createdAt: date,
    detailsAvailable: details !== null,
    payer: { name: str(payer.name), identifier: str(payer.id) },
    payee: { name: str(payee.name), npi: payee.idQualifier === "XX" ? str(payee.id) : null },
    payment: {
      trace: str(advice.checkOrEftTraceNumber),
      method: str(advice.paymentMethod),
      amount: num(advice.totalPaymentAmount),
      date: str(advice.paymentEffectiveDate),
    },
    claims,
    providerAdjustments: array(advice.providerAdjustments)
      .filter(record)
      .map((adjustment) => {
        const providerIdentifier = str(adjustment.providerIdentifier);
        return {
          reason: str(adjustment.reason),
          reference: str(adjustment.reference),
          amount: num(adjustment.amount),
          providerIdentifierMasked: providerIdentifier
            ? `••••${providerIdentifier.slice(-4)}`
            : null,
          fiscalPeriod: str(adjustment.fiscalPeriod),
          segmentPosition: num(adjustment.segmentPosition),
          occurrence: num(adjustment.occurrence),
          classification:
            typeof adjustment.reason === "string"
              ? classifyProviderAdjustmentReason(adjustment.reason)
              : "unclassified",
          historicalReference: "not_verified" as const,
          policyStatus: "not_configured" as const,
          postingEligible: false as const,
        };
      }),
    claimOutcomes: outcomes,
    reconciliationEligible: row.state === "staged" && details !== null,
  };
}

export interface ClaimMdEraReviewService {
  list(
    actor: M25ReadActor,
    filters: {
      providerEntityId?: string;
      locationId?: string;
      state?: string;
      payer?: string;
      fromDate?: string;
      toDate?: string;
    },
    cursor: string | undefined,
    limit: number,
  ): Promise<CursorPage<ClaimMdEraReviewSummary>>;
  get(actor: M25ReadActor, id: string): Promise<ClaimMdEraReviewDetail | null>;
  matching(actor: M25ReadActor, id: string): Promise<ClaimMdEraMatchReview | null>;
  candidates(
    actor: M25ReadActor,
    id: string,
    claimIndex: number,
  ): Promise<HistoricalMatchCandidatePage | null>;
  recordMatchDecision(
    actor: M25MatchActor,
    id: string,
    claimIndex: number,
    input: {
      readonly action: "confirm_identity" | "confirm_candidate" | "clear";
      readonly expectedVersion: number;
      readonly reason: string;
      readonly evidenceId?: string;
    },
  ): Promise<{
    readonly decisionVersion: number;
    readonly decision: "confirmed_identity" | "human_confirmed_candidate" | "cleared";
  }>;
  recordFinancialReviewDecision(
    actor: M25MatchActor,
    id: string,
    input: {
      readonly itemType: "era" | "claim";
      readonly itemIndex: number;
      readonly disposition: "note" | "follow_up" | "reviewed" | "reopened" | "completed";
      readonly expectedVersion: number;
      readonly reason: string;
      readonly idempotencyKey: string;
    },
  ): Promise<{
    readonly id: string;
    readonly itemType: "era" | "claim";
    readonly itemIndex: number;
    readonly decisionVersion: number;
    readonly disposition: "note" | "follow_up" | "reviewed" | "reopened" | "completed";
  }>;
  postingPlan(actor: M25WriteActor, id: string): Promise<ClaimMdEraPostingPlan>;
  approvePostingPlan(
    actor: M25MatchActor,
    id: string,
    input: { planId: string; planDigest: string; reason: string; idempotencyKey: string },
  ): Promise<{ planId: string; outcome: "approved" | "already_approved" }>;
  executePostingPlan(
    actor: M25MatchActor,
    id: string,
    input: { planId: string; planDigest: string; reason: string; idempotencyKey: string },
  ): Promise<{
    planId: string;
    outcome: "posted" | "already_posted";
    adviceId: string | null;
    remittanceLineId: string | null;
    remittanceLineIds: readonly string[];
    paymentCents: number;
  }>;
  postingHistory(
    actor: M25ReadActor,
    id: string,
  ): Promise<readonly ClaimMdEraPostingHistoryEvent[]>;
}

export interface M25MatchActor extends M25ReadActor {
  readonly membershipId: string;
}

export interface ClaimMdEraPostingPlan {
  readonly planId: string;
  readonly planDigest: string;
  readonly stageId: string;
  readonly providerEntityId: string;
  readonly payer: string | null;
  readonly paymentCents: number | null;
  readonly billedCents: number | null;
  readonly unresolvedCents: number | null;
  readonly claims: readonly ClaimMdEraPostingPlanClaim[];
  readonly claimId: string | null;
  readonly eligible: boolean;
  readonly status: "eligible" | "blocked" | "already_posted";
  readonly blockers: readonly string[];
  readonly featureEnabled: boolean;
  readonly approval: "not_approved" | "approved" | "posted";
  readonly createdAt: string;
}

export interface ClaimMdEraPostingPlanClaim {
  readonly claimIndex: number;
  readonly billingModule: "M23" | "M41" | null;
  readonly patientControlNumber: string | null;
  readonly payerIcn: string | null;
  readonly claimId: string | null;
  readonly payerId: string | null;
  readonly submissionId: string | null;
  readonly evidenceId: string | null;
  readonly evidenceVersion: number;
  readonly matching: "verified" | "human_confirmed_candidate" | "blocked";
  readonly billedCents: number | null;
  readonly paidCents: number | null;
  readonly patientResponsibilityCents: number | null;
  readonly adjustments: M25ClaimMdFinancialAssessment["adjustments"];
  readonly unresolvedCents: number | null;
  readonly financialStatus: "fully_paid" | "partial_paid" | "unsupported";
  readonly duplicate: "none" | "potential";
  readonly eligible: boolean;
  readonly blockers: readonly string[];
}

export interface ClaimMdEraPostingHistoryEvent {
  readonly eventType: "approved" | "posted";
  readonly planId: string;
  readonly occurredAt: string;
  readonly reason: string;
  readonly adviceId: string | null;
  readonly remittanceLineId: string | null;
  readonly remittanceLineIds: readonly string[];
}

export interface ClaimMdEraControlledPostingDeps {
  readonly ingestService: M25IngestService;
  readonly enabled: boolean;
}

/** M25-owned tenant read. It never reads central inbox tables and has no financial write dependency. */
export function buildDrizzleClaimMdEraReviewService(
  db: DbClient,
  cipher: ClaimMdProtectedPayloadCipher,
  historyReader?: ClaimMdEraReviewHistoryReader,
  candidateReaders: readonly HistoricalMatchCandidateReader[] = [],
  controlledPosting?: ClaimMdEraControlledPostingDeps,
): ClaimMdEraReviewService {
  const controlledPort = controlledPosting
    ? getM25TransactionPostingPort(controlledPosting.ingestService)
    : null;
  const loadHistoricalCandidates = async (
    tx: DbClient,
    actor: M25ReadActor,
    stage: StoredStage,
    pcn: string,
    eraClaim: ClaimMdEraReviewClaim,
  ): Promise<readonly HistoricalMatchCandidate[]> => {
    const providerEntityId = stage.providerEntityId;
    if (actor.providerEntityScope && !actor.providerEntityScope.includes(providerEntityId))
      return [];
    const rows = (
      await Promise.all(
        candidateReaders.map((reader) =>
          reader({
            tx,
            organizationId: actor.organizationId,
            providerEntityId,
            accountReference: stage.accountReference,
            usage: stage.usage as "test" | "production",
            pcn,
          }),
        ),
      )
    ).flat();
    const detail = projectClaimMdEraReviewItem(stage, cipher);
    const eraChargeCents = decimalDollarsToCents(eraClaim.totalCharge);
    const candidates = rows
      .filter(
        (row) =>
          row.organizationId === actor.organizationId &&
          row.providerEntityId === providerEntityId &&
          row.accountReference === stage.accountReference &&
          row.usage === stage.usage &&
          row.pcn === pcn,
      )
      .map((row) =>
        assessHistoricalMatchCandidate({
          candidate: row,
          organizationId: actor.organizationId,
          providerEntityId,
          accountReference: stage.accountReference,
          usage: stage.usage as "test" | "production",
          pcn,
          payerId: detail.payer.identifier,
          serviceFrom: eraClaim.serviceFrom,
          serviceTo: eraClaim.serviceTo,
          chargeCents: eraChargeCents,
        }),
      );
    return candidates.slice(0, 101);
  };
  const derivePostingFacts = async (tx: M25Tx, actor: M25ReadActor, stage: StoredStage) => {
    const detail = projectClaimMdEraReviewItem(stage, cipher);
    const blockers: string[] = [];
    const evidenceCodes = stageEvidenceCodes(stage.sourceEvidence);
    if (stage.state !== "staged") blockers.push("STAGE_NOT_DELIVERED");
    if (detail.duplicateClassification !== "none") blockers.push("POSSIBLE_DUPLICATE");
    if (
      !evidenceCodes.includes("EXACT_PAYEE_NPI") ||
      !evidenceCodes.includes("SINGLE_PROVIDER_ARTIFACT")
    )
      blockers.push("OWNERSHIP_EVIDENCE_INSUFFICIENT");
    if (
      !stage.sourceFileDigest ||
      !stage.contentDigest ||
      !stage.paymentTraceDigest ||
      !stage.resolutionId ||
      !stage.resolutionVersion
    )
      blockers.push("SOURCE_IDENTITY_INCOMPLETE");

    const claimMatchRows = await tx
      .select({
        id: schema.claimMdEraMatchDecision.id,
        claimIndex: schema.claimMdEraMatchDecision.claimIndex,
        decisionVersion: schema.claimMdEraMatchDecision.decisionVersion,
        sourceDigest: schema.claimMdEraMatchDecision.sourceDigest,
        outcome: schema.claimMdEraMatchDecision.outcome,
        claimId: schema.claimMdEraMatchDecision.claimId,
        evidence: schema.claimMdEraMatchDecision.evidence,
        transactionSetControlNumber: schema.claimMdEraMatchDecision.transactionSetControlNumber,
      })
      .from(schema.claimMdEraMatchDecision)
      .where(
        and(
          eq(schema.claimMdEraMatchDecision.stageId, stage.id),
          eq(schema.claimMdEraMatchDecision.organizationId, actor.organizationId),
        ),
      )
      .orderBy(
        desc(schema.claimMdEraMatchDecision.createdAt),
        desc(schema.claimMdEraMatchDecision.id),
      );
    const latestIdentityByIndex = new Map<number, (typeof claimMatchRows)[number]>();
    for (const row of claimMatchRows) {
      if (
        row.transactionSetControlNumber === detail.transactionSetControlNumber &&
        !latestIdentityByIndex.has(row.claimIndex)
      )
        latestIdentityByIndex.set(row.claimIndex, row);
    }

    const financialRows = await tx
      .select({
        id: schema.claimMdEraFinancialReviewDecision.id,
        itemType: schema.claimMdEraFinancialReviewDecision.itemType,
        itemIndex: schema.claimMdEraFinancialReviewDecision.itemIndex,
        decisionVersion: schema.claimMdEraFinancialReviewDecision.decisionVersion,
        disposition: schema.claimMdEraFinancialReviewDecision.disposition,
        sourceDigest: schema.claimMdEraFinancialReviewDecision.sourceDigest,
        createdAt: schema.claimMdEraFinancialReviewDecision.createdAt,
        actorMembershipId: schema.claimMdEraFinancialReviewDecision.actorMembershipId,
        reason: schema.claimMdEraFinancialReviewDecision.reason,
      })
      .from(schema.claimMdEraFinancialReviewDecision)
      .where(
        and(
          eq(schema.claimMdEraFinancialReviewDecision.stageId, stage.id),
          eq(schema.claimMdEraFinancialReviewDecision.organizationId, actor.organizationId),
        ),
      )
      .orderBy(
        desc(schema.claimMdEraFinancialReviewDecision.createdAt),
        desc(schema.claimMdEraFinancialReviewDecision.id),
      );
    const latestFinancial = new Map<string, (typeof financialRows)[number]>();
    for (const row of financialRows) {
      const key = `${row.itemType}:${row.itemIndex}`;
      if (!latestFinancial.has(key)) latestFinancial.set(key, row);
    }
    const matchRevision = matchDecisionRevisionDigest(claimMatchRows);
    const requiredReview = latestFinancial.get("era:-1");
    if (
      !requiredReview ||
      requiredReview.disposition !== "completed" ||
      requiredReview.sourceDigest !==
        financialReviewSourceDigest(
          stage.original835Digest,
          stage.resolutionVersion,
          requiredReview.itemType,
          requiredReview.itemIndex,
          detail,
          matchRevision,
        )
    )
      blockers.push("FINANCIAL_REVIEW_INCOMPLETE_OR_STALE");

    let parsed: ParsedRemittanceAdvice | null = null;
    try {
      if (!stage.protectedDetailsCipher || !stage.idempotencyKey) throw new Error("SOURCE_MISSING");
      const plaintext = cipher.open(
        stage.sourceInboxId,
        stage.idempotencyKey,
        Buffer.from(stage.protectedDetailsCipher, "base64"),
      );
      const protectedDetails: unknown = JSON.parse(plaintext);
      const transactionSet = record(protectedDetails) ? protectedDetails.transactionSet : null;
      if (!record(transactionSet)) throw new Error("PARSED_SOURCE_MISSING");
      parsed = transactionSet as unknown as ParsedRemittanceAdvice;
      if (m25ContentDigestOf(parsed) !== stage.contentDigest)
        throw new Error("CONTENT_DIGEST_MISMATCH");
      if (
        !parsed.checkOrEftTraceNumber ||
        createHash("sha256").update(parsed.checkOrEftTraceNumber, "utf8").digest("hex") !==
          stage.paymentTraceDigest
      )
        throw new Error("TRACE_MISMATCH");
    } catch {
      blockers.push("PROTECTED_SOURCE_INVALID");
    }
    if (
      !parsed ||
      !["commercial", "medicare"].includes(parsed.payerProgram) ||
      !parsed.payer ||
      !parsed.payee ||
      !parsed.interchangeControlNumber ||
      !parsed.transactionSetControlNumber ||
      !parsed.checkOrEftTraceNumber ||
      !["check", "eft"].includes(parsed.paymentMethod) ||
      !stagedPaymentDate(parsed)
    )
      blockers.push("UNSUPPORTED_OR_INCOMPLETE_835");

    if (!parsed || parsed.claims.length < 1 || parsed.claims.length !== detail.claims.length) {
      blockers.push("UNSUPPORTED_CLAIM_COUNT_OR_PROJECTION");
    }
    const parsedClaims = parsed?.claims ?? [];
    const parsedTrace = parsed?.checkOrEftTraceNumber ?? "";
    const parsedTotalPayment = parsed?.totalPaymentAmount ?? 0;
    if (
      (parsed?.providerAdjustments?.length ?? 0) > 0 ||
      (parsed?.providerAdjustmentTotal ?? 0) !== 0 ||
      (parsed?.unknownSegments?.length ?? 0) > 0
    )
      blockers.push("UNSUPPORTED_FINANCIAL_FACTS");
    if ((parsed?.providerAdjustments?.length ?? 0) > 0)
      blockers.push("PROVIDER_ADJUSTMENT_POLICY_UNAVAILABLE");

    const claims: {
      claimIndex: number;
      billingModule: "M23" | "M41" | null;
      patientControlNumber: string | null;
      payerIcn: string | null;
      claimId: string | null;
      payerId: string | null;
      submissionId: string | null;
      evidenceId: string | null;
      evidenceVersion: number;
      matching: "verified" | "human_confirmed_candidate" | "blocked";
      billedCents: number | null;
      paidCents: number | null;
      financial: M25ClaimMdFinancialAssessment;
      duplicate: "none" | "potential";
      eligible: boolean;
      blockers: string[];
    }[] = [];
    const seenClaimIds = new Set<string>();
    const payerIds = new Set<string>();
    let aggregateClaimCents = 0n;
    for (let claimIndex = 0; claimIndex < parsedClaims.length; claimIndex += 1) {
      const parsedClaim = parsedClaims[claimIndex]!;
      const claim = detail.claims[claimIndex];
      const sourceIdentity = detail.claimOutcomes[claimIndex];
      const claimBlockers: string[] = [];
      const identityOutcome =
        claim && sourceIdentity
          ? classifyEraClaimIdentity({
              outcome: sourceIdentity.outcome,
              claimId: sourceIdentity.claimId,
              patientControlNumber: sourceIdentity.patientControlNumber,
              expectedPatientControlNumber: claim.patientControlNumber,
              transactionSetControlNumber: sourceIdentity.transactionSetControlNumber,
              expectedTransactionSetControlNumber: detail.transactionSetControlNumber,
            })
          : "unsupported";
      const identityDigest = claim
        ? matchSourceDigest(
            stage.original835Digest,
            stage.resolutionVersion,
            claimIndex,
            claim,
            sourceIdentity,
          )
        : "";
      const latestIdentity = latestIdentityByIndex.get(claimIndex);
      const humanConfirmed =
        !!latestIdentity &&
        latestIdentity.sourceDigest === identityDigest &&
        latestIdentity.outcome === "confirmed" &&
        record(latestIdentity.evidence) &&
        latestIdentity.evidence.humanSelected === true;
      const claimId = humanConfirmed
        ? (latestIdentity?.claimId ?? null)
        : identityOutcome === "verified"
          ? (sourceIdentity?.claimId ?? null)
          : null;
      if (
        !claim ||
        !sourceIdentity ||
        !claim.patientControlNumber ||
        !claim.serviceFrom ||
        !claim.serviceTo
      )
        claimBlockers.push("MATCH_REFERENCES_INCOMPLETE");
      if (!claimId || (identityOutcome !== "verified" && !humanConfirmed))
        claimBlockers.push(
          identityOutcome === "conflict" ? "MATCH_IDENTITY_CONFLICT" : "MATCH_NOT_VERIFIED",
        );
      if (identityOutcome === "conflict") claimBlockers.push("MATCH_IDENTITY_CONFLICT");
      if (
        !humanConfirmed &&
        identityOutcome === "verified" &&
        (sourceIdentity?.submissionEvidenceIds?.length ?? 0) !== 1
      )
        claimBlockers.push(
          sourceIdentity?.submissionEvidenceIds?.length
            ? "HISTORICAL_ATTEMPT_AMBIGUOUS"
            : "HISTORICAL_ATTEMPT_EVIDENCE_MISSING",
        );
      if (
        claim &&
        (claim.patientControlNumber !== parsedClaim.patientControlNumber ||
          claim.payerIcn !== parsedClaim.payerIcn ||
          decimalDollarsToCents(claim.totalCharge) !==
            decimalDollarsToCents(parsedClaim.totalCharge) ||
          decimalDollarsToCents(claim.totalPayment) !==
            decimalDollarsToCents(parsedClaim.totalPayment))
      )
        claimBlockers.push("PARSED_CLAIM_PROJECTION_MISMATCH");
      const billedCents = decimalDollarsToCents(parsedClaim.totalCharge);
      const paidCents = decimalDollarsToCents(parsedClaim.totalPayment);
      const financial = controlledPort
        ? await controlledPort.assessClaimMdFinancialFacts(parsedClaim)
        : {
            status: "unsupported" as const,
            blocker: "UNSUPPORTED_FINANCIAL_FACTS" as const,
            chargeCents: billedCents,
            paidCents,
            patientResponsibilityCents: decimalDollarsToCents(parsedClaim.patientResponsibility),
            adjustments: [] as const,
            unresolvedCents:
              billedCents !== null && paidCents !== null ? billedCents - paidCents : null,
          };
      if (financial.status === "unsupported") claimBlockers.push(financial.blocker);
      if (parsedClaims.length > 1 && financial.status === "partial_paid")
        claimBlockers.push("PARTIAL_PAYMENT_MULTI_CLAIM_UNSUPPORTED");
      if (paidCents !== null) aggregateClaimCents += BigInt(paidCents);
      if (claimId && seenClaimIds.has(claimId)) claimBlockers.push("DUPLICATE_CLAIM_ASSOCIATION");
      if (claimId) seenClaimIds.add(claimId);

      const candidates = claim?.patientControlNumber
        ? await loadHistoricalCandidates(
            tx as unknown as DbClient,
            actor,
            stage,
            claim.patientControlNumber,
            claim,
          )
        : [];
      const selectedEvidenceId =
        humanConfirmed && record(latestIdentity?.evidence)
          ? str(latestIdentity.evidence.evidenceId)
          : null;
      const ownerCandidate = candidates.find(
        (item) =>
          item.selectable &&
          item.claimId === claimId &&
          (humanConfirmed
            ? item.evidenceId === selectedEvidenceId
            : item.evidenceId === sourceIdentity?.submissionEvidenceIds?.[0]),
      );
      const humanSelectedModule =
        humanConfirmed && record(latestIdentity?.evidence)
          ? latestIdentity.evidence.billingModule
          : null;
      const billingModule =
        ownerCandidate?.module ??
        (sourceIdentity?.module === "M23" || sourceIdentity?.module === "M41"
          ? sourceIdentity.module
          : humanSelectedModule === "M23" || humanSelectedModule === "M41"
            ? humanSelectedModule
            : null);
      const candidate = ownerCandidate?.module === "M41" ? ownerCandidate : undefined;
      if (billingModule === "M23") claimBlockers.push("MEDICARE_POSTING_NOT_CERTIFIED");
      const payerRouteMissing =
        billingModule !== "M23" &&
        (!candidate ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            candidate.payerId,
          ));
      if (payerRouteMissing) claimBlockers.push("PAYER_ROUTE_UNVERIFIED");
      const matchedPayerId = candidate?.payerId ?? ownerCandidate?.payerId ?? null;
      if (ownerCandidate && parsed?.payer?.id && parsed.payer.id !== ownerCandidate.payerId)
        claimBlockers.push("PAYER_IDENTITY_CONFLICT");
      if (matchedPayerId) payerIds.add(matchedPayerId);
      if (ownerCandidate && claimId) {
        const prior = await tx
          .select({ id: schema.remittanceAdvice.id })
          .from(schema.remittanceAdvice)
          .where(
            and(
              eq(schema.remittanceAdvice.organizationId, actor.organizationId),
              eq(schema.remittanceAdvice.providerEntityId, stage.providerEntityId),
              eq(schema.remittanceAdvice.payerId, ownerCandidate.payerId),
              eq(schema.remittanceAdvice.checkOrEftTraceNumber, parsedTrace),
              eq(schema.remittanceAdvice.totalPaymentAmount, parsedTotalPayment.toFixed(2)),
            ),
          )
          .limit(2);
        if (prior.length) claimBlockers.push("POTENTIAL_CROSS_SOURCE_DUPLICATE");
      }
      if (claimBlockers.includes("POTENTIAL_CROSS_SOURCE_DUPLICATE"))
        blockers.push("POTENTIAL_CROSS_SOURCE_DUPLICATE");
      if (claimBlockers.includes("MATCH_IDENTITY_CONFLICT"))
        blockers.push("MATCH_IDENTITY_CONFLICT");
      if (claimBlockers.includes("DUPLICATE_CLAIM_ASSOCIATION"))
        blockers.push("DUPLICATE_CLAIM_ASSOCIATION");
      for (const policyBlocker of [
        "CONTRACTUAL_ADJUSTMENT_POLICY_UNAVAILABLE",
        "PATIENT_RESPONSIBILITY_POLICY_UNAVAILABLE",
        "PAYER_REDUCTION_POLICY_UNAVAILABLE",
        "ADJUSTMENT_CLASSIFICATION_UNAVAILABLE",
      ]) {
        if (claimBlockers.includes(policyBlocker)) blockers.push(policyBlocker);
      }
      if (claimBlockers.some((code) => code !== "POTENTIAL_CROSS_SOURCE_DUPLICATE"))
        blockers.push("CLAIM_NOT_ELIGIBLE");
      claims.push({
        claimIndex,
        billingModule,
        patientControlNumber: parsedClaim.patientControlNumber ?? null,
        payerIcn: parsedClaim.payerIcn ?? null,
        claimId,
        payerId: ownerCandidate?.payerId ?? null,
        submissionId: ownerCandidate?.submissionId ?? null,
        evidenceId: ownerCandidate?.evidenceId ?? null,
        evidenceVersion: humanConfirmed
          ? (latestIdentity?.decisionVersion ?? 0)
          : (stage.resolutionVersion ?? 0),
        matching:
          ownerCandidate && claimId
            ? humanConfirmed
              ? "human_confirmed_candidate"
              : "verified"
            : "blocked",
        billedCents,
        paidCents,
        financial,
        duplicate: claimBlockers.includes("POTENTIAL_CROSS_SOURCE_DUPLICATE")
          ? "potential"
          : "none",
        eligible: claimBlockers.length === 0,
        blockers: [...new Set(claimBlockers)],
      });
    }
    if (payerIds.size > 1) blockers.push("PAYER_IDENTITY_CONFLICT");
    if (parsed && parsedClaims.length) {
      const paymentCents = decimalDollarsToCents(parsed.totalPaymentAmount);
      const aggregateSafe =
        aggregateClaimCents <= BigInt(Number.MAX_SAFE_INTEGER) &&
        aggregateClaimCents >= BigInt(Number.MIN_SAFE_INTEGER);
      if (paymentCents === null || !aggregateSafe || Number(aggregateClaimCents) !== paymentCents)
        blockers.push("PAYMENT_BALANCE_UNSUPPORTED");
    }
    const paymentCents = parsed ? decimalDollarsToCents(parsed.totalPaymentAmount) : null;
    const evidence = claims.map((claim) => claim.evidenceId);
    const evidenceVersion = claims.map((claim) => claim.evidenceVersion);
    return {
      stage,
      detail,
      parsed,
      claimId: claims[0]?.claimId ?? null,
      claims,
      payerId: [...payerIds][0] ?? null,
      candidate: claims[0]?.payerId ? { payerId: claims[0].payerId } : null,
      evidence,
      evidenceVersion,
      paymentCents,
      blockers: [...new Set(blockers)],
      sourceRevisions: {
        stageDigest: stage.original835Digest,
        fileDigest: stage.sourceFileDigest,
        contentDigest: stage.contentDigest,
        paymentTraceDigest: stage.paymentTraceDigest,
        accountReference: stage.accountReference,
        usage: stage.usage,
        ownershipEvidenceDigest: createHash("sha256")
          .update(JSON.stringify([...evidenceCodes].sort()), "utf8")
          .digest("hex"),
        claimIdentityEvidenceDigest: createHash("sha256")
          .update(JSON.stringify(detail.claimOutcomes), "utf8")
          .digest("hex"),
        resolutionId: stage.resolutionId,
        resolutionVersion: stage.resolutionVersion,
        matchDecisionId: claims.map((claim, index) => latestIdentityByIndex.get(index)?.id ?? null),
        matchDecisionVersion: claims.map(
          (claim, index) => latestIdentityByIndex.get(index)?.decisionVersion ?? 0,
        ),
        financialReview: [...latestFinancial.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([item, row]) => ({
            item,
            id: row.id,
            version: row.decisionVersion,
            disposition: row.disposition,
            sourceDigest: row.sourceDigest,
          })),
      },
    };
  };
  const postingPlanDocument = (
    facts: Awaited<ReturnType<typeof derivePostingFacts>>,
    stageId: string,
    organizationId: string,
    providerEntityId: string,
  ) => ({
    schema: "claimmd-controlled-posting-plan-v5-provider-adjustment-review",
    stageId,
    organizationId,
    providerEntityId,
    sourceRevisions: facts.sourceRevisions,
    payerId: facts.payerId,
    paymentCents: facts.paymentCents,
    billedCents: facts.claims.reduce(
      (sum, claim) =>
        sum === null || claim.financial.chargeCents === null
          ? null
          : sum + claim.financial.chargeCents,
      0 as number | null,
    ),
    unresolvedCents: facts.claims.reduce(
      (sum, claim) =>
        sum === null || claim.financial.unresolvedCents === null
          ? null
          : sum + claim.financial.unresolvedCents,
      0 as number | null,
    ),
    providerAdjustments: facts.detail.providerAdjustments.map((adjustment) => ({
      sourceDigest: facts.stage.original835Digest,
      providerIdentifierMasked: adjustment.providerIdentifierMasked,
      fiscalPeriod: adjustment.fiscalPeriod,
      segmentPosition: adjustment.segmentPosition,
      occurrence: adjustment.occurrence,
      reason: adjustment.reason,
      reference: adjustment.reference,
      amountCents: adjustment.amount === null ? null : decimalDollarsToCents(adjustment.amount),
      classification: adjustment.classification,
      historicalReference: "not_verified",
      policy: { status: "not_configured", version: null },
      action: "none",
    })),
    claims: facts.claims.map((claim) => ({
      claimIndex: claim.claimIndex,
      billingModule: claim.billingModule,
      patientControlNumber: claim.patientControlNumber,
      payerIcn: claim.payerIcn,
      claimId: claim.claimId,
      payerId: claim.payerId,
      submissionId: claim.submissionId,
      evidenceId: claim.evidenceId,
      evidenceVersion: claim.evidenceVersion,
      matching: claim.matching,
      billedCents: claim.billedCents,
      paidCents: claim.paidCents,
      patientResponsibilityCents: claim.financial.patientResponsibilityCents,
      adjustments: claim.financial.adjustments,
      unresolvedCents: claim.financial.unresolvedCents,
      financialStatus: claim.financial.status,
      duplicate: claim.duplicate,
      eligible: claim.eligible,
      blockers: claim.blockers,
      effect:
        claim.paidCents === null
          ? null
          : { kind: "claim_payment", amountCents: claim.paidCents, allocation: "claim_level" },
    })),
    blockers: facts.blockers,
    accountingRule: "m25-claimmd-fully-paid-or-oa-review-partial-no-provider-adjustment-policy-v5",
  });
  const remittanceLinesInPlanOrder = async (
    tx: M25Tx,
    organizationId: string,
    planId: string,
    adviceId: string,
  ): Promise<string[]> => {
    const [storedPlan] = await tx
      .select({ plan: schema.claimMdEraPostingPlan.plan })
      .from(schema.claimMdEraPostingPlan)
      .where(
        and(
          eq(schema.claimMdEraPostingPlan.id, planId),
          eq(schema.claimMdEraPostingPlan.organizationId, organizationId),
        ),
      )
      .limit(1);
    const lines = await tx
      .select({ id: schema.remittanceLine.id, claimId: schema.remittanceLine.claimId })
      .from(schema.remittanceLine)
      .where(eq(schema.remittanceLine.remittanceAdviceId, adviceId));
    const idsByClaim = new Map(lines.map((line) => [line.claimId, line.id]));
    const document = storedPlan && record(storedPlan.plan) ? storedPlan.plan : null;
    const batchClaims = document ? array(document.claims).filter(record) : [];
    const claims = batchClaims.length
      ? batchClaims.map((claim) => str(claim.claimId))
      : document && str(document.claimId)
        ? [str(document.claimId)]
        : [];
    const ordered = claims.map((claimId) => (claimId ? idsByClaim.get(claimId) : undefined));
    return ordered.length === lines.length && ordered.every((lineId): lineId is string => !!lineId)
      ? ordered
      : lines.map((line) => line.id).sort();
  };
  const service: ClaimMdEraReviewService = {
    async list(actor, filters, rawCursor, requestedLimit) {
      const decodedCursor = decodeKeysetCursor(actor.organizationId, rawCursor, "instant");
      const cursor = decodedCursor ? { createdAt: decodedCursor.a, id: decodedCursor.id } : null;
      if (
        rawCursor &&
        (!cursor ||
          !Number.isFinite(new Date(cursor.createdAt).getTime()) ||
          !/^[0-9a-f-]{36}$/i.test(cursor.id))
      )
        throw new ValidationError(
          "The ERA review cursor is invalid; restart the filtered search.",
          [],
        );
      const payer = filters.payer?.trim().toLocaleLowerCase("en-US") ?? "";
      if (
        payer.length > 100 ||
        [...payer].some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        )
      )
        throw new ValidationError("Payer search must be 100 characters or fewer.", []);
      const from = filters.fromDate ? reviewDateStart(filters.fromDate) : null;
      const to = filters.toDate ? reviewDateStart(filters.toDate) : null;
      if ((filters.fromDate && !from) || (filters.toDate && !to) || (from && to && from > to))
        throw new ValidationError("The ERA review date range is invalid.", []);
      const limit = Math.max(1, Math.min(PAGE_MAX, Math.floor(requestedLimit)));
      const filterConditions = [
        eq(STAGE.organizationId, actor.organizationId),
        providerEntityScopeCondition(
          STAGE.providerEntityId,
          actor.providerEntityScope,
          filters.providerEntityId,
        ),
        filters.locationId ? eq(STAGE.locationId, filters.locationId) : undefined,
        filters.state ? eq(STAGE.state, filters.state) : undefined,
        from ? gte(STAGE.createdAt, from) : undefined,
        to ? lt(STAGE.createdAt, new Date(to.getTime() + 86_400_000)) : undefined,
      ];
      const keysetCondition = (key: { createdAt: string; id: string } | null) =>
        key
          ? or(
              lt(STAGE.createdAt, new Date(key.createdAt)),
              and(eq(STAGE.createdAt, new Date(key.createdAt)), lt(STAGE.id, key.id)),
            )
          : undefined;
      const matched: { item: ClaimMdEraReviewSummary; key: { createdAt: string; id: string } }[] =
        [];
      let scanKey = cursor;
      let nextCursor: string | null = null;
      let remainingExists = false;
      let searchWindowLimited = false;
      const scanBudget = payer ? 500 : limit + 1;
      let scanned = 0;
      while (matched.length <= limit && scanned < scanBudget) {
        const batchLimit = Math.min(payer ? 100 : limit + 1, scanBudget - scanned);
        const rows = (await withOrgContext(db, actor, (tx) =>
          tx
            .select()
            .from(STAGE)
            .where(and(...filterConditions, keysetCondition(scanKey)))
            .orderBy(desc(STAGE.createdAt), desc(STAGE.id))
            .limit(batchLimit),
        )) as StoredStage[];
        if (!rows.length) break;
        scanned += rows.length;
        for (const row of rows) {
          const summary = projectClaimMdEraReviewSummary(row, cipher);
          if (
            !payer ||
            `${summary.payer.name ?? ""} ${summary.payer.identifier ?? ""}`
              .toLocaleLowerCase("en-US")
              .includes(payer)
          )
            matched.push({ item: summary, key: { createdAt: asIso(row.createdAt), id: row.id } });
          scanKey = { createdAt: asIso(row.createdAt), id: row.id };
          if (matched.length > limit) break;
        }
        if (matched.length > limit) {
          const lastReturned = matched[limit - 1];
          if (lastReturned) scanKey = lastReturned.key;
          remainingExists = true;
          break;
        }
        if (rows.length < batchLimit) break;
        if (scanned >= scanBudget) {
          const [next] = await withOrgContext(db, actor, (tx) =>
            tx
              .select({ id: STAGE.id })
              .from(STAGE)
              .where(and(...filterConditions, keysetCondition(scanKey)))
              .limit(1),
          );
          remainingExists = Boolean(next);
          searchWindowLimited = Boolean(payer && remainingExists);
          break;
        }
        if (!payer) break;
      }
      if (remainingExists && scanKey)
        nextCursor = encodeCursor(actor.organizationId, {
          a: scanKey.createdAt,
          id: scanKey.id,
        });
      return {
        items: matched.slice(0, limit).map(({ item }) => item),
        nextCursor,
        searchWindowLimited,
      };
    },
    async get(actor, id) {
      const [row] = await withOrgContext(db, actor, (tx) =>
        tx
          .select()
          .from(STAGE)
          .where(
            and(
              eq(STAGE.organizationId, actor.organizationId),
              eq(STAGE.id, id),
              providerEntityScopeCondition(STAGE.providerEntityId, actor.providerEntityScope),
            ),
          )
          .limit(1),
      );
      if (!row) return null;
      const stored = row as StoredStage;
      const item = projectClaimMdEraReviewItem(stored, cipher);
      let history: ClaimMdEraReviewHistory = { availability: "unavailable", events: [] };
      if (historyReader) {
        try {
          history = await historyReader.tenantStageHistory(historyReference(stored));
        } catch {
          // History is an optional projection. A central-store outage must not make an already
          // authorized tenant stage unreadable, and safe history failures reveal no source data.
          history = { availability: "unavailable", events: [] };
        }
      }
      return { ...item, history };
    },
    async matching(actor, id) {
      const detail = await this.get(actor, id);
      if (!detail) return null;
      const [stage] = await withOrgContext(db, actor, (tx) =>
        tx
          .select()
          .from(STAGE)
          .where(
            and(
              eq(STAGE.id, id),
              eq(STAGE.organizationId, actor.organizationId),
              providerEntityScopeCondition(STAGE.providerEntityId, actor.providerEntityScope),
            ),
          )
          .limit(1),
      );
      if (!stage) return null;
      const outcomes = detail.claimOutcomes;
      const claims = detail.claims.map((claim, claimIndex) => {
        const source = outcomes[claimIndex];
        const outcome = classifyEraClaimIdentity({
          outcome: source?.outcome,
          claimId: source?.claimId,
          patientControlNumber: source?.patientControlNumber,
          expectedPatientControlNumber: claim.patientControlNumber,
          transactionSetControlNumber: source?.transactionSetControlNumber,
          expectedTransactionSetControlNumber: detail.transactionSetControlNumber,
        });
        const fingerprint = matchSourceDigest(
          stage.original835Digest,
          stage.resolutionVersion,
          claimIndex,
          claim,
          source,
        );
        return {
          claimIndex,
          patientControlNumber: claim.patientControlNumber,
          payerIcn: claim.payerIcn,
          outcome,
          linkedClaimId:
            outcome === "verified" && typeof source?.claimId === "string" ? source.claimId : null,
          sourceModule: source?.module ?? null,
          serviceLines: claim.serviceLines.map((line, lineIndex) => ({
            lineIndex,
            payerLineReference: line.payerLineReference,
            outcome: line.payerLineReference
              ? ("original_line_evidence_unavailable" as const)
              : ("payer_line_reference_missing" as const),
          })),
          fingerprint,
        };
      });
      const decisions = await withOrgContext(db, actor, (tx) =>
        tx
          .select()
          .from(schema.claimMdEraMatchDecision)
          .where(
            and(
              eq(schema.claimMdEraMatchDecision.stageId, id),
              eq(schema.claimMdEraMatchDecision.organizationId, actor.organizationId),
            ),
          )
          .orderBy(
            desc(schema.claimMdEraMatchDecision.createdAt),
            desc(schema.claimMdEraMatchDecision.id),
          ),
      );
      const latest = new Map<string, (typeof decisions)[number]>();
      for (const decision of decisions) {
        const key = `${decision.transactionSetControlNumber}:${decision.claimIndex}`;
        if (!latest.has(key)) latest.set(key, decision);
      }
      const projected = claims.map(({ fingerprint, sourceModule, ...claim }) => {
        const decision = latest.get(`${detail.transactionSetControlNumber}:${claim.claimIndex}`);
        const current = decision?.sourceDigest === fingerprint ? decision : undefined;
        return {
          ...claim,
          linkedClaimId:
            current?.outcome === "confirmed" &&
            record(current.evidence) &&
            current.evidence.humanSelected === true
              ? current.claimId
              : claim.linkedClaimId,
          linkedModule:
            current?.outcome === "confirmed" &&
            record(current.evidence) &&
            current.evidence.humanSelected === true &&
            (current.evidence.billingModule === "M23" || current.evidence.billingModule === "M41")
              ? current.evidence.billingModule
              : sourceModule,
          decision:
            current?.outcome === "confirmed"
              ? record(current.evidence) && current.evidence.humanSelected === true
                ? ("human_confirmed_candidate" as const)
                : ("confirmed_identity" as const)
              : current?.outcome === "cleared"
                ? ("cleared" as const)
                : ("unreviewed" as const),
          decisionVersion: current?.decisionVersion ?? 0,
          reason: current?.reason ?? null,
          decisionAt: current?.createdAt.toISOString() ?? null,
        };
      });
      const financialReview = projectEraFinancialReview({
        stageState: detail.state,
        duplicateClassification: detail.duplicateClassification,
        reportedPayment: detail.payment.amount,
        claims: detail.claims,
        providerAdjustments: detail.providerAdjustments,
        identityOutcomes: projected.map((claim) =>
          claim.outcome === "verified" || claim.decision === "human_confirmed_candidate"
            ? "verified"
            : claim.outcome,
        ),
      });
      const financialRows = await withOrgContext(db, actor, (tx) =>
        tx
          .select()
          .from(schema.claimMdEraFinancialReviewDecision)
          .where(
            and(
              eq(schema.claimMdEraFinancialReviewDecision.stageId, id),
              eq(schema.claimMdEraFinancialReviewDecision.organizationId, actor.organizationId),
            ),
          )
          .orderBy(
            desc(schema.claimMdEraFinancialReviewDecision.createdAt),
            desc(schema.claimMdEraFinancialReviewDecision.id),
          )
          .limit(200),
      );
      const financialReviewHistory = financialRows.map((row) => ({
        itemType: row.itemType,
        itemIndex: row.itemIndex,
        decisionVersion: row.decisionVersion,
        disposition: row.disposition,
        reason: row.reason,
        occurredAt: row.createdAt.toISOString(),
        reviewerMembershipId: row.actorMembershipId,
        currentSource:
          row.sourceDigest ===
          financialReviewSourceDigest(
            stage.original835Digest,
            stage.resolutionVersion,
            row.itemType,
            row.itemIndex,
            detail,
            matchDecisionRevisionDigest(decisions),
          ),
      }));
      return {
        stageId: id,
        totalClaims: projected.length,
        verifiedSourceIdentities: projected.filter((claim) => claim.outcome === "verified").length,
        unresolvedSourceIdentities: projected.filter((claim) => claim.outcome !== "verified")
          .length,
        claims: projected,
        decisionHistory: decisions.map((decision) => ({
          claimIndex: decision.claimIndex,
          decisionVersion: decision.decisionVersion,
          decision:
            decision.outcome === "confirmed"
              ? record(decision.evidence) && decision.evidence.humanSelected === true
                ? ("human_confirmed_candidate" as const)
                : ("confirmed_identity" as const)
              : ("cleared" as const),
          reason: decision.reason,
          occurredAt: decision.createdAt.toISOString(),
          actorClassification: "authorized_reviewer" as const,
        })),
        serviceLineMatching: "not_available_without_original_line_reference",
        financialReview,
        financialReviewHistory,
        readOnlyBalance: checkEraPaymentBalance({
          claimPayments: detail.claims.map((claim) => claim.totalPayment),
          providerAdjustments: detail.providerAdjustments.map((adjustment) =>
            typeof adjustment.amount === "number" ? adjustment.amount : null,
          ),
          reportedPayment: detail.payment.amount ?? Number.NaN,
        }),
        postingAuthorized: false,
      };
    },
    async candidates(actor, id, claimIndex) {
      if (!Number.isInteger(claimIndex) || claimIndex < 0)
        throw new ValidationError("The ERA claim index is invalid.", []);
      return withOrgContext(db, actor, async (tx) => {
        const [row] = await tx
          .select()
          .from(STAGE)
          .where(
            and(
              eq(STAGE.id, id),
              eq(STAGE.organizationId, actor.organizationId),
              providerEntityScopeCondition(STAGE.providerEntityId, actor.providerEntityScope),
            ),
          )
          .limit(1);
        if (!row) return null;
        const stage = row as StoredStage;
        if (
          stage.state !== "staged" ||
          stage.possibleDuplicateAdviceId ||
          stage.safeReasonCode === "EXACT_CROSS_SOURCE_DUPLICATE"
        )
          return { candidates: [], complete: true };
        const detail = projectClaimMdEraReviewItem(stage, cipher);
        const claim = detail.claims[claimIndex];
        if (!claim?.patientControlNumber) return { candidates: [], complete: true };
        const results = await loadHistoricalCandidates(
          tx as unknown as DbClient,
          actor,
          stage,
          claim.patientControlNumber,
          claim,
        );
        return { candidates: results.slice(0, 50), complete: results.length <= 50 };
      });
    },
    async recordMatchDecision(actor, id, claimIndex, input) {
      const reason = input.reason.trim();
      if (
        !Number.isInteger(claimIndex) ||
        claimIndex < 0 ||
        reason.length < 3 ||
        reason.length > 500 ||
        !Number.isInteger(input.expectedVersion) ||
        input.expectedVersion < 0
      )
        throw new ValidationError(
          "A valid claim index, decision version and review reason are required.",
          [],
        );
      return withOrgContext(db, actor, async (tx) => {
        const [stage] = await tx
          .select()
          .from(STAGE)
          .where(
            and(
              eq(STAGE.id, id),
              eq(STAGE.organizationId, actor.organizationId),
              providerEntityScopeCondition(STAGE.providerEntityId, actor.providerEntityScope),
            ),
          )
          .limit(1)
          .for("update");
        if (!stage) throw new NotFoundError("Claim.MD staged remittance", id);
        if (
          stage.state !== "staged" ||
          stage.possibleDuplicateAdviceId ||
          stage.safeReasonCode === "EXACT_CROSS_SOURCE_DUPLICATE"
        )
          throw new ChartWardenError(
            "INVALID_STATE",
            "this staged remittance is not eligible for a matching review decision",
            409,
          );
        const detail = projectClaimMdEraReviewItem(stage as StoredStage, cipher);
        const claim = detail.claims[claimIndex];
        const source = detail.claimOutcomes[claimIndex];
        if (
          !claim ||
          !source ||
          source.patientControlNumber !== claim.patientControlNumber ||
          source.transactionSetControlNumber !== detail.transactionSetControlNumber
        )
          throw new ChartWardenError(
            "MATCH_SOURCE_INVALID",
            "the remittance claim identity evidence is unavailable",
            409,
          );
        let chosenCandidate: HistoricalMatchCandidate | undefined;
        if (input.action === "confirm_identity") {
          if (source.outcome !== "verified" || typeof source.claimId !== "string")
            throw new ChartWardenError(
              "MATCH_REQUIRES_VERIFIED_SOURCE_IDENTITY",
              "the remittance claim does not have a unique verified original submission identity",
              409,
            );
        } else if (input.action === "confirm_candidate") {
          if (!input.evidenceId)
            throw new ValidationError("Select a historical submission candidate.", []);
          const candidates = await loadHistoricalCandidates(
            tx as unknown as DbClient,
            actor,
            stage as StoredStage,
            claim.patientControlNumber ?? "",
            claim,
          );
          chosenCandidate = candidates.find(
            (candidate) => candidate.evidenceId === input.evidenceId,
          );
          if (!chosenCandidate?.selectable)
            throw new ChartWardenError(
              "MATCH_CANDIDATE_UNSUPPORTED",
              "the selected historical attempt lacks sufficient matching evidence",
              409,
            );
          if (source.outcome === "conflict")
            throw new ChartWardenError(
              "MATCH_IDENTITY_CONFLICT",
              "a known source identity conflict cannot be overridden",
              409,
            );
        }
        const sourceDigest = matchSourceDigest(
          stage.original835Digest,
          stage.resolutionVersion,
          claimIndex,
          claim,
          source,
        );
        const serializationKey = `${actor.organizationId}:${id}:${detail.transactionSetControlNumber}:${claimIndex}`;
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${serializationKey}, 25))`,
        );
        const existing = await tx
          .select({
            version: schema.claimMdEraMatchDecision.decisionVersion,
            sourceDigest: schema.claimMdEraMatchDecision.sourceDigest,
            outcome: schema.claimMdEraMatchDecision.outcome,
            reason: schema.claimMdEraMatchDecision.reason,
            actorMembershipId: schema.claimMdEraMatchDecision.actorMembershipId,
            evidence: schema.claimMdEraMatchDecision.evidence,
          })
          .from(schema.claimMdEraMatchDecision)
          .where(
            and(
              eq(schema.claimMdEraMatchDecision.stageId, id),
              eq(
                schema.claimMdEraMatchDecision.transactionSetControlNumber,
                detail.transactionSetControlNumber,
              ),
              eq(schema.claimMdEraMatchDecision.claimIndex, claimIndex),
              eq(schema.claimMdEraMatchDecision.organizationId, actor.organizationId),
            ),
          )
          .orderBy(desc(schema.claimMdEraMatchDecision.decisionVersion))
          .limit(1);
        const current = existing[0];
        const version = current?.version ?? 0;
        if (input.action === "clear" && (!current || current.outcome !== "confirmed"))
          throw new ChartWardenError(
            "MATCH_CLEAR_NOT_ALLOWED",
            "there is no confirmed reviewer association to supersede",
            409,
          );
        if (version !== input.expectedVersion) {
          const sameRequest = isIdempotentMatchDecisionRetry({
            currentVersion: current?.version ?? null,
            expectedVersion: input.expectedVersion,
            currentOutcome:
              current?.outcome === "confirmed" || current?.outcome === "cleared"
                ? current.outcome
                : null,
            requestedOutcome: input.action === "clear" ? "cleared" : "confirmed",
            currentReason: current?.reason ?? null,
            requestedReason: reason,
            currentActorMembershipId: current?.actorMembershipId ?? null,
            actorMembershipId: actor.membershipId,
            currentSourceDigest: current?.sourceDigest ?? null,
            sourceDigest,
          });
          const sameCandidate =
            input.action !== "confirm_candidate" ||
            (record(current?.evidence) && current.evidence.evidenceId === input.evidenceId);
          if (sameRequest && sameCandidate && current)
            return {
              decisionVersion: current.version,
              decision:
                current.outcome === "cleared"
                  ? ("cleared" as const)
                  : record(current.evidence) && current.evidence.humanSelected === true
                    ? ("human_confirmed_candidate" as const)
                    : ("confirmed_identity" as const),
            };
          throw new ChartWardenError(
            "VERSION_CONFLICT",
            "the matching decision changed; reload before continuing",
            409,
          );
        }
        if (current && current.sourceDigest !== sourceDigest)
          throw new ChartWardenError(
            "MATCH_SOURCE_STALE",
            "the remittance source identity changed; review the current evidence",
            409,
          );
        await tx.insert(schema.claimMdEraMatchDecision).values({
          organizationId: actor.organizationId,
          providerEntityId: stage.providerEntityId,
          stageId: stage.id,
          transactionSetControlNumber: detail.transactionSetControlNumber,
          claimIndex,
          decisionVersion: version + 1,
          outcome: input.action === "clear" ? "cleared" : "confirmed",
          claimId:
            input.action === "clear" ? null : (chosenCandidate?.claimId ?? String(source.claimId)),
          sourceDigest,
          evidence: chosenCandidate
            ? {
                sourceOutcome: source.outcome,
                humanSelected: true,
                billingModule: chosenCandidate.module,
                evidenceId: chosenCandidate.evidenceId,
                submissionId: chosenCandidate.submissionId,
                attemptKey: chosenCandidate.attemptKey,
                accountReference: chosenCandidate.accountReference,
                usage: chosenCandidate.usage,
                supportingEvidence: chosenCandidate.supportingEvidence,
              }
            : { sourceOutcome: source.outcome, billingModule: source.module },
          reason,
          actorMembershipId: actor.membershipId,
        });
        return {
          decisionVersion: version + 1,
          decision:
            input.action === "clear"
              ? "cleared"
              : chosenCandidate
                ? "human_confirmed_candidate"
                : "confirmed_identity",
        };
      });
    },
    async recordFinancialReviewDecision(actor, id, input) {
      const reason = input.reason.trim();
      const idempotencyKey = input.idempotencyKey.trim();
      if (
        reason.length < 3 ||
        reason.length > 1000 ||
        idempotencyKey.length < 8 ||
        idempotencyKey.length > 200 ||
        !Number.isInteger(input.expectedVersion) ||
        input.expectedVersion < 0 ||
        !Number.isInteger(input.itemIndex) ||
        (input.itemType === "era" ? input.itemIndex !== -1 : input.itemIndex < 0)
      ) {
        throw new ValidationError(
          "A valid review item, version, idempotency key and reason are required.",
          [],
        );
      }
      return withOrgContext(db, actor, async (tx) => {
        const [stage] = await tx
          .select()
          .from(STAGE)
          .where(
            and(
              eq(STAGE.id, id),
              eq(STAGE.organizationId, actor.organizationId),
              providerEntityScopeCondition(STAGE.providerEntityId, actor.providerEntityScope),
            ),
          )
          .limit(1)
          .for("update");
        if (!stage) throw new NotFoundError("Claim.MD staged remittance", id);
        const detail = projectClaimMdEraReviewItem(stage as StoredStage, cipher);
        if (input.itemType === "claim" && !detail.claims[input.itemIndex])
          throw new ValidationError("The selected ERA claim does not exist.", []);
        const matchingRows = await tx
          .select({
            transactionSetControlNumber: schema.claimMdEraMatchDecision.transactionSetControlNumber,
            claimIndex: schema.claimMdEraMatchDecision.claimIndex,
            decisionVersion: schema.claimMdEraMatchDecision.decisionVersion,
            sourceDigest: schema.claimMdEraMatchDecision.sourceDigest,
            outcome: schema.claimMdEraMatchDecision.outcome,
            claimId: schema.claimMdEraMatchDecision.claimId,
            evidence: schema.claimMdEraMatchDecision.evidence,
          })
          .from(schema.claimMdEraMatchDecision)
          .where(
            and(
              eq(schema.claimMdEraMatchDecision.stageId, id),
              eq(schema.claimMdEraMatchDecision.organizationId, actor.organizationId),
            ),
          )
          .orderBy(
            desc(schema.claimMdEraMatchDecision.createdAt),
            desc(schema.claimMdEraMatchDecision.id),
          );
        const source = financialReviewSourceDigest(
          stage.original835Digest,
          stage.resolutionVersion,
          input.itemType,
          input.itemIndex,
          detail,
          matchDecisionRevisionDigest(matchingRows),
        );
        const idempotencyKeyHash = createHash("sha256").update(idempotencyKey).digest("hex");
        const serializationKey = `${actor.organizationId}:financial-review-idempotency:${idempotencyKeyHash}`;
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${serializationKey}, 33))`,
        );
        const duplicate = await tx
          .select()
          .from(schema.claimMdEraFinancialReviewDecision)
          .where(
            and(
              eq(schema.claimMdEraFinancialReviewDecision.organizationId, actor.organizationId),
              eq(schema.claimMdEraFinancialReviewDecision.idempotencyKeyHash, idempotencyKeyHash),
            ),
          )
          .limit(1);
        if (duplicate[0]) {
          const prior = duplicate[0];
          if (
            prior.stageId === id &&
            prior.itemType === input.itemType &&
            prior.itemIndex === input.itemIndex &&
            prior.disposition === input.disposition &&
            prior.reason === reason &&
            prior.actorMembershipId === actor.membershipId &&
            prior.sourceDigest === source &&
            prior.decisionVersion === input.expectedVersion + 1
          ) {
            return {
              id: prior.id,
              itemType: prior.itemType,
              itemIndex: prior.itemIndex,
              decisionVersion: prior.decisionVersion,
              disposition: prior.disposition,
            };
          }
          throw new ChartWardenError(
            "IDEMPOTENCY_CONFLICT",
            "this review action identifier was already used for a different decision",
            409,
          );
        }
        const priorRows = await tx
          .select()
          .from(schema.claimMdEraFinancialReviewDecision)
          .where(
            and(
              eq(schema.claimMdEraFinancialReviewDecision.stageId, id),
              eq(schema.claimMdEraFinancialReviewDecision.organizationId, actor.organizationId),
              eq(schema.claimMdEraFinancialReviewDecision.itemType, input.itemType),
              eq(schema.claimMdEraFinancialReviewDecision.itemIndex, input.itemIndex),
            ),
          )
          .orderBy(desc(schema.claimMdEraFinancialReviewDecision.decisionVersion))
          .limit(1);
        const current = priorRows[0];
        const version = current?.decisionVersion ?? 0;
        if (version !== input.expectedVersion)
          throw new ChartWardenError(
            "VERSION_CONFLICT",
            "the financial review changed; reload before recording a decision",
            409,
          );
        if (input.disposition === "completed") {
          if (
            input.itemType !== "era" ||
            !detail.reconciliationEligible ||
            detail.duplicateClassification !== "none"
          )
            throw new ChartWardenError(
              "FINANCIAL_REVIEW_BLOCKED",
              "this ERA cannot be marked reviewed because its staged source is held or duplicated",
              409,
            );
          const latestMatches = new Map<string, (typeof matchingRows)[number]>();
          for (const decision of matchingRows) {
            const key = `${decision.transactionSetControlNumber}:${decision.claimIndex}`;
            if (!latestMatches.has(key)) latestMatches.set(key, decision);
          }
          const financialIdentities = detail.claims.map((claim, claimIndex) => {
            const sourceIdentity = detail.claimOutcomes[claimIndex];
            const classified = classifyEraClaimIdentity({
              outcome: sourceIdentity?.outcome,
              claimId: sourceIdentity?.claimId,
              patientControlNumber: sourceIdentity?.patientControlNumber,
              expectedPatientControlNumber: claim.patientControlNumber,
              transactionSetControlNumber: sourceIdentity?.transactionSetControlNumber,
              expectedTransactionSetControlNumber: detail.transactionSetControlNumber,
            });
            const decision = latestMatches.get(
              `${detail.transactionSetControlNumber}:${claimIndex}`,
            );
            const digest = matchSourceDigest(
              stage.original835Digest,
              stage.resolutionVersion,
              claimIndex,
              claim,
              sourceIdentity,
            );
            const manuallyConfirmed =
              decision?.outcome === "confirmed" &&
              decision.sourceDigest === digest &&
              record(decision.evidence) &&
              decision.evidence.humanSelected === true;
            return classified === "conflict"
              ? "conflict"
              : manuallyConfirmed
                ? "verified"
                : classified;
          });
          const review = projectEraFinancialReview({
            stageState: detail.state,
            duplicateClassification: detail.duplicateClassification,
            reportedPayment: detail.payment.amount,
            claims: detail.claims,
            providerAdjustments: detail.providerAdjustments,
            identityOutcomes: financialIdentities,
          });
          if (!review.canCompleteNonpostingReview)
            throw new ChartWardenError(
              "FINANCIAL_REVIEW_BLOCKED",
              "resolve blocking financial review exceptions before completing this nonposting review",
              409,
            );
        }
        if (
          input.disposition === "reopened" &&
          current?.disposition !== "completed" &&
          current?.disposition !== "reviewed"
        )
          throw new ChartWardenError(
            "FINANCIAL_REVIEW_TRANSITION_INVALID",
            "only a completed or reviewed item can be reopened",
            409,
          );
        const [inserted] = await tx
          .insert(schema.claimMdEraFinancialReviewDecision)
          .values({
            organizationId: actor.organizationId,
            providerEntityId: stage.providerEntityId,
            stageId: id,
            itemType: input.itemType,
            itemIndex: input.itemIndex,
            decisionVersion: version + 1,
            disposition: input.disposition,
            sourceDigest: source,
            idempotencyKeyHash,
            reason,
            actorMembershipId: actor.membershipId,
          })
          .returning({ id: schema.claimMdEraFinancialReviewDecision.id });
        return {
          id: inserted!.id,
          itemType: input.itemType,
          itemIndex: input.itemIndex,
          decisionVersion: version + 1,
          disposition: input.disposition,
        };
      });
    },
    async postingPlan(actor, id) {
      return withOrgContext(db, actor, async (tx) => {
        const [stage] = await tx
          .select()
          .from(STAGE)
          .where(
            and(
              eq(STAGE.id, id),
              eq(STAGE.organizationId, actor.organizationId),
              providerEntityScopeCondition(STAGE.providerEntityId, actor.providerEntityScope),
            ),
          )
          .limit(1);
        if (!stage) throw new NotFoundError("Claim.MD staged remittance", id);
        const facts = await derivePostingFacts(tx as unknown as M25Tx, actor, stage as StoredStage);
        const planDocument = postingPlanDocument(
          facts,
          id,
          actor.organizationId,
          stage.providerEntityId,
        );
        const planDigest = createHash("sha256")
          .update(JSON.stringify(planDocument), "utf8")
          .digest("hex");
        await tx
          .insert(schema.claimMdEraPostingPlan)
          .values({
            organizationId: actor.organizationId,
            providerEntityId: stage.providerEntityId,
            stageId: id,
            planDigest,
            plan: planDocument,
            createdByMembershipId: actor.membershipId,
          })
          .onConflictDoNothing();
        const [stored] = await tx
          .select()
          .from(schema.claimMdEraPostingPlan)
          .where(
            and(
              eq(schema.claimMdEraPostingPlan.stageId, id),
              eq(schema.claimMdEraPostingPlan.planDigest, planDigest),
              eq(schema.claimMdEraPostingPlan.organizationId, actor.organizationId),
            ),
          )
          .limit(1);
        if (!stored)
          throw new ChartWardenError(
            "POSTING_PLAN_PERSISTENCE_FAILED",
            "the posting plan could not be saved",
            500,
          );
        const events = await tx
          .select()
          .from(schema.claimMdEraPostingEvent)
          .where(
            and(
              eq(schema.claimMdEraPostingEvent.planId, stored.id),
              eq(schema.claimMdEraPostingEvent.organizationId, actor.organizationId),
            ),
          )
          .orderBy(desc(schema.claimMdEraPostingEvent.createdAt));
        const posted = events.find((event) => event.eventType === "posted");
        const approved = events.some((event) => event.eventType === "approved");
        return {
          planId: stored.id,
          planDigest,
          stageId: id,
          providerEntityId: stage.providerEntityId,
          payer: facts.detail.payer.name,
          paymentCents: facts.paymentCents,
          billedCents: planDocument.billedCents,
          unresolvedCents: planDocument.unresolvedCents,
          providerAdjustments: planDocument.providerAdjustments,
          claims: facts.claims.map((claim) => ({
            claimIndex: claim.claimIndex,
            billingModule: claim.billingModule,
            patientControlNumber: claim.patientControlNumber,
            payerIcn: claim.payerIcn,
            claimId: claim.claimId,
            payerId: claim.payerId,
            submissionId: claim.submissionId,
            evidenceId: claim.evidenceId,
            evidenceVersion: claim.evidenceVersion,
            matching: claim.matching,
            billedCents: claim.billedCents,
            paidCents: claim.paidCents,
            patientResponsibilityCents: claim.financial.patientResponsibilityCents,
            adjustments: claim.financial.adjustments,
            unresolvedCents: claim.financial.unresolvedCents,
            financialStatus: claim.financial.status,
            duplicate: claim.duplicate,
            eligible: claim.eligible,
            blockers: claim.blockers,
          })),
          claimId: facts.claimId,
          eligible: facts.blockers.length === 0,
          status: posted
            ? ("already_posted" as const)
            : facts.blockers.length
              ? ("blocked" as const)
              : ("eligible" as const),
          blockers: facts.blockers,
          featureEnabled: controlledPosting?.enabled === true,
          approval: posted
            ? ("posted" as const)
            : approved
              ? ("approved" as const)
              : ("not_approved" as const),
          createdAt: stored.createdAt.toISOString(),
        };
      });
    },
    async approvePostingPlan(actor, id, input) {
      const reason = input.reason.trim();
      if (
        reason.length < 3 ||
        reason.length > 500 ||
        input.idempotencyKey.length < 8 ||
        input.idempotencyKey.length > 128
      )
        throw new ValidationError("A reason and valid idempotency key are required.", []);
      const current = await service.postingPlan(actor as M25WriteActor, id);
      if (
        current.planId !== input.planId ||
        current.planDigest !== input.planDigest ||
        !current.eligible
      )
        throw new ChartWardenError(
          "POSTING_PLAN_STALE_OR_BLOCKED",
          "refresh the plan and resolve its blockers before approval",
          409,
        );
      return withOrgContext(db, actor, async (tx) => {
        const [stage] = await tx
          .select()
          .from(STAGE)
          .where(
            and(
              eq(STAGE.id, id),
              eq(STAGE.organizationId, actor.organizationId),
              providerEntityScopeCondition(STAGE.providerEntityId, actor.providerEntityScope),
            ),
          )
          .limit(1)
          .for("update");
        if (!stage) throw new NotFoundError("Claim.MD staged remittance", id);
        const facts = await derivePostingFacts(tx as unknown as M25Tx, actor, stage as StoredStage);
        const digest = createHash("sha256")
          .update(
            JSON.stringify(
              postingPlanDocument(facts, id, actor.organizationId, stage.providerEntityId),
            ),
            "utf8",
          )
          .digest("hex");
        if (digest !== input.planDigest || facts.blockers.length)
          throw new ChartWardenError(
            "POSTING_PLAN_STALE_OR_BLOCKED",
            "the source or review changed; refresh and review the plan again",
            409,
          );
        const [plan] = await tx
          .select()
          .from(schema.claimMdEraPostingPlan)
          .where(
            and(
              eq(schema.claimMdEraPostingPlan.id, input.planId),
              eq(schema.claimMdEraPostingPlan.stageId, id),
              eq(schema.claimMdEraPostingPlan.organizationId, actor.organizationId),
              eq(schema.claimMdEraPostingPlan.planDigest, digest),
            ),
          )
          .limit(1);
        if (!plan) throw new NotFoundError("Claim.MD posting plan", input.planId);
        if (plan.createdByMembershipId === actor.membershipId)
          throw new ChartWardenError(
            "POSTING_SEPARATION_OF_DUTIES",
            "the plan creator cannot approve the same posting plan",
            403,
          );
        const idemHash = createHash("sha256").update(input.idempotencyKey).digest("hex");
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${actor.organizationId}:posting-approval:${idemHash}`}, 44))`,
        );
        const prior = await tx
          .select()
          .from(schema.claimMdEraPostingEvent)
          .where(
            and(
              eq(schema.claimMdEraPostingEvent.organizationId, actor.organizationId),
              eq(schema.claimMdEraPostingEvent.idempotencyKeyHash, idemHash),
            ),
          )
          .limit(1);
        if (prior[0]) {
          if (
            prior[0].planId === plan.id &&
            prior[0].eventType === "approved" &&
            prior[0].actorMembershipId === actor.membershipId &&
            prior[0].planDigest === digest
          )
            return { planId: plan.id, outcome: "already_approved" as const };
          throw new ChartWardenError(
            "IDEMPOTENCY_CONFLICT",
            "this idempotency key was used for another action",
            409,
          );
        }
        const existing = await tx
          .select()
          .from(schema.claimMdEraPostingEvent)
          .where(
            and(
              eq(schema.claimMdEraPostingEvent.planId, plan.id),
              eq(schema.claimMdEraPostingEvent.eventType, "approved"),
            ),
          )
          .limit(1);
        if (existing[0])
          throw new ChartWardenError(
            "POSTING_PLAN_ALREADY_APPROVED",
            "this exact plan already has approval",
            409,
          );
        await tx.insert(schema.claimMdEraPostingEvent).values({
          organizationId: actor.organizationId,
          providerEntityId: stage.providerEntityId,
          stageId: id,
          planId: plan.id,
          eventType: "approved",
          planDigest: digest,
          actorMembershipId: actor.membershipId,
          idempotencyKeyHash: idemHash,
          reason,
        });
        return { planId: plan.id, outcome: "approved" as const };
      });
    },
    async executePostingPlan(actor, id, input) {
      if (!controlledPosting?.enabled || !controlledPort)
        throw new ChartWardenError(
          "CLAIMMD_POSTING_DISABLED",
          "controlled Claim.MD ERA posting is disabled",
          409,
        );
      const reason = input.reason.trim();
      if (
        reason.length < 3 ||
        reason.length > 500 ||
        input.idempotencyKey.length < 8 ||
        input.idempotencyKey.length > 128
      )
        throw new ValidationError("A reason and valid idempotency key are required.", []);
      const result = await withOrgContext(db, actor, async (tx) => {
        const [stage] = await tx
          .select()
          .from(STAGE)
          .where(
            and(
              eq(STAGE.id, id),
              eq(STAGE.organizationId, actor.organizationId),
              providerEntityScopeCondition(STAGE.providerEntityId, actor.providerEntityScope),
            ),
          )
          .limit(1)
          .for("update");
        if (!stage) throw new NotFoundError("Claim.MD staged remittance", id);
        const [plan] = await tx
          .select()
          .from(schema.claimMdEraPostingPlan)
          .where(
            and(
              eq(schema.claimMdEraPostingPlan.id, input.planId),
              eq(schema.claimMdEraPostingPlan.stageId, id),
              eq(schema.claimMdEraPostingPlan.organizationId, actor.organizationId),
            ),
          )
          .limit(1);
        if (!plan || plan.planDigest !== input.planDigest)
          throw new NotFoundError("Claim.MD posting plan", input.planId);
        const events = await tx
          .select()
          .from(schema.claimMdEraPostingEvent)
          .where(
            and(
              eq(schema.claimMdEraPostingEvent.planId, plan.id),
              eq(schema.claimMdEraPostingEvent.organizationId, actor.organizationId),
            ),
          )
          .orderBy(desc(schema.claimMdEraPostingEvent.createdAt));
        const posted = events.find((event) => event.eventType === "posted");
        const paymentCents = (plan.plan as JsonRecord).paymentCents;
        if (typeof paymentCents !== "number" || !Number.isSafeInteger(paymentCents))
          throw new ChartWardenError(
            "POSTING_PLAN_INVALID",
            "the stored posting plan is invalid",
            409,
          );
        if (posted) {
          const remittanceLineIds = posted.adviceId
            ? await remittanceLinesInPlanOrder(
                tx as unknown as M25Tx,
                actor.organizationId,
                plan.id,
                posted.adviceId,
              )
            : posted.remittanceLineId
              ? [posted.remittanceLineId]
              : [];
          return {
            planId: plan.id,
            outcome: "already_posted" as const,
            adviceId: posted.adviceId,
            remittanceLineId: remittanceLineIds.length === 1 ? remittanceLineIds[0]! : null,
            remittanceLineIds,
            paymentCents,
          };
        }
        const approval = events.find(
          (event) => event.eventType === "approved" && event.planDigest === plan.planDigest,
        );
        if (!approval)
          throw new ChartWardenError(
            "POSTING_APPROVAL_REQUIRED",
            "this exact posting plan requires separate approval",
            403,
          );
        if (approval.actorMembershipId === actor.membershipId)
          throw new ChartWardenError(
            "POSTING_SEPARATION_OF_DUTIES",
            "the approver cannot execute the same posting plan",
            403,
          );
        const facts = await derivePostingFacts(tx as unknown as M25Tx, actor, stage as StoredStage);
        const currentDocument = postingPlanDocument(
          facts,
          id,
          actor.organizationId,
          stage.providerEntityId,
        );
        const currentDigest = createHash("sha256")
          .update(JSON.stringify(currentDocument), "utf8")
          .digest("hex");
        if (currentDigest !== plan.planDigest || facts.blockers.length)
          throw new ChartWardenError(
            "POSTING_PLAN_STALE_OR_BLOCKED",
            "source, matching or financial review changed after approval",
            409,
          );
        if (
          !facts.parsed ||
          !facts.payerId ||
          !facts.stage.sourceFileDigest ||
          facts.claims.some(
            (claim) => !claim.claimId || !claim.evidenceId || claim.evidenceVersion < 1,
          )
        )
          throw new ChartWardenError(
            "POSTING_SOURCE_INVALID",
            "the verified staged source is incomplete",
            409,
          );
        const parsed = facts.parsed;
        const sourceFileSha256 = facts.stage.sourceFileDigest;
        if (
          !parsed.interchangeControlNumber ||
          !parsed.transactionSetControlNumber ||
          !parsed.checkOrEftTraceNumber ||
          !sourceFileSha256 ||
          !stage.contentDigest
        )
          throw new ChartWardenError(
            "POSTING_SOURCE_INVALID",
            "the staged source lacks required payment identity",
            409,
          );
        const paymentDate = stagedPaymentDate(parsed);
        if (!paymentDate)
          throw new ChartWardenError(
            "POSTING_SOURCE_INVALID",
            "the staged source lacks a payment effective date",
            409,
          );
        // The posted advice takes its group identity from the sealed transaction set; the stage row's own
        // ISA06/ISA08/GS06 columns (what staging deduped on) must agree, or the two would drift apart.
        if (stageIdentityDiffersFromSealedSet(stage, parsed))
          throw new ChartWardenError(
            "POSTING_SOURCE_INVALID",
            "the staged source identity does not match its sealed transaction set",
            409,
          );
        const payeeIdentity = await controlledPort.validateCurrentPayeeIdentityInTransaction(
          tx as unknown as M25Tx,
          actor.organizationId,
          stage.providerEntityId,
          parsed.payee,
          parsed.payerProgram,
        );
        if (payeeIdentity.failure === "source_invalid")
          throw new ChartWardenError(
            "POSTING_SOURCE_INVALID",
            "the staged ERA contains an invalid payee identity",
            409,
          );
        if (payeeIdentity.failure === "identity_mismatch")
          throw new ChartWardenError(
            "POSTING_PAYEE_IDENTITY_MISMATCH",
            "the staged payee no longer matches the provider identity",
            409,
          );
        if (payeeIdentity.failure === "identity_unavailable" || !payeeIdentity.evidence)
          throw new ChartWardenError(
            "POSTING_PAYEE_IDENTITY_UNAVAILABLE",
            "the current provider identity could not be verified",
            409,
          );
        const [advice] = await tx
          .insert(schema.remittanceAdvice)
          .values({
            organizationId: actor.organizationId,
            providerEntityId: stage.providerEntityId,
            payerId: facts.payerId,
            payerKind: "commercial",
            ...adviceEnvelopeIdentityColumns(parsed),
            checkOrEftTraceNumber: parsed.checkOrEftTraceNumber,
            paymentMethod: parsed.paymentMethod as "eft" | "check",
            totalPaymentAmount: (paymentCents / 100).toFixed(2),
            plbTotalAmount: "0.00",
            contentDigest: stage.contentDigest,
            payeeIdentityEvidence: claimMdStagePayeeIdentityEvidence({
              organizationId: actor.organizationId,
              providerEntityId: stage.providerEntityId,
              sourceEvidence: stage.sourceEvidence,
              verifiedAt: payeeIdentity.evidence.verifiedAt,
              tinVerified: payeeIdentity.evidence.tinVerified,
            }),
            // A stage sealed before migration 1508 has only the legacy production day (see stagedPaymentDate): it is
            // recorded as the legacy `production_date` alone and never asserted to be a BPR16.
            paymentEffectiveDate:
              paymentDate.source === "payment_effective_date" ? paymentDate.day : null,
            adjudicationCutoffDate: parsed.adjudicationCutoffDate,
            functionalGroupCreationDate: parsed.functionalGroupCreationDate,
            productionDate: new Date(paymentDate.day),
            receivedAt: new Date(),
            objectKey: `claimmd-stage/${stage.id}/${sourceFileSha256}`,
            fileSha256: sourceFileSha256,
            parseStatus: "queued",
            parseSummary: {
              source: "claimmd_stage",
              stageId: stage.id,
              sourceDigest: stage.original835Digest,
              planId: plan.id,
              ...(paymentDate.source === "legacy_production_date"
                ? { paymentDateSource: paymentDate.source }
                : {}),
            },
          })
          .returning({
            id: schema.remittanceAdvice.id,
            receivedAt: schema.remittanceAdvice.receivedAt,
          });
        if (!advice)
          throw new ChartWardenError(
            "M25_ADVICE_ENVELOPE_FAILED",
            "the M25 source envelope could not be created",
            500,
          );
        const postedResult = await controlledPort.postValidatedClaimsInTransaction(
          tx as unknown as M25Tx,
          { organizationId: actor.organizationId },
          {
            adviceId: advice.id,
            sourceFileSha256,
            parsed,
            associations: facts.claims.map(
              (claim) =>
                ({
                  organizationId: actor.organizationId,
                  providerEntityId: stage.providerEntityId,
                  claimId: claim.claimId!,
                  evidenceId: claim.evidenceId!,
                  evidenceVersion: claim.evidenceVersion,
                }) satisfies M25ValidatedClaimAssociation,
            ),
          },
        );
        if (
          postedResult.outcome !== "posted" ||
          postedResult.remittanceLineIds.length !== facts.claims.length
        )
          throw new ChartWardenError(
            "M25_POSTING_NOT_COMMITTED",
            "the M25 posting core did not return a committed remittance line",
            409,
          );
        const idemHash = createHash("sha256").update(input.idempotencyKey).digest("hex");
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${actor.organizationId}:posting-execution:${idemHash}`}, 45))`,
        );
        await tx.insert(schema.claimMdEraPostingEvent).values({
          organizationId: actor.organizationId,
          providerEntityId: stage.providerEntityId,
          stageId: id,
          planId: plan.id,
          eventType: "posted",
          planDigest: plan.planDigest,
          actorMembershipId: actor.membershipId,
          idempotencyKeyHash: idemHash,
          adviceId: advice.id,
          // Migration 1397 requires a representative line reference for a posted event. The advice
          // identity owns the full batch; the API also returns every line id below.
          remittanceLineId: postedResult.remittanceLineIds[0]!,
          reason,
        });
        return {
          planId: plan.id,
          outcome: "posted" as const,
          adviceId: advice.id,
          remittanceLineId: postedResult.remittanceLineIds[0]!,
          remittanceLineIds: postedResult.remittanceLineIds,
          paymentCents,
        };
      });
      return result;
    },
    async postingHistory(actor, id) {
      const stage = await service.get(actor, id);
      if (!stage) throw new NotFoundError("Claim.MD staged remittance", id);
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select({
            eventType: schema.claimMdEraPostingEvent.eventType,
            planId: schema.claimMdEraPostingEvent.planId,
            createdAt: schema.claimMdEraPostingEvent.createdAt,
            reason: schema.claimMdEraPostingEvent.reason,
            adviceId: schema.claimMdEraPostingEvent.adviceId,
            remittanceLineId: schema.claimMdEraPostingEvent.remittanceLineId,
          })
          .from(schema.claimMdEraPostingEvent)
          .where(
            and(
              eq(schema.claimMdEraPostingEvent.stageId, id),
              eq(schema.claimMdEraPostingEvent.organizationId, actor.organizationId),
            ),
          )
          .orderBy(desc(schema.claimMdEraPostingEvent.createdAt));
        return Promise.all(
          rows.map(async (row) => {
            const remittanceLineIds = row.adviceId
              ? await remittanceLinesInPlanOrder(
                  tx as unknown as M25Tx,
                  actor.organizationId,
                  row.planId,
                  row.adviceId,
                )
              : row.remittanceLineId
                ? [row.remittanceLineId]
                : [];
            return {
              eventType: row.eventType,
              planId: row.planId,
              occurredAt: row.createdAt.toISOString(),
              reason: row.reason,
              adviceId: row.adviceId,
              remittanceLineId: remittanceLineIds.length === 1 ? remittanceLineIds[0]! : null,
              remittanceLineIds,
            };
          }),
        );
      });
    },
  };
  return service;
}

function financialReviewSourceDigest(
  originalDigest: string,
  resolutionVersion: number | null,
  itemType: "era" | "claim",
  itemIndex: number,
  detail: ClaimMdEraReviewItem,
  matchingRevision: string,
): string {
  const projection = itemType === "era" ? detail : (detail.claims[itemIndex] ?? null);
  const canonical = JSON.stringify({
    schema: "claimmd-era-fin-review-v1",
    originalDigest,
    resolutionVersion,
    itemType,
    itemIndex,
    projection,
    matchingRevision,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function matchDecisionRevisionDigest(
  decisions: readonly {
    readonly transactionSetControlNumber: string;
    readonly claimIndex: number;
    readonly decisionVersion: number;
    readonly sourceDigest: string;
    readonly outcome: string;
    readonly claimId: string | null;
    readonly evidence: unknown;
  }[],
): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        decisions.map((decision) => ({
          transactionSetControlNumber: decision.transactionSetControlNumber,
          claimIndex: decision.claimIndex,
          decisionVersion: decision.decisionVersion,
          sourceDigest: decision.sourceDigest,
          outcome: decision.outcome,
          claimId: decision.claimId,
          evidence: decision.evidence,
        })),
      ),
    )
    .digest("hex");
}

function decimalDollarsToCents(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const text = String(value);
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(cents)) return null;
  return match[1] ? -cents : cents;
}

function matchSourceDigest(
  originalDigest: string,
  resolutionVersion: number | null,
  claimIndex: number,
  claim: {
    readonly patientControlNumber: string | null;
    readonly payerIcn: string | null;
    readonly totalCharge: number | null;
    readonly totalPayment: number | null;
  },
  source: ClaimMdEraClaimOutcome | undefined,
): string {
  const canonical = JSON.stringify({
    schema: "claimmd-era-match-source-v1",
    originalDigest,
    resolutionVersion,
    claimIndex,
    patientControlNumber: claim.patientControlNumber ?? null,
    payerIcn: claim.payerIcn ?? null,
    totalCharge: claim.totalCharge ?? null,
    totalPayment: claim.totalPayment ?? null,
    outcome: source?.outcome ?? null,
    claimId: source?.claimId ?? null,
    module: source?.module ?? null,
    transactionSetControlNumber: source?.transactionSetControlNumber ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function reviewDateStart(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return date.toISOString().slice(0, 10) === value ? date : null;
}

function asIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function historyReference(row: StoredStage): ClaimMdEraHistoryStageReference {
  return {
    id: row.id,
    organizationId: row.organizationId,
    providerEntityId: row.providerEntityId,
    locationId: row.locationId,
    sourceInboxId: row.sourceInboxId,
    accountReference: row.accountReference,
    usage: row.usage,
    eraId: row.eraId,
    original835Digest: row.original835Digest,
    resolutionId: row.resolutionId,
    resolutionVersion: row.resolutionVersion,
    createdAt: row.createdAt,
    state: row.state,
    safeReasonCode: row.safeReasonCode,
  };
}
