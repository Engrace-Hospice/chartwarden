// #1238 — the messaging senders (Twilio SMS and voice, Postmark alert and transactional email, Web Push, FCM) on a REAL SOCKET, against a
// peer that closes a reused keep-alive connection after it read the request and before it answered (`_loopback-reset-peer.ts`).
//
// WHY. Bun 1.3.5's `fetch` (production's runtime) silently re-sends a POST when a reused keep-alive socket is closed by the peer before
// any answer, so a patient's or clinician's text, call, email or push could arrive twice from ONE attempt, below the delivery sweep's
// retry rules. `keepalive: false` opens a fresh connection per request. See outbound-claims-wire.test.ts for the same proof on the claims
// senders and for the control that pins the hazard on Bun 1.3.5.
//
// WHAT FAILS WITHOUT THE FIX, per runtime: every runtime fails the `keepalive: false` assertion; Bun (any version) also fails the
// fresh-connection assertion; Bun 1.3.5 also sees the peer receive the attempt twice.
//
// Runs under vitest (Node) in `bun run test`, and under `bun test` in production's runtime (`bun run test:outbound-wire:bun`).
// NOT VENDOR-VERIFIED: the peer is OUR double, every body it serves is invented, and every recipient below is fictional.
import { createECDH, generateKeyPairSync, randomBytes } from "node:crypto";
import {
  type OutOfBandTransport,
  type SanitizedNotification,
  createFcmTransport,
  createPostmarkAlertEmailTransport,
  createPostmarkTransactionalEmailTransport,
  createTwilioSmsTransport,
  createTwilioVoiceTransport,
  createWebPushTransport,
  encodeNativeDestination,
} from "@chartwarden/messaging";
import { afterEach, describe, expect, it } from "vitest";
import {
  type PeerAnswer,
  type PeerRequest,
  type ResetPeer,
  loopbackFetch,
  settle,
  startResetPeer,
} from "./_loopback-reset-peer";

const TWILIO_HOST = "api.twilio.com";
const POSTMARK_HOST = "api.postmarkapp.com";
const PUSH_HOST = "push.fixture.invalid";
const FCM_HOST = "fcm.googleapis.com";
const GOOGLE_AUTH_HOST = "oauth2.googleapis.com";
const FICTIONAL_PHONE = "+15555550100";
const FICTIONAL_EMAIL = "recipient@example.test";
const ALERT_ID = "11111111-1111-4111-8111-111111111111";

/** The content-free shape a transport is handed after sanitising (generic line and an in-app link; no name, no detail). */
const NOTIFICATION: SanitizedNotification = {
  notificationDeliveryId: "nd-wire",
  short: "You have a new alert",
  deepLink: "https://app.chartwarden.example/alerts/wire",
};

const b64u = (buf: Uint8Array): string => Buffer.from(buf).toString("base64url");

/** A fresh P-256 keypair: the 65-byte public point and the 32-byte private scalar, both base64url. */
function p256(): { readonly publicKey: string; readonly privateKey: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

const vapid = p256();
const subscription = p256();
const PUSH_DESTINATION = JSON.stringify({
  endpoint: `https://${PUSH_HOST}/send/wire`,
  keys: { p256dh: subscription.publicKey, auth: b64u(randomBytes(16)) },
});
const fcmAccount = {
  project_id: "wire-project-1",
  client_email: "wire@wire-project-1.example.test",
  private_key: generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey,
};
const FCM_DESTINATION = encodeNativeDestination({
  provider: "fcm",
  token: "wire-device-token-0123456789abcdef0123456789abcdef",
  alertId: ALERT_ID,
});

const RESET: PeerAnswer = { kind: "reset" };
const GOOGLE_TOKEN_OK: PeerAnswer = {
  kind: "json",
  status: 200,
  body: { access_token: "wire-access-token-not-real", expires_in: 3600 },
};

interface SenderCase {
  readonly name: string;
  /** Vendor hosts the sender names; each is routed to the one peer. */
  readonly hosts: readonly string[];
  /** Path fragment of the one request whose single arrival is asserted. */
  readonly target: string;
  /** The peer's answer to every request, `reset` unless the sender needs an earlier call to succeed first. */
  readonly answer?: (request: PeerRequest) => PeerAnswer;
  readonly send: (fetchImpl: typeof fetch) => Promise<void>;
}

const viaTransport =
  (make: (fetchImpl: typeof fetch) => OutOfBandTransport, destination: string) =>
  async (fetchImpl: typeof fetch): Promise<void> => {
    await make(fetchImpl).send({ notification: NOTIFICATION, destination });
  };

const SENDERS: readonly SenderCase[] = [
  {
    name: "Twilio SMS (POST /2010-04-01/Accounts/<sid>/Messages.json)",
    hosts: [TWILIO_HOST],
    target: "/Messages.json",
    send: viaTransport(
      (fetchImpl) =>
        createTwilioSmsTransport({
          accountSid: "ACwirefixture0000000000000000000000",
          authToken: "wire-auth-token-not-real",
          sender: { kind: "number", from: "+15555550101" },
          fetch: fetchImpl,
        }),
      FICTIONAL_PHONE,
    ),
  },
  {
    name: "Twilio voice call (POST /2010-04-01/Accounts/<sid>/Calls.json)",
    hosts: [TWILIO_HOST],
    target: "/Calls.json",
    send: viaTransport(
      (fetchImpl) =>
        createTwilioVoiceTransport({
          accountSid: "ACwirefixture0000000000000000000000",
          authToken: "wire-auth-token-not-real",
          from: "+15555550101",
          fetch: fetchImpl,
        }),
      FICTIONAL_PHONE,
    ),
  },
  {
    name: "Postmark alert email (POST /email)",
    hosts: [POSTMARK_HOST],
    target: "/email",
    send: viaTransport(
      (fetchImpl) =>
        createPostmarkAlertEmailTransport({
          serverToken: "wire-server-token-not-real",
          from: "alerts@example.test",
          fetch: fetchImpl,
        }),
      FICTIONAL_EMAIL,
    ),
  },
  {
    name: "Postmark transactional email (POST /email, one attempt)",
    hosts: [POSTMARK_HOST],
    target: "/email",
    send: async (fetchImpl) => {
      await createPostmarkTransactionalEmailTransport({
        serverToken: "wire-server-token-not-real",
        from: "no-reply@example.test",
        fetch: fetchImpl,
        // One attempt: the transport's own retry loop would add requests of its own, which is not what this suite measures.
        maxAttempts: 1,
        sleep: async () => undefined,
      }).send({ to: FICTIONAL_EMAIL, subject: "Wire check", text: "Synthetic body" });
    },
  },
  {
    name: "Web Push (POST to the subscription endpoint)",
    hosts: [PUSH_HOST],
    target: "/send/wire",
    send: viaTransport(
      (fetchImpl) =>
        createWebPushTransport({
          vapidPublicKey: vapid.publicKey,
          vapidPrivateKey: vapid.privateKey,
          subject: "mailto:ops@example.test",
          fetch: fetchImpl,
        }),
      PUSH_DESTINATION,
    ),
  },
  {
    name: "FCM send (POST /v1/projects/<id>/messages:send, after a good token exchange)",
    hosts: [FCM_HOST, GOOGLE_AUTH_HOST],
    target: "/messages:send",
    answer: (request) => (request.path.includes("/token") ? GOOGLE_TOKEN_OK : RESET),
    send: viaTransport(
      (fetchImpl) => createFcmTransport({ serviceAccount: fcmAccount, fetch: fetchImpl }),
      FCM_DESTINATION,
    ),
  },
  {
    name: "FCM access-token exchange (POST /token)",
    hosts: [FCM_HOST, GOOGLE_AUTH_HOST],
    target: "/token",
    send: viaTransport(
      (fetchImpl) => createFcmTransport({ serviceAccount: fcmAccount, fetch: fetchImpl }),
      FCM_DESTINATION,
    ),
  },
];

describe("messaging senders on a real socket: a reset reused connection reaches the peer once (#1238)", () => {
  const stops: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
  });
  const peerFor = async (answer: SenderCase["answer"]): Promise<ResetPeer> => {
    const peer = await startResetPeer((request) => answer?.(request) ?? RESET);
    stops.push(() => peer.stop());
    return peer;
  };

  it("runs under the runtime it is meant to prove (production's Bun in the CI step)", () => {
    if (process.env.OUTBOUND_WIRE_EXPECT_BUN === "1") expect(process.versions.bun).toBeTruthy();
    else expect(process.versions.node).toBeTruthy();
  });

  it.each(SENDERS)("$name", async ({ hosts, target, answer, send }) => {
    const peer = await peerFor(answer);
    await peer.warm();
    const net = loopbackFetch(Object.fromEntries(hosts.map((host) => [host, peer.port])));

    // The reset reaches the caller as a failure (a retryable transport error), never as an accepted send.
    await expect(send(net.fetch)).rejects.toBeDefined();
    await settle();

    // Nothing went anywhere but the loopback peer.
    expect(net.unrouted).toEqual([]);
    // Every request the sender made said "open your own connection".
    expect(net.sent.length).toBeGreaterThanOrEqual(1);
    expect(net.sent.every((s) => s.method === "POST" && s.keepalive === false)).toBe(true);
    // The attempt reached the peer once: no runtime re-sent it over a reused socket.
    const arrivals = peer.to(target);
    expect(arrivals).toHaveLength(1);
    // Bun honours `keepalive: false` with a connection of its own: it must not have ridden the pooled warm-up socket.
    if (process.versions.bun) expect(arrivals[0]?.connection).not.toBe(peer.warmConnection());
  });
});
