import { describe, expect, it } from "vitest";
import {
  type LocalProvisioningPrerequisites,
  M34LocalProvisioningError,
  createLocalInvitationDelivery,
  m34ProvisionJobCapabilities,
  resolveLocalProvisioning,
} from "./local-provisioning";
import { assertM34JobCapability, enableM34JobCapability } from "./wiring";

const TOKEN = "tok-9f2c1d7e4b8a6035";
const URL_WITH_TOKEN = `https://app.chartwarden.invalid/tenant-invite/${TOKEN}`;
const INPUT = {
  to: "admin@clinic.example",
  inviteeFullName: "Ada Admin",
  invitationUrl: URL_WITH_TOKEN,
  expiresAt: new Date("2026-12-27T12:00:00.000Z"),
};

function recordingTransport(failWith?: Error) {
  const sent: Array<{ to: string; subject: string; text: string }> = [];
  return {
    sent,
    transport: {
      async send(message: { to: string; subject: string; text: string }) {
        if (failWith) throw failWith;
        sent.push(message);
      },
    },
  };
}

describe("createLocalInvitationDelivery", () => {
  it("sends exactly one neutral email to the first admin carrying the https link", async () => {
    const { sent, transport } = recordingTransport();
    const delivery = createLocalInvitationDelivery({
      transport,
      acceptBaseUrl: "https://app.chartwarden.invalid/tenant-invite",
    });

    await delivery.send(INPUT);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("admin@clinic.example");
    expect(sent[0]?.text).toContain(URL_WITH_TOKEN);
    expect(sent[0]?.text).toContain("expires Sun, 27 Dec 2026 12:00:00 GMT");
    // Neutral: no tenant, invitee name or clinical wording in the subject or body.
    expect(`${sent[0]?.subject}\n${sent[0]?.text}`).not.toMatch(/Ada|patient|hospice|clinic/i);
  });

  it("exposes the configured accept base and the per-organization lookup unchanged", async () => {
    const lookup = async () => "https://tenant.chartwarden.invalid/tenant-invite";
    const delivery = createLocalInvitationDelivery({
      transport: recordingTransport().transport,
      acceptBaseUrl: "https://app.chartwarden.invalid/tenant-invite",
      acceptBaseUrlFor: lookup,
    });
    expect(delivery.acceptBaseUrl).toBe("https://app.chartwarden.invalid/tenant-invite");
    expect(delivery.acceptBaseUrlFor).toBe(lookup);
  });

  it("refuses a non-https accept base at construction", () => {
    expect(() =>
      createLocalInvitationDelivery({
        transport: recordingTransport().transport,
        acceptBaseUrl: "http://app.chartwarden.invalid/tenant-invite",
      }),
    ).toThrowError(M34LocalProvisioningError);
  });

  it.each([
    ["a plain-http link", { invitationUrl: `http://app.chartwarden.invalid/i/${TOKEN}` }],
    [
      "a link with credentials",
      { invitationUrl: `https://u:p@app.chartwarden.invalid/i/${TOKEN}` },
    ],
    ["a non-URL link", { invitationUrl: "not a url" }],
    ["a recipient with a line break", { to: "a@b.example\nBcc: x@y.example" }],
    ["a recipient that is not an address", { to: "not-an-address" }],
    ["a recipient list", { to: "a@b.example,c@d.example" }],
    ["an invalid expiry", { expiresAt: new Date(Number.NaN) }],
  ])("refuses %s before anything is sent", async (_label, override) => {
    const { sent, transport } = recordingTransport();
    const delivery = createLocalInvitationDelivery({
      transport,
      acceptBaseUrl: "https://app.chartwarden.invalid/tenant-invite",
    });

    const error = await delivery.send({ ...INPUT, ...override }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(M34LocalProvisioningError);
    expect((error as M34LocalProvisioningError).code).toBe("M34_LOCAL_INVITATION_INVALID");
    expect(sent).toHaveLength(0);
  });

  it("turns a transport failure into a typed error that carries a code, never the content", async () => {
    const providerFailure = new Error(
      `provider said no for admin@clinic.example with ${URL_WITH_TOKEN}`,
    );
    const { transport } = recordingTransport(providerFailure);
    const delivery = createLocalInvitationDelivery({
      transport,
      acceptBaseUrl: "https://app.chartwarden.invalid/tenant-invite",
    });

    const error = (await delivery
      .send(INPUT)
      .catch((e: unknown) => e)) as M34LocalProvisioningError;

    expect(error).toBeInstanceOf(M34LocalProvisioningError);
    expect(error.code).toBe("M34_LOCAL_INVITATION_SEND_FAILED");
    const everything = `${error.message}\n${error.stack ?? ""}\n${JSON.stringify(error)}\n${String(error.cause)}`;
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain("clinic.example");
  });
});

const ALL_PRESENT: LocalProvisioningPrerequisites = {
  redisConnection: true,
  platformDatabase: true,
  tenantKekRing: true,
  objectStorage: true,
  emailProviderBound: true,
  acceptBaseUrl: true,
};

describe("resolveLocalProvisioning", () => {
  it("is off when the switch is off, whatever else is configured", () => {
    expect(
      resolveLocalProvisioning({
        enabled: false,
        gatewayConfigured: false,
        prerequisites: ALL_PRESENT,
      }),
    ).toEqual({ kind: "off" });
    expect(
      resolveLocalProvisioning({
        enabled: false,
        gatewayConfigured: true,
        prerequisites: ALL_PRESENT,
      }),
    ).toEqual({ kind: "off" });
  });

  it("binds only when the switch and every prerequisite are present", () => {
    expect(
      resolveLocalProvisioning({
        enabled: true,
        gatewayConfigured: false,
        prerequisites: ALL_PRESENT,
      }),
    ).toEqual({ kind: "bound" });
  });

  it.each(Object.keys(ALL_PRESENT) as Array<keyof LocalProvisioningPrerequisites>)(
    "stays unbound and names the missing prerequisite when %s is absent",
    (missing) => {
      const decision = resolveLocalProvisioning({
        enabled: true,
        gatewayConfigured: false,
        prerequisites: { ...ALL_PRESENT, [missing]: false },
      });
      expect(decision).toEqual({ kind: "unbound", missing: [missing] });
    },
  );

  it("refuses to run beside a configured external gateway", () => {
    expect(() =>
      resolveLocalProvisioning({
        enabled: true,
        gatewayConfigured: true,
        prerequisites: ALL_PRESENT,
      }),
    ).toThrowError(M34LocalProvisioningError);
  });
});

describe("m34ProvisionJobCapabilities", () => {
  const BASE = {
    queueBound: true,
    platformDbBound: true,
    tenantStorageBound: true,
    destructionDbBound: true,
  };

  it("opens only tenant.provision when only the local path is bound", () => {
    expect(
      m34ProvisionJobCapabilities({
        ...BASE,
        gatewayBound: false,
        localProvisioning: { kind: "bound" },
      }),
    ).toEqual(["tenant.provision"]);
  });

  it("leaves tenant.dek_rotate and tenant.shred unbound in the capability registry", () => {
    for (const queue of m34ProvisionJobCapabilities({
      ...BASE,
      gatewayBound: false,
      localProvisioning: { kind: "bound" },
    })) {
      enableM34JobCapability(queue);
    }

    expect(() => assertM34JobCapability("tenant.provision")).not.toThrow();
    expect(() => assertM34JobCapability("tenant.dek_rotate")).toThrowError(
      /job\.tenant\.dek_rotate/,
    );
    expect(() => assertM34JobCapability("tenant.shred")).toThrowError(/job\.tenant\.shred/);
  });

  it.each([
    ["off", { kind: "off" } as const],
    ["unbound", { kind: "unbound", missing: ["objectStorage"] } as const],
  ])("opens nothing without a gateway when the local path is %s", (_label, localProvisioning) => {
    expect(
      m34ProvisionJobCapabilities({ ...BASE, gatewayBound: false, localProvisioning }),
    ).toEqual([]);
  });

  it("is unchanged with a gateway: provision, dek_rotate and (with the destruction DB) shred", () => {
    expect(
      m34ProvisionJobCapabilities({
        ...BASE,
        gatewayBound: true,
        localProvisioning: { kind: "off" },
      }),
    ).toEqual(["tenant.provision", "tenant.dek_rotate", "tenant.shred"]);
    expect(
      m34ProvisionJobCapabilities({
        ...BASE,
        destructionDbBound: false,
        gatewayBound: true,
        localProvisioning: { kind: "off" },
      }),
    ).toEqual(["tenant.provision", "tenant.dek_rotate"]);
    expect(
      m34ProvisionJobCapabilities({
        ...BASE,
        tenantStorageBound: false,
        gatewayBound: true,
        localProvisioning: { kind: "off" },
      }),
    ).toEqual(["tenant.dek_rotate", "tenant.shred"]);
  });
});
