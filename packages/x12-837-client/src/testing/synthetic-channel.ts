// Test support for the transmission-security contract: a SYNTHETIC, fully declared profile and the fakes around it. Nothing
// here is a vendor's interface: the origin is a reserved `.invalid` name (RFC 6761, it can never resolve), the field names
// and header are invented, and the "credential" is a placeholder. Never used outside tests.
import type {
  TransmissionSecurityProfile,
  TransportEnforcement,
} from "../channel-security/contract";
import type {
  ChannelAuditEvent,
  ChannelAuditSink,
  ChannelSendRequest,
  CredentialSource,
} from "../channel-security/guarded-channel";

export const SYNTHETIC_ORIGIN = "https://fake-vendor.invalid";
export const SYNTHETIC_CREDENTIAL = "synthetic-credential-not-a-secret";
export const SYNTHETIC_PHI_VALUE = "1EG4-TE5-MK73";

/** A profile that meets every requirement, built from invented values. */
export function syntheticQualifiedProfile(
  overrides: Partial<TransmissionSecurityProfile> = {},
): TransmissionSecurityProfile {
  return {
    channelId: "synthetic.channel",
    approvedOrigin: SYNTHETIC_ORIGIN,
    tlsMinVersion: "TLSv1.3",
    tls12Exception: null,
    certificatePin: { kind: "vendor_unsupported", statementRef: "synthetic-vendor-statement" },
    authMethod: "bearer_token",
    credentialStorage: "sealed_envelope",
    replayProtection: "vendor_idempotency_key",
    payloadFieldAllowlist: ["subjectId", "serviceDate"],
    nonPhiFields: ["serviceDate"],
    allowedOperations: ["synthetic.check"],
    baaRegisterId: "synthetic-vendor",
    qualification: {
      evidenceRef: "synthetic-evidence-record",
      reviewedOn: "2026-01-02",
      reviewedBy: "compliance-officer",
    },
    ...overrides,
  };
}

export function conformingEnforcement(
  overrides: Partial<TransportEnforcement> = {},
): TransportEnforcement {
  return {
    tlsMinVersion: "TLSv1.3",
    verifyServerCertificate: true,
    certificatePinEnforced: false,
    ...overrides,
  };
}

export function recordingAudit(failOn?: ChannelAuditEvent["phase"]): {
  readonly sink: ChannelAuditSink;
  readonly events: ChannelAuditEvent[];
} {
  const events: ChannelAuditEvent[] = [];
  return {
    events,
    sink: {
      record(event) {
        if (event.phase === failOn) return Promise.reject(new Error("synthetic audit failure"));
        events.push(event);
        return Promise.resolve();
      },
    },
  };
}

export const syntheticCredentials: CredentialSource = {
  unseal: () => Promise.resolve(SYNTHETIC_CREDENTIAL),
};

export function syntheticRequest(overrides: Partial<ChannelSendRequest> = {}): ChannelSendRequest {
  return {
    operation: "synthetic.check",
    organizationId: "00000000-0000-4000-8000-000000000001",
    idempotencyKey: "synthetic:op:0001",
    method: "POST",
    path: "v1/check",
    fields: { subjectId: SYNTHETIC_PHI_VALUE, serviceDate: "2026-10-01" },
    serialize: (fields) => JSON.stringify(fields),
    buildHeaders: (credential, idempotencyKey) => ({
      Authorization: `Bearer ${credential}`,
      "Idempotency-Key": idempotencyKey,
    }),
    ...overrides,
  };
}
