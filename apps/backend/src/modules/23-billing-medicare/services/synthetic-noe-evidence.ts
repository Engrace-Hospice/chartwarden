import { createHash } from "node:crypto";
import { type NoeStatusSnapshot, type NoticeState, noeMachine } from "@chartwarden/billing";

export type SyntheticNoeScenario =
  | "accepted"
  | "rejected"
  | "missing_acknowledgment"
  | "duplicate_acknowledgment"
  | "out_of_order_acknowledgment"
  | "late_acceptance";

export interface SyntheticNoeTestFixture {
  readonly fixtureId: string;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly admissionId: string;
  readonly electionEffectiveDate: string;
  readonly testClock: Date;
  readonly evidenceValidUntil: Date;
  readonly scenario: SyntheticNoeScenario;
}

export interface SyntheticNoeTestRequest {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly admissionId: string;
  readonly electionEffectiveDate: string;
  readonly validationAt: Date;
}

export interface SyntheticNoeEvent {
  readonly eventId: string;
  readonly fixtureId: string;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly admissionId: string;
  readonly intendedTransport: "test";
  readonly event:
    | "created"
    | "assemble"
    | "submit"
    | "ack_999_accepted"
    | "ack_277ca_accepted"
    | "ack_277ca_rejected";
  readonly stateBefore: NoticeState | null;
  readonly stateAfter: NoticeState;
  readonly simulatedAt: string;
  readonly simulatedEffectiveDate: string | null;
  /** Always null: a fixture must never claim a Medicare/MAC-reported date. */
  readonly payerReportedDate: null;
}

export interface SyntheticNoeSimulation {
  readonly outcome: "usable" | "refused";
  readonly refusalReason?:
    | "scope_mismatch"
    | "invalid_fixture"
    | "evidence_expired"
    | "event_after_test_clock"
    | "duplicate_event"
    | "invalid_state_transition";
  readonly history: readonly SyntheticNoeEvent[];
  readonly snapshot: NoeStatusSnapshot | null;
}

type SyntheticNoeRefusalReason = NonNullable<SyntheticNoeSimulation["refusalReason"]>;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const FIXTURE_ID = /^[A-Za-z0-9._-]{1,80}$/;
const MS_PER_DAY = 86_400_000;

function validDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function addDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function deterministicEventId(
  fixture: SyntheticNoeTestFixture,
  event: string,
  ordinal: number,
): string {
  return createHash("sha256")
    .update(
      [
        fixture.fixtureId,
        fixture.organizationId,
        fixture.providerEntityId,
        fixture.admissionId,
        fixture.electionEffectiveDate,
        fixture.scenario,
        String(ordinal),
        event,
      ].join("\u001f"),
    )
    .digest("hex");
}

/**
 * Build a deterministic NOE history from a scoped synthetic fixture. This pure helper does not establish
 * authority by itself. Staging callers must load and verify durable M23 provenance first; production
 * bootstrap, routes, queues, and operational readers must not call it.
 */
export function simulateSyntheticNoeTestEvidence(
  fixture: SyntheticNoeTestFixture,
  request: SyntheticNoeTestRequest,
): SyntheticNoeSimulation {
  const refused = (
    reason: SyntheticNoeRefusalReason,
    history: readonly SyntheticNoeEvent[] = [],
  ): SyntheticNoeSimulation => ({
    outcome: "refused",
    refusalReason: reason,
    history,
    snapshot: null,
  });

  if (
    !FIXTURE_ID.test(fixture.fixtureId) ||
    !fixture.organizationId ||
    !fixture.providerEntityId ||
    !fixture.admissionId ||
    !validDay(fixture.electionEffectiveDate) ||
    !Number.isFinite(fixture.testClock.getTime()) ||
    !Number.isFinite(fixture.evidenceValidUntil.getTime())
  ) {
    return refused("invalid_fixture");
  }
  if (
    request.organizationId !== fixture.organizationId ||
    request.providerEntityId !== fixture.providerEntityId ||
    request.admissionId !== fixture.admissionId ||
    request.electionEffectiveDate !== fixture.electionEffectiveDate ||
    request.validationAt.getTime() !== fixture.testClock.getTime()
  ) {
    return refused("scope_mismatch");
  }
  if (fixture.evidenceValidUntil.getTime() <= request.validationAt.getTime()) {
    return refused("evidence_expired");
  }

  const history: SyntheticNoeEvent[] = [];
  let state: NoticeState = "draft";
  const append = (
    event: SyntheticNoeEvent["event"],
    ordinal: number,
    eventDate: string,
    effectiveDate: string | null,
  ): SyntheticNoeRefusalReason | null => {
    const simulatedAt = new Date(Date.parse(`${eventDate}T12:00:00.000Z`) + ordinal * 60_000);
    if (simulatedAt.getTime() > request.validationAt.getTime()) return "event_after_test_clock";
    const eventId = deterministicEventId(fixture, event, ordinal);
    if (history.some((entry) => entry.eventId === eventId)) return "duplicate_event";
    const before = state;
    if (event !== "created") {
      const reduced = noeMachine.reduce(state, event);
      if (reduced.error) return "invalid_state_transition";
      state = reduced.state;
    }
    history.push({
      eventId,
      fixtureId: fixture.fixtureId,
      organizationId: fixture.organizationId,
      providerEntityId: fixture.providerEntityId,
      admissionId: fixture.admissionId,
      intendedTransport: "test",
      event,
      stateBefore: event === "created" ? null : before,
      stateAfter: state,
      simulatedAt: simulatedAt.toISOString(),
      simulatedEffectiveDate: effectiveDate,
      payerReportedDate: null,
    });
    return null;
  };

  const initial = append(
    "created",
    0,
    fixture.electionEffectiveDate,
    fixture.electionEffectiveDate,
  );
  const assembled =
    initial ?? append("assemble", 1, fixture.electionEffectiveDate, fixture.electionEffectiveDate);
  const submitted =
    assembled ?? append("submit", 2, fixture.electionEffectiveDate, fixture.electionEffectiveDate);
  if (submitted) return refused(submitted, history);

  let simulatedAcceptanceDate: string | null = null;
  if (fixture.scenario === "accepted" || fixture.scenario === "late_acceptance") {
    simulatedAcceptanceDate = addDays(
      fixture.electionEffectiveDate,
      fixture.scenario === "accepted" ? 2 : 6,
    );
    const ack999 = append("ack_999_accepted", 3, addDays(simulatedAcceptanceDate, -1), null);
    const ack277 =
      ack999 ?? append("ack_277ca_accepted", 4, simulatedAcceptanceDate, simulatedAcceptanceDate);
    if (ack277) return refused(ack277, history);
    if (fixture.scenario === "late_acceptance") {
      const testDay = request.validationAt.toISOString().slice(0, 10);
      if (testDay < simulatedAcceptanceDate) return refused("event_after_test_clock", history);
    }
  } else if (fixture.scenario === "rejected") {
    const ack999 = append("ack_999_accepted", 3, addDays(fixture.electionEffectiveDate, 1), null);
    const ack277 =
      ack999 ?? append("ack_277ca_rejected", 4, addDays(fixture.electionEffectiveDate, 2), null);
    if (ack277) return refused(ack277, history);
  } else if (fixture.scenario === "duplicate_acknowledgment") {
    const duplicateDate = addDays(fixture.electionEffectiveDate, 2);
    const ack999 = append("ack_999_accepted", 3, addDays(duplicateDate, -1), null);
    const ack277 = ack999 ?? append("ack_277ca_accepted", 4, duplicateDate, duplicateDate);
    if (ack277) return refused(ack277, history);
    const duplicate = append("ack_277ca_accepted", 4, duplicateDate, duplicateDate);
    return refused(duplicate ?? "duplicate_event", history);
  } else if (fixture.scenario === "out_of_order_acknowledgment") {
    return refused(
      append(
        "ack_277ca_accepted",
        3,
        addDays(fixture.electionEffectiveDate, 2),
        addDays(fixture.electionEffectiveDate, 2),
      ) ?? "invalid_state_transition",
      history,
    );
  }

  const testDay = request.validationAt.toISOString().slice(0, 10);
  const admissionDay = Math.max(
    0,
    Math.floor(
      (Date.parse(`${testDay}T00:00:00.000Z`) -
        Date.parse(`${fixture.electionEffectiveDate}T00:00:00.000Z`)) /
        MS_PER_DAY,
    ),
  );
  return {
    outcome: "usable",
    history,
    snapshot: {
      state,
      admissionDay,
      windowBreached: admissionDay > 5,
      electionEffectiveDate: fixture.electionEffectiveDate,
      acceptedDate: simulatedAcceptanceDate,
      acceptedDateSource: null,
      syntheticTestProvenance: {
        kind: "synthetic_test",
        fixtureId: fixture.fixtureId,
        intendedTransport: "test",
        simulatedAt: fixture.testClock.toISOString(),
        validUntil: fixture.evidenceValidUntil.toISOString(),
        eventIds: history.map((event) => event.eventId),
      },
    },
  };
}

export function syntheticNoeTestEvidenceProvider(fixture: SyntheticNoeTestFixture) {
  return (request: SyntheticNoeTestRequest): NoeStatusSnapshot | null =>
    simulateSyntheticNoeTestEvidence(fixture, request).snapshot;
}
