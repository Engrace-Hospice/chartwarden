// apps/backend/src/modules/23-billing-medicare/services/claim-validation-context-port.ts
//
// The production `ValidationContextPort` (GAP-070): re-materialises the §11.A `ValidationContext` for an
// EXISTING claim, so the `validation-run` worker can actually run the rule library. Before this the port was a
// fail-closed stub, so no validation could ever complete.
//
// It reads through the SAME seam readers and the SAME derivations as the assembly (`readAssemblyFacts`,
// `computeClaimPerDiemClass`, `computeClaimSia`, `assembleValidationContext`) — never a parallel copy — and takes the
// claim's own persisted lines. A fact that changed since assembly (a level-of-care change, a revoked election,
// a new rate) therefore shows up as a failing rule instead of being masked by stale persisted numbers. Two
// facts the assembly deliberately leaves null are real here: the latest resolved HETS eligibility check and the
// admission's NOE row.
import {
  type ClaimAssemblySeams,
  type IsoDate,
  type NoeStatusSnapshot,
  type ValidationContext,
  applySequestrationPolicy,
  medicareReceiptDay,
  repositories,
} from "@chartwarden/billing";
import type { M23StagingSyntheticLicenseBinding } from "@chartwarden/db/schema";
import { ChartWardenError } from "@chartwarden/types";
import {
  computeClaimPerDiemClass,
  computeClaimSia,
  readAssemblyFacts,
  siaSnapshotOf,
} from "./claim-assembly-facts";
import type { BillingTx, BillingWriteActor } from "./claim-state-service";
import type {
  MaterializedValidationInputs,
  ValidationContextPort,
} from "./claim-validation-service";
import { readClaimRhcCarryOver, rhcCarryOverSnapshot } from "./rhc-carry-over";
import type { StagingSyntheticValidationBinding } from "./staging-synthetic-provenance";
import { assembleValidationContext } from "./validation-context";

const MS_PER_DAY = 86_400_000;
const INTERIM_TOBS: ReadonlySet<string> = new Set(["811", "812", "813", "814"]);
/** Claim states a successor claim is NOT continuous with (mirrors the assembly's `NON_SUPERSEDED`). */
const NON_CONTINUOUS_STATES: ReadonlySet<string> = new Set(["voided", "replaced", "ack_rejected"]);

const wholeDaysBetween = (from: Date, to: Date): number =>
  Math.max(0, Math.floor((to.getTime() - from.getTime()) / MS_PER_DAY));

const isoDayOf = (d: Date): IsoDate => d.toISOString().slice(0, 10);

export interface ClaimValidationContextPortDeps {
  /** The same reader-seam bundle the claim assembly runs over. */
  readonly seams: ClaimAssemblySeams;
  /** True only when a HETS eligibility path is live; false → the eligibility rule skips (never fails). */
  readonly eligibilityBound: boolean;
  readonly now?: () => Date;
  /**
   * Test-composition seam only. Production bootstrap never supplies this dependency. It is consulted only when
   * the tenant-scoped NOE history contains no row at all, so it cannot replace an accepted, pending, rejected,
   * or cancelled operational NOE. It is deliberately not part of a route or queue payload contract.
   */
  readonly isolatedSyntheticNoeTestEvidence?: (input: {
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly admissionId: string;
    readonly electionEffectiveDate: IsoDate;
    readonly validationAt: Date;
  }) => NoeStatusSnapshot | null | Promise<NoeStatusSnapshot | null>;
  /**
   * Explicit staging-only resolver. It must read and verify the durable provenance row on each run and return
   * only its reconstructed NOE snapshot plus the immutable provenance identity. Production boot omits it.
   */
  readonly stagingSyntheticEvidence?: (input: {
    readonly tx: BillingTx;
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly patientId: string;
    readonly claimId: string;
    readonly claimVersion: number;
    readonly admissionId: string;
    readonly electionEffectiveDate: IsoDate;
    readonly serviceFrom: IsoDate;
    readonly serviceTo: IsoDate;
    readonly validationAt: Date;
  }) => Promise<
    | (StagingSyntheticValidationBinding & {
        readonly fixtureId: string;
        readonly snapshot: NoeStatusSnapshot;
        readonly expectedLicenseEvidenceIds: readonly string[];
        readonly physicianLicenseBindings: readonly M23StagingSyntheticLicenseBinding[];
      })
    | null
  >;
  /** Invoked only after the exact claim has loaded active durable staging provenance. */
  readonly stagingSyntheticClinicalParticipants?: (input: {
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly patientId: string;
    readonly admissionId: string;
    readonly claimId: string;
    readonly serviceFrom: IsoDate;
    readonly serviceTo: IsoDate;
    readonly validationAt: Date;
    readonly physicianLicenseBindings: readonly M23StagingSyntheticLicenseBinding[];
  }) => Promise<ValidationContext["mdm"] | null>;
}

interface ResolvedStagingSyntheticEvidence extends StagingSyntheticValidationBinding {
  readonly fixtureId: string;
  readonly snapshot: NoeStatusSnapshot;
  readonly expectedLicenseEvidenceIds: readonly string[];
  readonly physicianLicenseBindings: readonly M23StagingSyntheticLicenseBinding[];
}

export function buildClaimValidationContextPort(
  deps: ClaimValidationContextPortDeps,
): ValidationContextPort {
  const now = deps.now ?? (() => new Date());

  return {
    async build(
      tx: BillingTx,
      actor: BillingWriteActor,
      claim: repositories.ClaimRecord,
    ): Promise<MaterializedValidationInputs> {
      const orgId = actor.organizationId;
      const asOf = now();
      const noeRepo = new repositories.NoeRepository(tx);
      const operationalNoe = await noeRepo.findEffectiveByAdmission(claim.admissionId);
      let facts = await readAssemblyFacts(deps.seams, orgId, {
        providerEntityId: claim.providerEntityId,
        patientId: claim.patientId,
        serviceFrom: claim.serviceFrom,
        serviceTo: claim.serviceTo,
      });
      let stagingEvidence: ResolvedStagingSyntheticEvidence | undefined;
      let noeSnapshot: NoeStatusSnapshot | null = null;
      if (!operationalNoe && deps.stagingSyntheticEvidence) {
        const history = await noeRepo.listByOrgPage(
          orgId,
          { admissionId: claim.admissionId },
          undefined,
          1,
        );
        if (history.items.length === 0) {
          const staged = await deps.stagingSyntheticEvidence({
            tx,
            organizationId: orgId,
            providerEntityId: claim.providerEntityId,
            patientId: claim.patientId,
            claimId: claim.id,
            claimVersion: claim.version,
            admissionId: facts.admission.admissionId,
            electionEffectiveDate: facts.admission.hospiceAdmissionDate,
            serviceFrom: claim.serviceFrom,
            serviceTo: claim.serviceTo,
            validationAt: asOf,
          });
          if (staged) {
            stagingEvidence = staged;
            noeSnapshot = staged.snapshot;
          }
        }
      }
      if (operationalNoe) {
        noeSnapshot = noeStatusSnapshot(
          operationalNoe,
          await noeClockStart((id) => noeRepo.findById(id), operationalNoe),
          facts.admission.hospiceAdmissionDate,
          asOf,
        );
      }
      if (stagingEvidence && deps.stagingSyntheticClinicalParticipants) {
        const syntheticMdm = await deps.stagingSyntheticClinicalParticipants({
          organizationId: orgId,
          providerEntityId: claim.providerEntityId,
          patientId: claim.patientId,
          admissionId: claim.admissionId,
          claimId: claim.id,
          serviceFrom: claim.serviceFrom,
          serviceTo: claim.serviceTo,
          validationAt: asOf,
          physicianLicenseBindings: stagingEvidence.physicianLicenseBindings,
        });
        if (!syntheticMdm) {
          throw new ChartWardenError(
            "VALIDATION_FAILED",
            "staging synthetic M40 evidence is unavailable for the current claim",
            422,
          );
        }
        facts = { ...facts, mdmResolution: syntheticMdm };
      }
      const lines = await new repositories.ClaimLineRepository(tx).listForClaim(claim.id);
      // Two-tier RHC carry-over, re-derived (a newer HETS check or a corrected stay surfaces as a HIPPS diff).
      const rhcCarryOver = await readClaimRhcCarryOver(
        tx as repositories.BillingDb,
        orgId,
        claim.patientId,
        facts.admission,
        now(),
      );
      const perDiemClass = computeClaimPerDiemClass(
        facts,
        { serviceFrom: claim.serviceFrom, serviceTo: claim.serviceTo },
        rhcCarryOver.priorDays,
      );
      const sia = await computeClaimSia(deps.seams, facts, {
        orgId,
        providerEntityId: claim.providerEntityId,
        patientId: claim.patientId,
        serviceFrom: claim.serviceFrom,
        serviceTo: claim.serviceTo,
      });

      // Prior-claim continuity for the admission, EXCLUDING the claim under validation.
      const patientClaims = await new repositories.ClaimRepository(tx).listByOrgPage(
        orgId,
        { providerEntityId: claim.providerEntityId, patientId: claim.patientId },
        undefined,
        repositories.MAX_PAGE_SIZE,
      );
      const priorClaim = patientClaims.items
        .filter(
          (c) =>
            c.id !== claim.id &&
            c.admissionId === facts.admission.admissionId &&
            !NON_CONTINUOUS_STATES.has(c.state) &&
            INTERIM_TOBS.has(c.tob) &&
            c.serviceTo < claim.serviceFrom,
        )
        .sort((a, b) => (a.serviceTo < b.serviceTo ? 1 : a.serviceTo > b.serviceTo ? -1 : 0))[0];

      const latestEligibility = deps.eligibilityBound
        ? await new repositories.EligibilityCheckRepository(tx).findLatestResolvedForPatient(
            orgId,
            claim.patientId,
          )
        : null;
      // The admission's EFFECTIVE NOE (latest non-cancelled, non-rejected — an `ack_accepted` one included).
      // `findActiveByAdmission` excludes accepted NOEs (it means "still in flight"), which made an accepted NOE
      // validate as "No Notice of Election".
      if (!operationalNoe && !stagingEvidence && deps.isolatedSyntheticNoeTestEvidence) {
        // A rejected/cancelled operational NOE is not effective for billing, but its existence must still
        // prevent a simulated acknowledgment from overwriting the real filing history in a test composition.
        const history = await noeRepo.listByOrgPage(
          orgId,
          { admissionId: facts.admission.admissionId },
          undefined,
          1,
        );
        if (history.items.length === 0) {
          noeSnapshot = await deps.isolatedSyntheticNoeTestEvidence({
            organizationId: orgId,
            providerEntityId: claim.providerEntityId,
            admissionId: facts.admission.admissionId,
            electionEffectiveDate: facts.admission.hospiceAdmissionDate,
            validationAt: asOf,
          });
        }
      }

      const context = assembleValidationContext({
        orgId,
        facts,
        claim: {
          claimId: claim.id,
          providerEntityId: claim.providerEntityId,
          patientId: claim.patientId,
          tob: claim.tob,
          serviceFrom: claim.serviceFrom,
          serviceTo: claim.serviceTo,
          replacesClaimId: claim.replacesClaimId ?? null,
          totalChargeCents: claim.totalChargeCents,
          priorClaimTob: priorClaim?.tob ?? null,
          priorClaimServiceTo: priorClaim?.serviceTo ?? null,
        },
        lines,
        perDiemClass,
        sia: siaSnapshotOf(sia),
        eligibility: latestEligibility
          ? {
              outcome: latestEligibility.outcome,
              checkedAt: latestEligibility.checkedAt.toISOString(),
              asOfDate: latestEligibility.asOfServiceDate,
              ageDays: wholeDaysBetween(latestEligibility.checkedAt, asOf),
            }
          : null,
        noe: noeSnapshot,
        eligibilityBound: deps.eligibilityBound,
        rhcCarryOver: rhcCarryOverSnapshot(rhcCarryOver),
      });
      if (stagingEvidence) {
        const actualLicenseIds = [
          ...new Set([
            ...(context.mdm.attending?.licenseEvidenceIds ?? []),
            ...(context.mdm.hospicePhysician?.licenseEvidenceIds ?? []),
          ]),
        ].sort();
        const expectedLicenseIds = [...new Set(stagingEvidence.expectedLicenseEvidenceIds)].sort();
        const noeProvenance = context.noe?.syntheticTestProvenance;
        if (!noeProvenance || noeProvenance.fixtureId !== stagingEvidence.fixtureId) {
          throw new ChartWardenError(
            "VALIDATION_FAILED",
            "staging synthetic NOE evidence does not match its durable fixture binding",
            422,
          );
        }
        if (
          actualLicenseIds.length !== expectedLicenseIds.length ||
          actualLicenseIds.some((id, index) => id !== expectedLicenseIds[index])
        ) {
          throw new ChartWardenError(
            "VALIDATION_FAILED",
            "staging synthetic M40 evidence does not match its durable physician bindings",
            422,
          );
        }
      }
      // The expected payment the claim should show NOW: per-diem total + SIA, net of sequestration (the assembly's arithmetic).
      const expectedPaymentCents = applySequestrationPolicy(
        perDiemClass.totalCents + (sia?.result.siaAddOnCents ?? 0),
        { percentage: facts.seqPolicy.percentage },
      ).netCents;
      return {
        context,
        siaRefresh: { sia, expectedPaymentCents },
        ...(stagingEvidence
          ? {
              stagingSyntheticEvidence: {
                provenanceId: stagingEvidence.provenanceId,
                contentFingerprint: stagingEvidence.contentFingerprint,
              },
            }
          : {}),
      };
    },
  };
}

/**
 * The effective NOE as the `noe_timeliness_5d` rule sees it. A corrected NOE accepted after a rejection is the
 * effective one (`findEffectiveByAdmission` skips rejected rows). The ch. 11 §20.1.1 clock starts at `clockStart`
 * ({@link noeClockStart}), so a correction cannot move it later. Its acceptance date is the MAC's (`payer_status_date`) when
 * recorded, else the (Eastern) day we received the acceptance (a pre-0378 row).
 */
export function noeStatusSnapshot(
  noe: repositories.NoeRecord,
  clockStart: IsoDate,
  hospiceAdmissionDate: string,
  asOf: Date,
): NoeStatusSnapshot {
  const accepted = noe.state === "ack_accepted";
  const acceptedDate = !accepted
    ? null
    : (noe.payerStatusDate ?? (noe.acceptedAt ? medicareReceiptDay(noe.acceptedAt) : null));
  return {
    state: noe.state,
    admissionDay: wholeDaysBetween(
      new Date(`${hospiceAdmissionDate}T00:00:00.000Z`),
      new Date(`${isoDayOf(asOf)}T00:00:00.000Z`),
    ),
    windowBreached: noe.windowBreachedAt !== null,
    electionEffectiveDate: clockStart,
    acceptedDate,
    acceptedDateSource: !accepted
      ? null
      : noe.payerStatusDate
        ? (noe.payerStatusDateSource ?? "receipt")
        : acceptedDate
          ? "receipt"
          : null,
  };
}

/** Corrections are bounded by the D4 attempt index (`notice-correction-service.ts`). */
const MAX_CHAIN_LINKS = 99;

/**
 * Where the NOE's 5-day clock starts: the EARLIEST admission date along its correction chain (the original NOE was
 * dated from M6's election period). A corrected NOE may fix a wrong date, but it can never move the clock later —
 * otherwise "correcting" the admission date would turn a late NOE into a timely one and erase its OSC 77 days.
 */
export async function noeClockStart(
  find: (id: string) => Promise<repositories.NoeRecord | null>,
  noe: repositories.NoeRecord,
): Promise<IsoDate> {
  let start = noe.electionEffectiveDate;
  let cursor = noe.correctsNoticeId;
  for (let link = 0; cursor !== null && link < MAX_CHAIN_LINKS; link += 1) {
    const prior = await find(cursor);
    if (!prior) break;
    if (prior.electionEffectiveDate < start) start = prior.electionEffectiveDate;
    cursor = prior.correctsNoticeId;
  }
  return start;
}
