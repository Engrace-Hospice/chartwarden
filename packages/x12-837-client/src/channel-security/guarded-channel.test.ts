import { describe, expect, it } from "vitest";
import { LocalFakeHttpClient, type LocalFakeHttpResponse } from "../testing/local-fake-http-client";
import {
  SYNTHETIC_CREDENTIAL,
  SYNTHETIC_ORIGIN,
  SYNTHETIC_PHI_VALUE,
  conformingEnforcement,
  recordingAudit,
  syntheticCredentials,
  syntheticQualifiedProfile,
  syntheticRequest,
} from "../testing/synthetic-channel";
import { ChannelRefusal, type TransmissionSecurityProfile } from "./contract";
import { EPISODE_ALERT_DDE_CHANNEL } from "./episode-alert-channel-profiles";
import {
  type ChannelAuditEvent,
  type ChannelAuditSink,
  type CredentialSource,
  type GuardedChannelDeps,
  type SecureHttpTransport,
  createGuardedChannel,
} from "./guarded-channel";

interface Rig {
  readonly deps: GuardedChannelDeps;
  readonly client: LocalFakeHttpClient;
  readonly events: ChannelAuditEvent[];
  readonly order: string[];
}

function rig(
  responses: readonly LocalFakeHttpResponse[] = [{ status: 200, body: "ok" }],
  overrides: Partial<GuardedChannelDeps> = {},
  auditFailOn?: ChannelAuditEvent["phase"],
): Rig {
  const client = new LocalFakeHttpClient(responses);
  const order: string[] = [];
  const { sink, events } = recordingAudit(auditFailOn);
  const audit: ChannelAuditSink = {
    record: (event) => {
      order.push(`audit:${event.phase}`);
      return sink.record(event);
    },
  };
  const transport: SecureHttpTransport = {
    fetch: (input, init) => {
      order.push("fetch");
      return client.fetch(input, init);
    },
    enforcement: conformingEnforcement(),
  };
  return {
    client,
    events,
    order,
    deps: {
      profile: syntheticQualifiedProfile(),
      configuredBaseUrl: SYNTHETIC_ORIGIN,
      transport,
      credentials: syntheticCredentials,
      audit,
      ...overrides,
    },
  };
}

describe("a send that meets the contract", () => {
  it("audits the intent, then calls with the enforced options, then audits the outcome", async () => {
    const r = rig();
    const result = await createGuardedChannel(r.deps).send(syntheticRequest());

    expect(result).toEqual({ ok: true, status: 200, bodyText: "ok", outcomeAuditWritten: true });
    expect(r.order).toEqual(["audit:intent", "fetch", "audit:outcome"]);
    const sent = r.client.requests[0];
    expect(sent?.url).toBe(`${SYNTHETIC_ORIGIN}/v1/check`);
    expect(sent?.method).toBe("POST");
    expect(sent?.redirect).toBe("error");
    expect(sent?.headers.get("authorization")).toBe(`Bearer ${SYNTHETIC_CREDENTIAL}`);
    expect(sent?.headers.get("idempotency-key")).toBe("synthetic:op:0001");
    expect(String(sent?.body)).toContain(SYNTHETIC_PHI_VALUE);
  });

  it("resolves the path under a configured base path, never above it", async () => {
    const r = rig([{ status: 200, body: "ok" }], {
      configuredBaseUrl: `${SYNTHETIC_ORIGIN}/api/v2`,
    });
    await createGuardedChannel(r.deps).send(syntheticRequest());

    expect(r.client.requests[0]?.url).toBe(`${SYNTHETIC_ORIGIN}/api/v2/v1/check`);
  });

  it("never records a value or the credential: audit rows carry names and ids only", async () => {
    const r = rig();
    const result = await createGuardedChannel(r.deps).send(syntheticRequest());
    const trail = JSON.stringify([r.events, result]);

    expect(trail).not.toContain(SYNTHETIC_PHI_VALUE);
    expect(trail).not.toContain(SYNTHETIC_CREDENTIAL);
    expect(r.events[0]).toMatchObject({
      phase: "intent",
      channelId: "synthetic.channel",
      correlationId: "synthetic:op:0001",
      fieldNames: ["subjectId", "serviceDate"],
    });
    expect(r.events[1]).toMatchObject({ phase: "outcome", result: "http_status", httpStatus: 200 });
  });

  it("bounds the call with a timeout signal and never retries", async () => {
    const r = rig([{ status: 200, body: "ok" }]);
    let signal: AbortSignal | null | undefined;
    let keepalive: boolean | undefined;
    const transport: SecureHttpTransport = {
      fetch: (input, init) => {
        signal = init?.signal;
        keepalive = init?.keepalive;
        return r.client.fetch(input, init);
      },
      enforcement: conformingEnforcement(),
    };
    await createGuardedChannel({ ...r.deps, transport }).send(syntheticRequest());
    expect(signal).toBeInstanceOf(AbortSignal);
    // #1238: a reused keep-alive connection lets Bun 1.3.5 re-send a POST by itself; keepalive:false leaves none to re-send on.
    expect(keepalive).toBe(false);
    expect(r.client.requests).toHaveLength(1);
  });

  it.each([401, 403, 409, 500])(
    "a %i answer is a failure (never ok), its body is never read, and the status is audited",
    async (status) => {
      const r = rig([{ status, body: `echo ${SYNTHETIC_PHI_VALUE}` }]);
      const result = await createGuardedChannel(r.deps).send(syntheticRequest());

      expect(result).toEqual({
        ok: false,
        code: "CHANNEL_HTTP_STATUS",
        mayHaveBeenSent: true,
        refusals: [],
        httpStatus: status,
        outcomeAuditWritten: true,
      });
      expect(JSON.stringify([result, r.events])).not.toContain(SYNTHETIC_PHI_VALUE);
      expect(r.events[1]).toMatchObject({ phase: "outcome", httpStatus: status });
    },
  );

  it("a GET carries no body and no fields", async () => {
    const r = rig([{ status: 200, body: "ok" }]);
    const result = await createGuardedChannel(r.deps).send(
      syntheticRequest({ method: "GET", fields: {}, path: "v1/status" }),
    );

    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(r.client.requests[0]?.method).toBe("GET");
    expect(r.client.requests[0]?.body).toBeUndefined();
    expect(r.events[0]).toMatchObject({ phase: "intent", fieldNames: [] });
  });
});

describe("nothing is sent by default and every missing prerequisite refuses before the wire", () => {
  it("building a channel sends nothing", () => {
    const r = rig();
    createGuardedChannel(r.deps);
    expect(r.client.requests).toHaveLength(0);
    expect(r.events).toHaveLength(0);
  });

  it("the Episode Alert DDE channel, with no verified configuration, refuses", async () => {
    const r = rig([{ status: 200, body: "ok" }], {
      profile: EPISODE_ALERT_DDE_CHANNEL,
      configuredBaseUrl: SYNTHETIC_ORIGIN,
    });
    const result = await createGuardedChannel(r.deps).send(syntheticRequest());

    expect(result).toMatchObject({
      ok: false,
      code: ChannelRefusal.NOT_QUALIFIED,
      mayHaveBeenSent: false,
    });
    expect(r.client.requests).toHaveLength(0);
    expect(r.events).toHaveLength(0);
  });

  const credentialsOf = (unseal: CredentialSource["unseal"]): CredentialSource => ({ unseal });
  type Refusal = readonly [
    name: string,
    deps: (r: Rig) => Partial<GuardedChannelDeps>,
    request: Parameters<typeof syntheticRequest>[0],
    code: string,
  ];
  const refusals: readonly Refusal[] = [
    [
      "an unqualified profile",
      () => ({ profile: syntheticQualifiedProfile({ qualification: null }) }),
      {},
      ChannelRefusal.NOT_QUALIFIED,
    ],
    [
      "a configured origin that is not the approved one",
      () => ({ configuredBaseUrl: "https://other-vendor.invalid" }),
      {},
      ChannelRefusal.ORIGIN_MISMATCH,
    ],
    [
      "a transport that declares nothing",
      (r) => ({ transport: { ...r.deps.transport, enforcement: null } }),
      {},
      ChannelRefusal.TLS_NOT_ENFORCED,
    ],
    [
      "a transport that enforces a weaker TLS floor",
      (r) => ({
        transport: {
          ...r.deps.transport,
          enforcement: conformingEnforcement({ tlsMinVersion: "TLSv1.2" }),
        },
      }),
      {},
      ChannelRefusal.TLS_NOT_ENFORCED,
    ],
    [
      "a transport that does not verify the server certificate",
      (r) => ({
        transport: {
          ...r.deps.transport,
          enforcement: conformingEnforcement({ verifyServerCertificate: false }),
        },
      }),
      {},
      ChannelRefusal.TLS_NOT_ENFORCED,
    ],
    [
      "no credential source",
      () => ({ credentials: null }),
      {},
      ChannelRefusal.CREDENTIAL_UNAVAILABLE,
    ],
    [
      "a credential that cannot be unsealed",
      () => ({ credentials: credentialsOf(() => Promise.reject(new Error("key ring down"))) }),
      {},
      ChannelRefusal.CREDENTIAL_UNAVAILABLE,
    ],
    [
      "an empty credential",
      () => ({ credentials: credentialsOf(() => Promise.resolve("")) }),
      {},
      ChannelRefusal.CREDENTIAL_UNAVAILABLE,
    ],
    [
      "a credential source that returns a non-string",
      () => ({ credentials: credentialsOf(() => Promise.resolve(undefined as unknown as string)) }),
      {},
      ChannelRefusal.CREDENTIAL_UNAVAILABLE,
    ],
    [
      "a transport that declares an unrecognised TLS version",
      (r) => ({
        transport: {
          ...r.deps.transport,
          enforcement: conformingEnforcement({
            tlsMinVersion: "TLSv1.1" as unknown as TransmissionSecurityProfile["tlsMinVersion"],
          }),
        },
      }),
      {},
      ChannelRefusal.TLS_NOT_ENFORCED,
    ],
    ["no audit sink", () => ({ audit: null }), {}, ChannelRefusal.AUDIT_UNAVAILABLE],
    [
      "an operation the profile does not declare",
      () => ({}),
      { operation: "other.operation" },
      ChannelRefusal.OPERATION_NOT_ALLOWED,
    ],
    [
      "a GET that carries fields (they would be audited but never sent)",
      () => ({}),
      { method: "GET" },
      ChannelRefusal.INVALID_REQUEST,
    ],
    [
      "a path with a tab that hides a traversal from the URL parser",
      () => ({}),
      { path: "v1/\t../admin" },
      ChannelRefusal.INVALID_REQUEST,
    ],
    [
      "an idempotency key that is an MBI-shaped value",
      () => ({}),
      { idempotencyKey: SYNTHETIC_PHI_VALUE },
      ChannelRefusal.INVALID_REQUEST,
    ],
    [
      "an idempotency key that is an SSN-shaped value",
      () => ({}),
      { idempotencyKey: "900-12-3456" },
      ChannelRefusal.INVALID_REQUEST,
    ],
    [
      "an idempotency key that is an SSN-shaped value with dot separators",
      () => ({}),
      { idempotencyKey: "900.12.3456" },
      ChannelRefusal.INVALID_REQUEST,
    ],
    [
      "a payload field outside the allowlist",
      () => ({}),
      { fields: { subjectId: SYNTHETIC_PHI_VALUE, extra: "x" } },
      ChannelRefusal.FIELD_NOT_ALLOWED,
    ],
    ["an empty payload", () => ({}), { fields: {} }, ChannelRefusal.FIELD_NOT_ALLOWED],
    ["an absolute path", () => ({}), { path: "/v1/check" }, ChannelRefusal.INVALID_REQUEST],
    [
      "a path that changes origin",
      () => ({}),
      { path: "https://evil.invalid/x" },
      ChannelRefusal.INVALID_REQUEST,
    ],
    ["a path with traversal", () => ({}), { path: "v1/../admin" }, ChannelRefusal.INVALID_REQUEST],
    ["a path with a query", () => ({}), { path: "v1/check?x=1" }, ChannelRefusal.INVALID_REQUEST],
    ["no idempotency key", () => ({}), { idempotencyKey: "" }, ChannelRefusal.INVALID_REQUEST],
    [
      "an unsafe operation code",
      () => ({}),
      { operation: "Check Eligibility" },
      ChannelRefusal.INVALID_REQUEST,
    ],
    ["no organization", () => ({}), { organizationId: " " }, ChannelRefusal.INVALID_REQUEST],
  ];

  it.each(refusals)(
    "refuses %s without sending or auditing",
    async (_name, make, request, code) => {
      const r = rig();
      const result = await createGuardedChannel({ ...r.deps, ...make(r) }).send(
        syntheticRequest(request),
      );

      expect(result).toMatchObject({
        ok: false,
        code,
        mayHaveBeenSent: false,
        outcomeAuditWritten: null,
      });
      expect(r.client.requests).toHaveLength(0);
      expect(r.events).toHaveLength(0);
    },
  );

  it("refuses, and sends nothing, when the intent audit row cannot be written", async () => {
    const r = rig([{ status: 200, body: "ok" }], {}, "intent");
    const result = await createGuardedChannel(r.deps).send(syntheticRequest());

    expect(result).toMatchObject({
      ok: false,
      code: ChannelRefusal.AUDIT_UNAVAILABLE,
      mayHaveBeenSent: false,
    });
    expect(r.client.requests).toHaveLength(0);
  });

  it("reports every unmet contract requirement, not only the first", async () => {
    const r = rig([], {
      profile: syntheticQualifiedProfile({ authMethod: null, qualification: null }),
    });
    const result = await createGuardedChannel(r.deps).send(syntheticRequest());

    expect(result).toMatchObject({
      ok: false,
      refusals: [ChannelRefusal.NOT_QUALIFIED, ChannelRefusal.AUTH_METHOD],
    });
  });

  it("re-assesses the contract on every send (a profile cannot be weakened after building)", async () => {
    let profile: TransmissionSecurityProfile = syntheticQualifiedProfile();
    const r = rig([{ status: 200, body: "ok" }]);
    const channel = createGuardedChannel({
      ...r.deps,
      get profile() {
        return profile;
      },
    });
    expect((await channel.send(syntheticRequest())).ok).toBe(true);
    profile = syntheticQualifiedProfile({ authMethod: null });
    expect(await channel.send(syntheticRequest())).toMatchObject({
      ok: false,
      code: ChannelRefusal.AUTH_METHOD,
    });
    expect(r.client.requests).toHaveLength(1);
  });
});

describe("failures after the call began", () => {
  it("a transport error is reported as possibly sent, audited, and never echoed", async () => {
    const r = rig();
    const transport: SecureHttpTransport = {
      fetch: () => Promise.reject(new Error(`connect failed for ${SYNTHETIC_PHI_VALUE}`)),
      enforcement: conformingEnforcement(),
    };
    const result = await createGuardedChannel({ ...r.deps, transport }).send(syntheticRequest());

    expect(result).toEqual({
      ok: false,
      code: "CHANNEL_TRANSPORT_ERROR",
      mayHaveBeenSent: true,
      refusals: [],
      httpStatus: null,
      outcomeAuditWritten: true,
    });
    expect(JSON.stringify([result, r.events])).not.toContain(SYNTHETIC_PHI_VALUE);
    expect(r.events[1]).toMatchObject({
      phase: "outcome",
      result: "transport_error",
      httpStatus: null,
    });
  });

  it("an oversized 2xx body is refused, not truncated", async () => {
    const r = rig([{ status: 200, body: "x".repeat(1_000_001) }]);
    const result = await createGuardedChannel(r.deps).send(syntheticRequest());

    expect(result).toMatchObject({
      ok: false,
      code: "CHANNEL_RESPONSE_TOO_LARGE",
      mayHaveBeenSent: true,
    });
    expect(r.events[1]).toMatchObject({ result: "response_too_large", httpStatus: 200 });
  });

  it("an unreadable 2xx body is refused", async () => {
    const r = rig([{ status: 200, body: new Uint8Array([0xff, 0xfe, 0xfd]) }]);
    const result = await createGuardedChannel(r.deps).send(syntheticRequest());

    expect(result).toMatchObject({
      ok: false,
      code: "CHANNEL_RESPONSE_UNREADABLE",
      mayHaveBeenSent: true,
    });
  });

  it("a failed outcome audit write is reported, not swallowed", async () => {
    const r = rig([{ status: 200, body: "ok" }], {}, "outcome");
    const result = await createGuardedChannel(r.deps).send(syntheticRequest());

    expect(result).toEqual({ ok: true, status: 200, bodyText: "ok", outcomeAuditWritten: false });
    expect(r.events).toHaveLength(1);
  });
});
