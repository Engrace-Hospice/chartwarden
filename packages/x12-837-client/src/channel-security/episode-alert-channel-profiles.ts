// @chartwarden/x12-837-client — the Episode Alert channels' declared transmission-security profiles (CW-TX-04).
//
// EVERY VENDOR FACT BELOW IS `null` ON PURPOSE. Episode Alert has not supplied its interface documentation, so this file
// knows no endpoint, no origin, no authentication scheme, no payload field and no protocol, and nothing here is the vendor's
// interface. `null` means "the vendor's answer has not been received"; the contract (./contract) refuses every `null`, so
// both channels are unqualified and the adapters cannot bind or send (the only values that are not `null` are our own
// register id and the empty lists). The facts to ask for, and the profile field each answer fills, are in
// docs/runbooks/episode-alert-transmission-security-assessment.md.
//
// To qualify a channel (one change, reviewed by a person; an agent never sets `qualification`):
//   1. fill the fields from the vendor's WRITTEN answers, filing the evidence the qualification points at;
//   2. move that adapter's send path onto `createGuardedChannel` (./guarded-channel) with a transport that declares what
//      it enforces, and prove the TLS floor and certificate verification with a live handshake suite;
//   3. flip the vendor's row in compliance/vendor-agreements.yaml to `signed` (a person), and update CW-TX-04.
// The tripwire test (episode-alert-channel-profiles.test.ts) fails when a profile becomes qualified without that review.
import type { TransmissionSecurityProfile } from "./contract";

/** The register row in compliance/vendor-agreements.yaml that records the BAA state (pending until a person confirms). */
const EPISODE_ALERT_BAA_REGISTER_ID = "episode-alert";

function unqualifiedChannel(channelId: string): TransmissionSecurityProfile {
  return Object.freeze({
    channelId,
    approvedOrigin: null,
    tlsMinVersion: null,
    tls12Exception: null,
    certificatePin: null,
    authMethod: null,
    credentialStorage: null,
    replayProtection: null,
    payloadFieldAllowlist: Object.freeze([]),
    nonPhiFields: Object.freeze([]),
    allowedOperations: Object.freeze([]),
    baaRegisterId: EPISODE_ALERT_BAA_REGISTER_ID,
    qualification: null,
  });
}

/** Eligibility (#758): the clearinghouse-port adapter. */
export const EPISODE_ALERT_ELIGIBILITY_CHANNEL = unqualifiedChannel("episode_alert.eligibility");
/** DDE operations (#759, ADR-0103): the `DdeAccessProvider` adapter. A separate origin and approval from eligibility. */
export const EPISODE_ALERT_DDE_CHANNEL = unqualifiedChannel("episode_alert.dde");
