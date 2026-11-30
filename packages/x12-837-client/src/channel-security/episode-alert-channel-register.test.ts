import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { syntheticQualifiedProfile } from "../testing/synthetic-channel";
import { type TransmissionSecurityProfile, assessProfile, phiFieldsOf } from "./contract";
import {
  EPISODE_ALERT_DDE_CHANNEL,
  EPISODE_ALERT_ELIGIBILITY_CHANNEL,
} from "./episode-alert-channel-profiles";

// The BAA fact ties a channel profile to compliance/vendor-agreements.yaml (CW-BA-01, arch:vendor-agreements validates the
// register's own shape). This reads only the row's id and agreement status; it does not parse the whole register.
const REGISTER = readFileSync(
  new URL("../../../../compliance/vendor-agreements.yaml", import.meta.url),
  "utf8",
);

function agreementStatus(rowId: string): string | null {
  const block = REGISTER.split(/\n {2}- id: /).find((part) => part.startsWith(`${rowId}\n`));
  return block?.match(/agreement: \{ kind: baa, status: ([a-z-]+)/)?.[1] ?? null;
}

/** A channel may be qualified only if every field not cleared as non-PHI has an executed BAA behind its register row. */
function baaSatisfied(channel: TransmissionSecurityProfile, status: string | null): boolean {
  return phiFieldsOf(channel).length === 0 || status === "signed";
}

describe("a channel profile that may send PHI is tied to a BAA row in the vendor-agreement register", () => {
  it("the rule can fail: a qualified synthetic profile with a pending row is refused", () => {
    const synthetic = syntheticQualifiedProfile();
    expect(assessProfile(synthetic)).toEqual([]);
    expect(baaSatisfied(synthetic, "pending")).toBe(false);
    expect(baaSatisfied(synthetic, null)).toBe(false);
    expect(baaSatisfied(synthetic, "signed")).toBe(true);
    expect(
      baaSatisfied(syntheticQualifiedProfile({ nonPhiFields: ["subjectId", "serviceDate"] }), null),
    ).toBe(true);
  });

  it.each([EPISODE_ALERT_ELIGIBILITY_CHANNEL, EPISODE_ALERT_DDE_CHANNEL])(
    "$channelId names a register row that exists",
    (channel) => {
      expect(channel.baaRegisterId).not.toBeNull();
      expect(agreementStatus(channel.baaRegisterId ?? "")).not.toBeNull();
    },
  );

  it.each([EPISODE_ALERT_ELIGIBILITY_CHANNEL, EPISODE_ALERT_DDE_CHANNEL])(
    "$channelId is qualified only if its BAA row reads signed (a person confirms that)",
    (channel) => {
      const qualified = assessProfile(channel).length === 0;
      expect(
        !qualified || baaSatisfied(channel, agreementStatus(channel.baaRegisterId ?? "")),
      ).toBe(true);
    },
  );

  it("the Episode Alert row is pending today: no executed agreement is recorded", () => {
    expect(agreementStatus("episode-alert")).toBe("pending");
  });
});
