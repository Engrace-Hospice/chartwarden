// #1238 — the four platform gateway senders (the M23 launch gateway, the M24 Oregon gateway, the M34 tenant-provision gateway and the
// Medicare notice gateway) on a REAL SOCKET, against a peer that closes a reused keep-alive connection after it read the request and
// before it answered (`_loopback-reset-peer.ts`).
//
// WHY. Bun 1.3.5's `fetch` (production's runtime) silently re-sends a POST when a reused keep-alive socket is closed by the peer before
// any answer, so a MAC upload, a Medicaid claim, a tenant invitation or a Medicare notice could reach the gateway twice from ONE attempt,
// below every attempt record and retry rule the caller keeps. `keepalive: false` opens a fresh connection per request. See
// outbound-claims-wire.test.ts for the same proof on the claims senders and for the control that pins the hazard on Bun 1.3.5.
//
// HOW. Each gateway binds its default HTTP port to the GLOBAL `fetch` (the port is module-private), so a test routes the global through
// the double for the length of one case and restores it. The double captured the runtime's real `fetch` when it loaded, so it does not
// recurse into the patch.
//
// WHAT FAILS WITHOUT THE FIX, per runtime: every runtime fails the `keepalive: false` assertion; Bun (any version) also fails the
// fresh-connection assertion; Bun 1.3.5 also sees the peer receive the attempt twice.
//
// Runs under vitest (Node) in `bun run test`, and under `bun test` in production's runtime (`bun run test:outbound-wire:bun`).
// NOT VENDOR-VERIFIED: the peer is OUR double, every host is invented (`*.invalid`) and every body is synthetic.
import {
  type TradingPartnerCredentials,
  createM24OregonGateway,
} from "@chartwarden/medicaid-adapters";
import { afterEach, describe, expect, it } from "vitest";
import {
  DIRECT_MAC_NOTICE_GATEWAY_PATHS,
  type DirectMacNoticeGatewayRequestV1,
  createVersionedDirectMacNoticeGatewayClient,
} from "../src/modules/23-billing-medicare/jobs/direct-mac-notice-gateway-contract";
import { createM23LaunchGateway } from "../src/modules/23-billing-medicare/jobs/launch-gateway";
import { createM34ProvisionGateway } from "../src/modules/34-saas-tenant-platform/provision-gateway";
import {
  type LoopbackFetch,
  type ResetPeer,
  loopbackFetch,
  settle,
  startResetPeer,
} from "./_loopback-reset-peer";

const MAC_HOST = "mac.gateway.invalid";
const X12_HOST = "x12.gateway.invalid";
const OREGON_HOST = "oregon.gateway.invalid";
const PROVISION_HOST = "provision.gateway.invalid";
const NOTICE_HOST = "notice.gateway.invalid";
const BEARER = "wire-bearer-not-real";
const TIMEOUT_MS = 5_000;
const ORG = "11111111-1111-4111-8111-111111111111";

interface GatewayCase {
  readonly name: string;
  readonly host: string;
  /** Path fragment of the one request whose single arrival is asserted. */
  readonly target: string;
  readonly send: () => Promise<unknown>;
}

const CASES: readonly GatewayCase[] = [
  {
    name: "M23 launch gateway: MAC portal upload (POST /uploads)",
    host: MAC_HOST,
    target: "/uploads",
    send: () =>
      createM23LaunchGateway({
        x12BaseUrl: `https://${X12_HOST}`,
        x12BearerToken: BEARER,
        macBaseUrl: `https://${MAC_HOST}`,
        macBearerToken: BEARER,
        timeoutMs: TIMEOUT_MS,
      }).macPortal.upload({
        organizationId: ORG,
        providerEntityId: "pe-wire",
        kind: "noe",
        x12: "ISA*SYNTHETIC~",
        controlNumber: "CCN-WIRE-1",
      }),
  },
  {
    name: "M24 Oregon gateway: claim submission (POST /claims)",
    host: OREGON_HOST,
    target: "/claims",
    send: () =>
      createM24OregonGateway({ timeoutMs: TIMEOUT_MS } as never).submit({
        body: new Uint8Array([1, 2, 3]),
        idempotencyKey: "idem-wire-1",
        credentials: {
          providerEntityId: "pe-wire",
          tradingPartnerId: "tp-wire",
          portalUrl: `https://${OREGON_HOST}`,
          clientSecret: BEARER,
        } as unknown as TradingPartnerCredentials,
      }),
  },
  {
    name: "M34 provision gateway: tenant invitation (POST /notifications/tenant-invitation)",
    host: PROVISION_HOST,
    target: "/notifications/tenant-invitation",
    send: () =>
      createM34ProvisionGateway({
        baseUrl: `https://${PROVISION_HOST}`,
        bearerToken: BEARER,
        invitationAcceptBaseUrl: "https://app.chartwarden.example/accept",
        timeoutMs: TIMEOUT_MS,
      }).invitation.send({
        to: "admin@example.test",
        inviteeFullName: "Synthetic Admin",
        invitationUrl: "https://app.chartwarden.example/accept/wire",
        expiresAt: new Date("2026-12-31T00:00:00.000Z"),
      }),
  },
  {
    name: "Medicare notice gateway: notice submission (POST /v1/medicare-notice/operations)",
    host: NOTICE_HOST,
    target: DIRECT_MAC_NOTICE_GATEWAY_PATHS.operations,
    send: () =>
      createVersionedDirectMacNoticeGatewayClient({
        baseUrl: `https://${NOTICE_HOST}`,
        bearerToken: BEARER,
        timeoutMs: TIMEOUT_MS,
      }).submit({ synthetic: "wire" } as unknown as DirectMacNoticeGatewayRequestV1),
  },
];

describe("platform gateway senders on a real socket: a reset reused connection reaches the peer once (#1238)", () => {
  const stops: Array<() => Promise<void>> = [];
  let restoreGlobalFetch: (() => void) | undefined;
  afterEach(async () => {
    restoreGlobalFetch?.();
    restoreGlobalFetch = undefined;
    await Promise.all(stops.splice(0).map((stop) => stop()));
  });
  const resettingPeer = async (): Promise<ResetPeer> => {
    const peer = await startResetPeer(() => ({ kind: "reset" }));
    stops.push(() => peer.stop());
    return peer;
  };
  /** The gateways call the global `fetch`: route it through the double until the case ends. */
  const routeGlobalFetch = (net: LoopbackFetch): void => {
    const original = globalThis.fetch;
    globalThis.fetch = net.fetch;
    restoreGlobalFetch = () => {
      globalThis.fetch = original;
    };
  };

  it("runs under the runtime it is meant to prove (production's Bun in the CI step)", () => {
    if (process.env.OUTBOUND_WIRE_EXPECT_BUN === "1") expect(process.versions.bun).toBeTruthy();
    else expect(process.versions.node).toBeTruthy();
  });

  it.each(CASES)("$name", async ({ host, target, send }) => {
    const peer = await resettingPeer();
    await peer.warm();
    const net = loopbackFetch({ [host]: peer.port });
    routeGlobalFetch(net);

    // The reset reaches the caller as a failure, never as an accepted send.
    await expect(send()).rejects.toBeDefined();
    await settle();

    // Nothing went anywhere but the loopback peer.
    expect(net.unrouted).toEqual([]);
    // One attempt: one request left the sender, and it said "open your own connection".
    expect(net.sent).toHaveLength(1);
    expect(net.sent[0]?.method).toBe("POST");
    expect(net.sent[0]?.keepalive).toBe(false);
    // And the peer received it once: no runtime re-sent it over a reused socket.
    const arrivals = peer.to(target);
    expect(arrivals).toHaveLength(1);
    // Bun honours `keepalive: false` with a connection of its own: it must not have ridden the pooled warm-up socket.
    if (process.versions.bun) expect(arrivals[0]?.connection).not.toBe(peer.warmConnection());
  });
});
