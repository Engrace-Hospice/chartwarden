// #1238 — the claims senders (Claim.MD, Stedi) on a REAL SOCKET, against a peer that closes a reused keep-alive connection after it read
// the request and before it answered (`_loopback-reset-peer.ts`).
//
// WHY. Bun 1.3.5's `fetch` (production's runtime) silently re-sends a POST when a reused keep-alive socket is closed by the peer before
// any answer. The vendor then receives the request twice from ONE attempt, below the attempt store, the idempotency key and every
// retry rule the sender has. `keepalive: false` on the request opens a fresh connection per request, so there is no stale connection
// to re-send on. Each sender below must leave with `keepalive: false`, and one attempt must reach the peer once.
//
// WHAT FAILS WITHOUT THE FIX, per runtime: every runtime fails the `keepalive: false` assertion; Bun (any version) also fails the
// fresh-connection assertion; Bun 1.3.5 also sees the peer receive the attempt twice. The control test pins that last claim.
//
// Runs under vitest (Node) in `bun run test`, and under `bun test` in production's runtime (`bun run test:outbound-wire:bun`, a CI
// step: the pinned Bun is what has the hazard). NOT VENDOR-VERIFIED: the peer is OUR double and every body it serves is invented.
import {
  ClaimMdTransport,
  type ClearinghouseContext,
  type ClearinghouseSubmission,
  InMemoryAttemptStore,
  StediTransport,
  createClaimMdAccountResponseReader,
} from "@chartwarden/x12-837-client";
import { afterEach, describe, expect, it } from "vitest";
import {
  LOOPBACK_HOST,
  type ResetPeer,
  loopbackFetch,
  settle,
  startResetPeer,
} from "./_loopback-reset-peer";

const CLAIMMD_HOST = "svc.claim.md";
const STEDI_HOST = "healthcare.us.stedi.com";
const CLAIMMD_KEY = "claimmd-wire-key-not-a-real-key";
const STEDI_KEY = "stedi-wire-key-not-a-real-key";
const NPI = "1234567893"; // the synthetic Luhn-valid NPI the clearinghouse conformance suite uses
const BUN_WITH_THE_HAZARD = "1.3.5";

/** Bun 1.4.0 and later do not re-send a POST over a reset reused socket (measured on 1.4.4; the issue's finding). */
const bunNeverResends = (version: string): boolean => {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > 1 || (major === 1 && minor >= 4);
};

const CTX: ClearinghouseContext = {
  organizationId: "org-wire",
  providerEntityId: "pe-wire",
  payerId: "SYNTHETIC",
  correlationId: "corr-wire",
  usage: "test",
  billingNpi: NPI,
};

const CLAIMMD_SUBMISSION: ClearinghouseSubmission = {
  kind: "claim",
  controlNumber: "CCN-WIRE-1",
  idempotencyKey: "idem-wire-1",
  payload: { format: "json", document: { claim: [{ pcn: "CCN-WIRE-1", bill_npi: NPI }] } },
};

const STEDI_SUBMISSION: ClearinghouseSubmission = {
  kind: "claim",
  controlNumber: "CCN-WIRE-1",
  idempotencyKey: "idem-wire-1",
  payload: {
    format: "json",
    document: {
      usageIndicator: "T",
      billing: { npi: NPI },
      claimInformation: { patientControlNumber: "CCN-WIRE-1" },
    },
  },
};

const STEDI_INQUIRY = {
  patientControlNumber: "CCN-WIRE-1",
  billingProvider: { organizationName: "Synthetic Hospice", npi: NPI },
  subscriber: {
    memberId: "SYN123456",
    firstName: "Test",
    lastName: "Patient",
    dateOfBirth: "1950-02-03",
  },
  serviceFrom: "2026-03-01",
  serviceTo: "2026-03-31",
};

/** What a sender's call came to: only whether it reported success, which a reset must never look like. */
interface Outcome {
  readonly ok: boolean;
}

interface SenderCase {
  readonly name: string;
  readonly host: string;
  readonly send: (fetchImpl: typeof fetch) => Promise<Outcome>;
}

const claimMd = (fetchImpl: typeof fetch): ClaimMdTransport =>
  new ClaimMdTransport({
    keys: { test: CLAIMMD_KEY },
    attempts: new InMemoryAttemptStore(),
    fetch: fetchImpl,
  });

const stedi = (fetchImpl: typeof fetch): StediTransport =>
  new StediTransport({
    apiKey: STEDI_KEY,
    fetch: fetchImpl,
    attempts: new InMemoryAttemptStore(),
  });

const SENDERS: readonly SenderCase[] = [
  {
    name: "Claim.MD claim upload (multipart POST /services/upload/)",
    host: CLAIMMD_HOST,
    send: (fetchImpl) => claimMd(fetchImpl).submitClaim(CTX, CLAIMMD_SUBMISSION),
  },
  {
    name: "Claim.MD form call (POST /services/response/)",
    host: CLAIMMD_HOST,
    send: (fetchImpl) => claimMd(fetchImpl).fetchAcknowledgments(CTX, null),
  },
  {
    name: "Claim.MD secure-inbox read (POST /services/response/, exact bytes)",
    host: CLAIMMD_HOST,
    send: async (fetchImpl) => {
      const read = await createClaimMdAccountResponseReader({
        accounts: { "acct-wire": { test: CLAIMMD_KEY } },
        counter: { increment: async () => 1 },
        fetch: fetchImpl,
      }).fetchAccountResponses("acct-wire", "test", "0");
      return { ok: read.ok };
    },
  },
  {
    name: "Stedi claim submission (POST .../institutionalclaims/v1/submission)",
    host: STEDI_HOST,
    send: (fetchImpl) => stedi(fetchImpl).submitClaim(CTX, STEDI_SUBMISSION),
  },
  {
    name: "Stedi claim status (POST .../claimstatus)",
    host: STEDI_HOST,
    send: (fetchImpl) =>
      stedi(fetchImpl).fetchClaimStatus(
        { ...CTX, usage: "production" },
        "CCN-WIRE-1",
        STEDI_INQUIRY,
      ),
  },
];

describe("claims senders on a real socket: a reset reused connection reaches the peer once (#1238)", () => {
  const stops: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
  });
  /** A peer that resets every request it is sent. */
  const resettingPeer = async (): Promise<ResetPeer> => {
    const peer = await startResetPeer(() => ({ kind: "reset" }));
    stops.push(() => peer.stop());
    return peer;
  };

  it("runs under the runtime it is meant to prove (production's Bun in the CI step)", () => {
    if (process.env.OUTBOUND_WIRE_EXPECT_BUN === "1") expect(process.versions.bun).toBeTruthy();
    else expect(process.versions.node).toBeTruthy();
  });

  it("control: the double makes a runtime that re-sends a reused-socket POST show it (Bun 1.3.5 sends the attempt twice)", async () => {
    const peer = await resettingPeer();
    await peer.warm();
    // A plain POST with no `keepalive: false`, over the socket the warm-up pooled.
    await fetch(`http://${LOOPBACK_HOST}:${peer.port}/control`, {
      method: "POST",
      body: "attempt",
    }).catch(() => undefined);
    await settle();
    // The pinned runtime must show the hazard; Bun 1.4.0+ and Node do not re-send, so nothing is claimed there (they send it once).
    const bun = process.versions.bun;
    if (bun === BUN_WITH_THE_HAZARD) {
      expect(peer.requests).toHaveLength(2);
    } else if (
      process.env.OUTBOUND_WIRE_EXPECT_BUN === "1" &&
      bun !== undefined &&
      !bunNeverResends(bun)
    ) {
      // The CI step runs under the pinned Bun. A pin moved to a version nobody proved either way would make this control vacuous.
      throw new Error(
        `Bun ${bun}: the re-send hazard is proven on ${BUN_WITH_THE_HAZARD} and absent from 1.4.0; re-prove it on this version before relying on this suite`,
      );
    } else {
      expect(peer.requests.length).toBeGreaterThanOrEqual(1);
    }
  });

  it.each(SENDERS)("$name", async ({ host, send }) => {
    const peer = await resettingPeer();
    await peer.warm();
    const net = loopbackFetch({ [host]: peer.port });

    const outcome = await send(net.fetch);
    await settle();

    // The reset is surfaced to the caller as a failure, never read as an accepted send.
    expect(outcome.ok).toBe(false);
    // Nothing went anywhere but the loopback peer.
    expect(net.unrouted).toEqual([]);
    // One attempt: one request left the sender, and it said "open your own connection".
    expect(net.sent).toHaveLength(1);
    expect(net.sent[0]?.method).toBe("POST");
    expect(net.sent[0]?.keepalive).toBe(false);
    // And the peer received it once: no runtime re-sent it over a reused socket.
    expect(peer.requests).toHaveLength(1);
    // Bun honours `keepalive: false` with a connection of its own: the request must not have ridden the pooled warm-up socket.
    if (process.versions.bun) expect(peer.requests[0]?.connection).not.toBe(peer.warmConnection());
  });
});
