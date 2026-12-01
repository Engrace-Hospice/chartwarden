// The verdicts of the operator replay tool's read-only classifier (#820). Synthetic data only: invented ids and control numbers.
import { describe, expect, it } from "vitest";
import { ACK_POLL_MAX_AGE_DAYS, DAY_MS } from "./ack-apply";
import { type HeldRowFacts, type SubmissionFacts, classifyHeldRow } from "./ack-replay-classify";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const PE = "00000000-0000-4000-8000-0000000000a1";
const OTHER_PE = "00000000-0000-4000-8000-0000000000a2";
const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * DAY_MS);

const row = (over: Partial<HeldRowFacts> = {}): HeldRowFacts => ({
  id: "00000000-0000-4000-8000-0000000000b1",
  eventId: "evt-0001",
  controlNumber: "CCN0001",
  reason: "no_receipt",
  clearinghouseKey: "stedi",
  event: {
    stage: "payer",
    disposition: "accepted",
    reasonCodes: ["A1"],
    payerClaimNumber: null,
    occurredAt: null,
  },
  createdAt: daysAgo(3),
  providerEntityId: PE,
  ...over,
});
const sub = (over: Partial<SubmissionFacts> = {}): SubmissionFacts => ({
  claimId: "00000000-0000-4000-8000-0000000000c1",
  providerEntityId: PE,
  status: "sent",
  clearinghouseKey: "stedi",
  requestedAt: daysAgo(5),
  ...over,
});
const verdict = (r: HeldRowFacts, subs: SubmissionFacts[], vendor = "stedi") =>
  classifyHeldRow(r, subs, vendor, NOW).verdict;

describe("classifyHeldRow", () => {
  it("replays a payer answer whose submission now has a recorded receipt", () => {
    const c = classifyHeldRow(row(), [sub()], "stedi", NOW);
    expect(c.verdict).toBe("replay");
    expect(c.verdict === "replay" && c.event.stage).toBe("payer");
  });

  it("holds a payer answer while the submission has no receipt, but not a clearinghouse-stage one", () => {
    expect(verdict(row(), [sub({ status: "in_doubt" })])).toBe("receipt_missing");
    expect(verdict(row(), [sub({ status: "queued" })])).toBe("receipt_missing");
    const ch = row({ event: { ...(row().event as object), stage: "clearinghouse" } });
    expect(verdict(ch, [sub({ status: "in_doubt" })])).toBe("replay");
  });

  it("replays a scope_mismatch or vendor_mismatch row only when the situation changed", () => {
    const scope = row({ reason: "scope_mismatch" });
    expect(verdict(scope, [sub({ providerEntityId: OTHER_PE })])).toBe("scope_elsewhere");
    expect(verdict(scope, [sub({ providerEntityId: OTHER_PE }), sub()])).toBe("replay");
    const vend = row({ reason: "vendor_mismatch" });
    expect(verdict(vend, [sub({ clearinghouseKey: "claimmd" })])).toBe(
      "submission_vendor_mismatch",
    );
    expect(verdict(vend, [sub()])).toBe("replay");
  });

  it("never replays a row held from another vendor's stream", () => {
    expect(verdict(row({ clearinghouseKey: "claimmd" }), [sub()])).toBe("foreign_stream");
    expect(verdict(row({ clearinghouseKey: "unbound" }), [sub()])).toBe("foreign_stream");
  });

  it("reports a row with no stored event (written before migration 1279) and a stored event that no longer validates", () => {
    expect(verdict(row({ reason: "scope_mismatch", event: null }), [sub()])).toBe("no_event");
    expect(verdict(row({ event: { stage: "elsewhere", reasonCodes: [] } }), [sub()])).toBe(
      "invalid_event",
    );
    expect(verdict(row({ controlNumber: null }), [])).toBe("invalid_event");
  });

  it("reports a missing or closed submission by code", () => {
    expect(verdict(row(), [])).toBe("no_submission");
    expect(verdict(row(), [sub({ status: "failed" })])).toBe("submission_not_open");
    expect(verdict(row(), [sub({ status: "resolved" })])).toBe("submission_not_open");
  });

  it("does not let a later submission that reuses the control number inherit an older answer", () => {
    const held = row({ createdAt: daysAgo(10) });
    expect(verdict(held, [sub({ requestedAt: daysAgo(2) })])).toBe("newer_submission");
  });

  describe(`the ${ACK_POLL_MAX_AGE_DAYS}-day boundary: an aged row is never replayed`, () => {
    it("is aged once the older of (row, submission) is past the window", () => {
      expect(verdict(row({ createdAt: daysAgo(ACK_POLL_MAX_AGE_DAYS + 1) }), [])).toBe("aged");
      // the submission is older than the window although the row is young
      expect(verdict(row(), [sub({ requestedAt: daysAgo(ACK_POLL_MAX_AGE_DAYS + 1) })])).toBe(
        "aged",
      );
    });

    it("keeps the sweep's strict comparison: exactly on the boundary is still replayable", () => {
      const onBoundary = daysAgo(ACK_POLL_MAX_AGE_DAYS);
      expect(verdict(row({ createdAt: onBoundary }), [sub({ requestedAt: onBoundary })])).toBe(
        "replay",
      );
      expect(
        verdict(row({ createdAt: new Date(onBoundary.getTime() - 1) }), [
          sub({ requestedAt: new Date(onBoundary.getTime() - 1) }),
        ]),
      ).toBe("aged");
    });

    it("judges age before the stream, so an aged foreign row reads aged (the sweep abandons it)", () => {
      const aged = row({ createdAt: daysAgo(60), clearinghouseKey: "claimmd" });
      expect(verdict(aged, [sub({ requestedAt: daysAgo(70) })])).toBe("aged");
    });
  });

  it("carries no record content in a verdict: only a fixed code", () => {
    const codes = new Set([
      "replay",
      "no_event",
      "newer_submission",
      "aged",
      "foreign_stream",
      "invalid_event",
      "scope_elsewhere",
      "no_submission",
      "submission_not_open",
      "submission_vendor_mismatch",
      "receipt_missing",
    ]);
    const samples = [
      verdict(row(), [sub()]),
      verdict(row(), []),
      verdict(row({ clearinghouseKey: "x" }), [sub()]),
      verdict(row({ event: null, reason: "vendor_mismatch" }), [sub()]),
    ];
    for (const v of samples) expect(codes.has(v)).toBe(true);
  });
});
