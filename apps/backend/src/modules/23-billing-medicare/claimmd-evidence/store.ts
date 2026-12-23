import { createHash, randomUUID } from "node:crypto";
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import type {
  X12ClaimEvidence,
  X12SubmittedServiceLineEvidence,
} from "@chartwarden/x12-837-client";
import { and, eq } from "drizzle-orm";
import type { createClaimMdEvidenceCipher } from "./cipher";
import { type ClaimMdNoticeEvidencePort, createClaimMdNoticeEvidenceStore } from "./notice-store";

const E = schema.claimmdSubmissionEvidence;
const L = schema.claimmdSubmissionLineEvidence;
const R = schema.claimmdSubmissionReceiptObservations;
type Cipher = ReturnType<typeof createClaimMdEvidenceCipher>;

export interface ClaimMdEvidenceInput {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly locationId: string | null;
  readonly claimId: string;
  readonly billingModule: "M23" | "M41";
  readonly submissionId: string;
  readonly attemptKey: string;
  readonly accountReference: string;
  readonly usage: "test" | "production";
  readonly x12Claim: X12ClaimEvidence;
  readonly submittedLines?: readonly {
    readonly internalClaimLineId: string;
    readonly revenueCode: string | null;
    readonly procedureCode: string | null;
    readonly serviceFrom: string | null;
    readonly serviceTo: string | null;
    readonly units: string | null;
    readonly chargeCents: number | null;
  }[];
  readonly payloadSha256: string;
  /** Exact bytes passed to the Claim.MD adapter, sealed before any network call. */
  readonly outboundX12: string;
  readonly outboundReference: string;
  readonly reservedAt: Date;
}

export interface ClaimMdReceiptIdentifier {
  readonly field:
    | "fileid"
    | "inboundid"
    | "batchid"
    | "claimid"
    | "claimmd_id"
    | "remote_claimid"
    | "pcn"
    | "responseid"
    | "clearinghouseSubmissionId";
  readonly namespace:
    | "file"
    | "batch"
    | "claim"
    | "remote_claim"
    | "pcn"
    | "message"
    | "opaque_submission";
  readonly value: string;
}

export interface ClaimMdSubmissionEvidencePort {
  readonly accountReference: string;
  readonly usage: "test" | "production";
  lookupSubmissionIdentity?(
    organizationId: string,
    submissionId: string,
  ): Promise<{
    readonly accountReference: string;
    readonly usage: "test" | "production";
  } | null>;
  reserve(evidence: ClaimMdEvidenceInput): Promise<string>;
  readOutboundX12?(input: {
    readonly evidenceId: string;
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly claimId: string;
    readonly submissionId: string;
    readonly attemptKey: string;
    readonly accountReference: string;
    readonly usage: "test" | "production";
    readonly payloadSha256: string;
  }): Promise<string>;
  observe(input: {
    evidenceId: string;
    organizationId: string;
    accountReference: string;
    usage: "test" | "production";
    identifiers: readonly ClaimMdReceiptIdentifier[];
    source:
      | "upload_response"
      | "upload_reconciliation"
      | "attempt_store_replay"
      | "verified_status_response";
    sourceReference: string;
    observedAt: Date;
  }): Promise<void>;
}

/** Only the original account/mode may reconcile an already-dispatched Claim.MD submission. */
export function claimMdEvidenceAccountMatches(
  original: { readonly accountReference: string; readonly usage: "test" | "production" } | null,
  current: { readonly accountReference: string; readonly usage: "test" | "production" },
): boolean {
  return (
    original !== null &&
    original.accountReference === current.accountReference &&
    original.usage === current.usage
  );
}

export function createClaimMdSubmissionEvidenceStore(input: {
  db: DbClient;
  cipher: Cipher;
  accountReference: string;
  usage: "test" | "production";
}) {
  return {
    accountReference: input.accountReference,
    usage: input.usage,
    async lookupSubmissionIdentity(organizationId: string, submissionId: string) {
      return withOrgContext(input.db, { organizationId, userId: "" }, async (tx) => {
        const [row] = await tx
          .select({ accountReference: E.accountReference, usage: E.usage })
          .from(E)
          .where(
            and(
              eq(E.organizationId, organizationId),
              eq(E.billingModule, "M23"),
              eq(E.submissionId, submissionId),
            ),
          )
          .limit(1);
        return row ?? null;
      });
    },
    async reserve(evidence: ClaimMdEvidenceInput): Promise<string> {
      const digest = createHash("sha256").update(evidence.outboundX12, "utf8").digest("hex");
      if (digest !== evidence.payloadSha256)
        throw new Error("CLAIMMD_EVIDENCE_PAYLOAD_DIGEST_CONFLICT");
      const id = randomUUID();
      const sealed = await input.cipher.seal({
        evidenceId: id,
        organizationId: evidence.organizationId,
        providerEntityId: evidence.providerEntityId,
        attemptKey: evidence.attemptKey,
        tin: evidence.x12Claim.billingTin,
      });
      const payloadCiphertext = await input.cipher.sealPayload({
        evidenceId: id,
        organizationId: evidence.organizationId,
        providerEntityId: evidence.providerEntityId,
        attemptKey: evidence.attemptKey,
        payload: evidence.outboundX12,
      });
      return withOrgContext(
        input.db,
        { organizationId: evidence.organizationId, userId: "" },
        async (tx) => {
          const persistSubmittedLines = async (evidenceId: string) => {
            if (evidence.submittedLines === undefined) return;
            if (evidence.submittedLines.length !== evidence.x12Claim.serviceLines.length)
              throw new Error("CLAIMMD_LINE_EVIDENCE_COUNT_CONFLICT");
            const values = evidence.submittedLines.map((line, index) => {
              const sent: X12SubmittedServiceLineEvidence | undefined =
                evidence.x12Claim.serviceLines[index];
              if (
                !sent ||
                sent.position !== index + 1 ||
                sent.revenueCode !== line.revenueCode ||
                sent.procedureCode !== line.procedureCode ||
                sent.serviceFrom !== line.serviceFrom ||
                sent.serviceTo !== line.serviceTo ||
                sent.units !== line.units ||
                sent.chargeCents !== line.chargeCents
              )
                throw new Error("CLAIMMD_LINE_EVIDENCE_PAYLOAD_CONFLICT");
              return {
                evidenceId,
                organizationId: evidence.organizationId,
                providerEntityId: evidence.providerEntityId,
                claimId: evidence.claimId,
                submissionId: evidence.submissionId,
                attemptKey: evidence.attemptKey,
                internalClaimLineId: line.internalClaimLineId,
                linePosition: sent.position,
                lineItemControlNumber: sent.lineItemControlNumber,
                revenueCode: sent.revenueCode,
                procedureCode: sent.procedureCode,
                serviceFrom: sent.serviceFrom,
                serviceTo: sent.serviceTo,
                units: sent.units,
                chargeCents: sent.chargeCents,
                payloadSha256: evidence.payloadSha256,
                accountReference: evidence.accountReference,
                usage: evidence.usage,
              };
            });
            if (values.length) await tx.insert(L).values(values).onConflictDoNothing();
            const stored = await tx
              .select()
              .from(L)
              .where(eq(L.evidenceId, evidenceId))
              .orderBy(L.linePosition);
            if (
              stored.length !== values.length ||
              stored.some((row, index) => {
                const expected = values[index];
                return (
                  !expected ||
                  row.internalClaimLineId !== expected.internalClaimLineId ||
                  row.linePosition !== expected.linePosition ||
                  row.lineItemControlNumber !== expected.lineItemControlNumber ||
                  row.payloadSha256 !== expected.payloadSha256 ||
                  row.chargeCents !== expected.chargeCents
                );
              })
            )
              throw new Error("CLAIMMD_LINE_EVIDENCE_IMMUTABILITY_CONFLICT");
          };
          const inserted = await tx
            .insert(E)
            .values({
              id,
              organizationId: evidence.organizationId,
              providerEntityId: evidence.providerEntityId,
              locationId: evidence.locationId,
              claimId: evidence.claimId,
              billingModule: evidence.billingModule,
              submissionId: evidence.submissionId,
              attemptKey: evidence.attemptKey,
              vendor: "claimmd",
              accountReference: evidence.accountReference,
              usage: evidence.usage,
              billingNpi: evidence.x12Claim.billingNpi,
              billingTinCiphertext: sealed,
              payerId: evidence.x12Claim.payerId,
              claimType: evidence.x12Claim.claimType,
              pcn: evidence.x12Claim.pcn,
              isa13: evidence.x12Claim.isa13,
              gs06: evidence.x12Claim.gs06,
              st02: evidence.x12Claim.st02,
              serviceFrom: evidence.x12Claim.serviceFrom,
              serviceTo: evidence.x12Claim.serviceTo,
              payloadSha256: evidence.payloadSha256,
              payloadCiphertext,
              payloadFormat: "x12",
              outboundReference: evidence.outboundReference,
              reservedAt: evidence.reservedAt,
            })
            .onConflictDoNothing()
            .returning({ id: E.id });
          if (inserted[0]) {
            await persistSubmittedLines(id);
            return id;
          }
          const [existing] = await tx
            .select()
            .from(E)
            .where(
              and(
                eq(E.organizationId, evidence.organizationId),
                eq(E.billingModule, evidence.billingModule),
                eq(E.attemptKey, evidence.attemptKey),
              ),
            )
            .limit(1);
          if (!existing) throw new Error("CLAIMMD_EVIDENCE_RESERVATION_FAILED");
          const oldTin = await input.cipher.open({
            evidenceId: existing.id,
            organizationId: existing.organizationId,
            providerEntityId: existing.providerEntityId,
            attemptKey: existing.attemptKey,
            sealed: existing.billingTinCiphertext,
          });
          const oldPayload = existing.payloadCiphertext
            ? await input.cipher.openPayload({
                evidenceId: existing.id,
                organizationId: existing.organizationId,
                providerEntityId: existing.providerEntityId,
                attemptKey: existing.attemptKey,
                sealed: existing.payloadCiphertext,
              })
            : null;
          if (
            existing.payloadSha256 !== evidence.payloadSha256 ||
            existing.claimId !== evidence.claimId ||
            existing.providerEntityId !== evidence.providerEntityId ||
            existing.accountReference !== evidence.accountReference ||
            existing.usage !== evidence.usage ||
            existing.billingNpi !== evidence.x12Claim.billingNpi ||
            existing.payerId !== evidence.x12Claim.payerId ||
            existing.pcn !== evidence.x12Claim.pcn ||
            oldTin !== evidence.x12Claim.billingTin ||
            oldPayload !== evidence.outboundX12
          )
            throw new Error("CLAIMMD_EVIDENCE_CONFLICT");
          await persistSubmittedLines(existing.id);
          return existing.id;
        },
      );
    },
    async readOutboundX12(expected: {
      evidenceId: string;
      organizationId: string;
      providerEntityId: string;
      claimId: string;
      submissionId: string;
      attemptKey: string;
      accountReference: string;
      usage: "test" | "production";
      payloadSha256: string;
    }): Promise<string> {
      return withOrgContext(
        input.db,
        { organizationId: expected.organizationId, userId: "" },
        async (tx) => {
          const [row] = await tx
            .select()
            .from(E)
            .where(
              and(
                eq(E.id, expected.evidenceId),
                eq(E.organizationId, expected.organizationId),
                eq(E.billingModule, "M23"),
                eq(E.providerEntityId, expected.providerEntityId),
                eq(E.claimId, expected.claimId),
                eq(E.submissionId, expected.submissionId),
                eq(E.attemptKey, expected.attemptKey),
                eq(E.accountReference, expected.accountReference),
                eq(E.usage, expected.usage),
                eq(E.payloadSha256, expected.payloadSha256),
              ),
            )
            .limit(1);
          if (!row?.payloadCiphertext)
            throw new Error("CLAIMMD_PROTECTED_OUTBOUND_ARTIFACT_NOT_FOUND");
          const payload = await input.cipher.openPayload({
            evidenceId: row.id,
            organizationId: row.organizationId,
            providerEntityId: row.providerEntityId,
            attemptKey: row.attemptKey,
            sealed: row.payloadCiphertext,
          });
          const digest = createHash("sha256").update(payload, "utf8").digest("hex");
          if (digest !== row.payloadSha256)
            throw new Error("CLAIMMD_PROTECTED_OUTBOUND_ARTIFACT_DIGEST_INVALID");
          return payload;
        },
      );
    },
    async observe(inputValue: {
      evidenceId: string;
      organizationId: string;
      accountReference: string;
      usage: "test" | "production";
      identifiers: readonly ClaimMdReceiptIdentifier[];
      source:
        | "upload_response"
        | "upload_reconciliation"
        | "attempt_store_replay"
        | "verified_status_response";
      sourceReference: string;
      observedAt: Date;
    }): Promise<void> {
      await withOrgContext(
        input.db,
        { organizationId: inputValue.organizationId, userId: "" },
        async (tx) => {
          for (const identifier of inputValue.identifiers) {
            await tx
              .insert(R)
              .values({
                evidenceId: inputValue.evidenceId,
                organizationId: inputValue.organizationId,
                accountReference: inputValue.accountReference,
                usage: inputValue.usage,
                vendor: "claimmd",
                sourceField: identifier.field,
                identifierNamespace: identifier.namespace,
                externalValue: identifier.value,
                observationSource: inputValue.source,
                sourceReference: inputValue.sourceReference,
                observedAt: inputValue.observedAt,
              })
              .onConflictDoNothing();
          }
        },
      );
    },
  };
}

/**
 * The account reference a tenant's OWN sealed Claim.MD account files its evidence under (owner decision 2026-11-08: per-tenant
 * evidence). Never the platform account's CLAIMMD_ACCOUNT_REFERENCE, so the platform capture, identity resolver and ack
 * dispatcher (all keyed on the platform reference) never match a tenant account's rows. ponytail: one reference per tenant, not
 * per Claim.MD account; a tenant that moves to another Claim.MD account keeps it (its rows stay org-scoped either way).
 */
export const tenantClaimMdAccountReference = (organizationId: string): string =>
  `tenant:${organizationId.toLowerCase()}`;

/** Evidence stores for a tenant's own Claim.MD account, made per send for that organization and its account mode. */
export interface TenantClaimMdEvidence {
  submission(organizationId: string, usage: "test" | "production"): ClaimMdSubmissionEvidencePort;
  notice(organizationId: string, usage: "test" | "production"): ClaimMdNoticeEvidencePort;
}

export function createTenantClaimMdEvidence(input: {
  db: DbClient;
  cipher: Cipher;
}): TenantClaimMdEvidence {
  const of = (organizationId: string, usage: "test" | "production") => ({
    ...input,
    accountReference: tenantClaimMdAccountReference(organizationId),
    usage,
  });
  return {
    submission: (organizationId, usage) =>
      createClaimMdSubmissionEvidenceStore(of(organizationId, usage)),
    notice: (organizationId, usage) => createClaimMdNoticeEvidenceStore(of(organizationId, usage)),
  };
}

/**
 * The evidence stores one send uses: a tenant's own Claim.MD account (`account: "tenant"`) gets ITS stores, or none (the send then
 * fails closed); the platform account keeps the platform's stores, exactly as before. A tenant send never borrows the platform's.
 */
export function claimMdEvidenceFor(
  deps: {
    readonly binding: { readonly account?: "tenant" };
    readonly claimMdEvidence?: ClaimMdSubmissionEvidencePort;
    readonly claimMdNoticeEvidence?: ClaimMdNoticeEvidencePort;
    readonly tenantClaimMdEvidence?: TenantClaimMdEvidence;
  },
  organizationId: string,
  usage: "test" | "production",
): {
  readonly submission?: ClaimMdSubmissionEvidencePort;
  readonly notice?: ClaimMdNoticeEvidencePort;
} {
  if (deps.binding.account !== "tenant")
    return {
      ...(deps.claimMdEvidence ? { submission: deps.claimMdEvidence } : {}),
      ...(deps.claimMdNoticeEvidence ? { notice: deps.claimMdNoticeEvidence } : {}),
    };
  const tenant = deps.tenantClaimMdEvidence;
  return tenant
    ? {
        submission: tenant.submission(organizationId, usage),
        notice: tenant.notice(organizationId, usage),
      }
    : {};
}
