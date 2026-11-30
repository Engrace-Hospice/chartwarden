import { describe, expect, it } from "vitest";
import {
  SYNTHETIC_ORIGIN,
  conformingEnforcement,
  syntheticQualifiedProfile,
} from "../testing/synthetic-channel";
import {
  ChannelRefusal,
  type TransmissionSecurityProfile,
  assertChannelMayBind,
  assessBinding,
  assessProfile,
  assessTransport,
  isApprovableOrigin,
  phiFieldsOf,
} from "./contract";

const profile = (o: Partial<TransmissionSecurityProfile> = {}) => syntheticQualifiedProfile(o);

describe("a channel with nothing declared is refused for every requirement", () => {
  it("lists every missing fact, never a default", () => {
    const empty: TransmissionSecurityProfile = {
      channelId: "synthetic.empty",
      approvedOrigin: null,
      tlsMinVersion: null,
      tls12Exception: null,
      certificatePin: null,
      authMethod: null,
      credentialStorage: null,
      replayProtection: null,
      payloadFieldAllowlist: [],
      nonPhiFields: [],
      allowedOperations: [],
      baaRegisterId: null,
      qualification: null,
    };
    expect(assessProfile(empty)).toEqual([
      ChannelRefusal.NOT_QUALIFIED,
      ChannelRefusal.ORIGIN_NOT_APPROVED,
      ChannelRefusal.TLS_FLOOR,
      ChannelRefusal.CERT_PIN_UNDECIDED,
      ChannelRefusal.AUTH_METHOD,
      ChannelRefusal.CREDENTIAL_STORAGE,
      ChannelRefusal.REPLAY_PROTECTION,
      ChannelRefusal.PAYLOAD_ALLOWLIST,
    ]);
  });

  it("accepts a fully declared synthetic profile", () => {
    expect(assessProfile(profile())).toEqual([]);
    expect(assessBinding(profile(), SYNTHETIC_ORIGIN)).toEqual([]);
    expect(assessTransport(profile(), SYNTHETIC_ORIGIN, conformingEnforcement())).toEqual([]);
  });
});

describe("each requirement refuses on its own", () => {
  const cases: ReadonlyArray<readonly [string, Partial<TransmissionSecurityProfile>, string]> = [
    ["no qualification evidence", { qualification: null }, ChannelRefusal.NOT_QUALIFIED],
    [
      "a qualification without evidence",
      { qualification: { evidenceRef: " ", reviewedOn: "2026-01-02", reviewedBy: "role" } },
      ChannelRefusal.NOT_QUALIFIED,
    ],
    [
      "a qualification with a malformed date",
      { qualification: { evidenceRef: "e", reviewedOn: "01/02/2026", reviewedBy: "role" } },
      ChannelRefusal.NOT_QUALIFIED,
    ],
    [
      "a qualification dated on a day that does not exist",
      { qualification: { evidenceRef: "e", reviewedOn: "2026-02-31", reviewedBy: "role" } },
      ChannelRefusal.NOT_QUALIFIED,
    ],
    [
      "a qualification dated in the future",
      { qualification: { evidenceRef: "e", reviewedOn: "2099-01-01", reviewedBy: "role" } },
      ChannelRefusal.NOT_QUALIFIED,
    ],
    [
      "mutual TLS (not yet representable: the transport cannot declare a client certificate)",
      { authMethod: "mutual_tls" as unknown as TransmissionSecurityProfile["authMethod"] },
      ChannelRefusal.AUTH_METHOD,
    ],
    ["no declared operations", { allowedOperations: [] }, ChannelRefusal.PAYLOAD_ALLOWLIST],
    [
      "an operation that is not a fixed code",
      { allowedOperations: ["Check Eligibility"] },
      ChannelRefusal.PAYLOAD_ALLOWLIST,
    ],
    [
      "a duplicate operation",
      { allowedOperations: ["synthetic.check", "synthetic.check"] },
      ChannelRefusal.PAYLOAD_ALLOWLIST,
    ],
    ["no approved origin", { approvedOrigin: null }, ChannelRefusal.ORIGIN_NOT_APPROVED],
    ["TLS floor unknown", { tlsMinVersion: null }, ChannelRefusal.TLS_FLOOR],
    [
      "TLS 1.2 without a recorded exception",
      { tlsMinVersion: "TLSv1.2" },
      ChannelRefusal.TLS_FLOOR,
    ],
    [
      "TLS 1.2 with a blank exception",
      { tlsMinVersion: "TLSv1.2", tls12Exception: "  " },
      ChannelRefusal.TLS_FLOOR,
    ],
    ["certificate pin undecided", { certificatePin: null }, ChannelRefusal.CERT_PIN_UNDECIDED],
    [
      "a malformed pin",
      { certificatePin: { kind: "sha256_der", value: "abc" } },
      ChannelRefusal.CERT_PIN_UNDECIDED,
    ],
    [
      "a vendor-unsupported pin with no statement",
      { certificatePin: { kind: "vendor_unsupported", statementRef: "" } },
      ChannelRefusal.CERT_PIN_UNDECIDED,
    ],
    ["no authentication method", { authMethod: null }, ChannelRefusal.AUTH_METHOD],
    [
      "an unknown authentication method (e.g. none)",
      { authMethod: "none" as unknown as TransmissionSecurityProfile["authMethod"] },
      ChannelRefusal.AUTH_METHOD,
    ],
    ["no credential storage", { credentialStorage: null }, ChannelRefusal.CREDENTIAL_STORAGE],
    [
      "a plaintext credential store",
      {
        credentialStorage:
          "plaintext_env" as unknown as TransmissionSecurityProfile["credentialStorage"],
      },
      ChannelRefusal.CREDENTIAL_STORAGE,
    ],
    ["no replay protection", { replayProtection: null }, ChannelRefusal.REPLAY_PROTECTION],
    ["an empty payload allowlist", { payloadFieldAllowlist: [] }, ChannelRefusal.PAYLOAD_ALLOWLIST],
    [
      "a duplicate allowlist name",
      { payloadFieldAllowlist: ["subjectId", "subjectId"] },
      ChannelRefusal.PAYLOAD_ALLOWLIST,
    ],
    [
      "a cleared non-PHI field that is not in the allowlist",
      { nonPhiFields: ["somethingElse"] },
      ChannelRefusal.PAYLOAD_ALLOWLIST,
    ],
    ["PHI without a BAA row", { baaRegisterId: null }, ChannelRefusal.BAA_REQUIRED],
    [
      "an uncleared field (PHI is the default) without a BAA row",
      { nonPhiFields: [], baaRegisterId: null },
      ChannelRefusal.BAA_REQUIRED,
    ],
  ];

  it.each(cases)("%s", (_name, override, code) => {
    expect(assessProfile(profile(override))).toContain(code);
  });

  it("does not demand a BAA row only when EVERY allowlisted field is affirmatively cleared as non-PHI", () => {
    const cleared = profile({ nonPhiFields: ["subjectId", "serviceDate"], baaRegisterId: null });
    expect(phiFieldsOf(cleared)).toEqual([]);
    expect(assessProfile(cleared)).toEqual([]);
    expect(phiFieldsOf(profile())).toEqual(["subjectId"]);
  });

  it("accepts TLS 1.2 only with a recorded exception", () => {
    expect(
      assessProfile(profile({ tlsMinVersion: "TLSv1.2", tls12Exception: "decision-record-1" })),
    ).toEqual([]);
  });
});

describe("the approved origin is exact, https and a DNS name", () => {
  it.each([
    "http://fake-vendor.invalid",
    "https://fake-vendor.invalid/",
    "https://fake-vendor.invalid/path",
    "https://fake-vendor.invalid:8443",
    "https://user:pass@fake-vendor.invalid",
    "https://203.0.113.9",
    "https://[2001:db8::1]",
    "https://localhost",
    "https://api.localhost",
    "https://metadata.google.internal",
    "https://vendor.internal",
    "https://vendor.local",
    "https://fake-vendor.invalid.",
    "https://FAKE-VENDOR.invalid",
    "https://fake-vendor.invalid:443",
    "https://singlelabel",
    "ftp://fake-vendor.invalid",
    "not a url",
    "",
  ])("refuses %j", (origin) => {
    expect(isApprovableOrigin(origin)).toBe(false);
  });

  it("accepts a bare https origin", () => {
    expect(isApprovableOrigin(SYNTHETIC_ORIGIN)).toBe(true);
    expect(isApprovableOrigin(null)).toBe(false);
  });

  // CW-VM-01 baselines Semgrep's `detect-redos` hit on the DNS-name pattern as a false positive: its labels are separated by a literal dot, so a
  // failed match costs time linear in the host (about 0.5 ms at 64 KB). A quadratic pattern would take seconds here.
  it("reads a 64 KB host of every backtracking shape in milliseconds", () => {
    const LONG = 32_768;
    for (const host of [
      `${"a".repeat(2 * LONG)}!.invalid`,
      `${"a-".repeat(LONG)}.invalid`,
      `${"a.".repeat(LONG)}-`,
      `${"a.a-".repeat(LONG / 2)}-`,
      `a.${"a-".repeat(LONG)}`,
    ]) {
      const start = performance.now();
      isApprovableOrigin(`https://${host}`);
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });
});

describe("the configured destination must equal the approved origin", () => {
  it.each([
    "https://other-vendor.invalid",
    "http://fake-vendor.invalid",
    "https://fake-vendor.invalid.evil.invalid",
    "https://user:pass@fake-vendor.invalid",
    "not a url",
  ])("refuses %j", (url) => {
    expect(assessBinding(profile(), url)).toEqual([ChannelRefusal.ORIGIN_MISMATCH]);
  });

  it("accepts the origin with a base path (the path is resolved separately)", () => {
    expect(assessBinding(profile(), `${SYNTHETIC_ORIGIN}/api/v2`)).toEqual([]);
  });

  it("a factory throws naming only the refusal codes", () => {
    expect(() =>
      assertChannelMayBind(profile({ authMethod: null }), SYNTHETIC_ORIGIN, "cannot bind"),
    ).toThrow("cannot bind; transmission-security contract refused: CHANNEL_AUTH_METHOD");
    expect(() => assertChannelMayBind(profile(), SYNTHETIC_ORIGIN, "cannot bind")).not.toThrow();
  });
});

describe("the transport must declare the TLS floor and certificate verification it enforces", () => {
  it("refuses an undeclared transport", () => {
    expect(assessTransport(profile(), SYNTHETIC_ORIGIN, null)).toEqual([
      ChannelRefusal.TLS_NOT_ENFORCED,
    ]);
  });

  it.each([
    ["TLS 1.2 against a 1.3 floor", conformingEnforcement({ tlsMinVersion: "TLSv1.2" })],
    ["no declared floor", conformingEnforcement({ tlsMinVersion: null })],
    [
      "an unrecognised declared version (must not compare as fine)",
      conformingEnforcement({
        tlsMinVersion: "TLSv1.1" as unknown as TransmissionSecurityProfile["tlsMinVersion"],
      }),
    ],
    ["certificate verification off", conformingEnforcement({ verifyServerCertificate: false })],
  ])("refuses %s", (_name, enforcement) => {
    expect(assessTransport(profile(), SYNTHETIC_ORIGIN, enforcement)).toEqual([
      ChannelRefusal.TLS_NOT_ENFORCED,
    ]);
  });

  it("requires pinning to be enforced when the profile pins", () => {
    const pinned = profile({ certificatePin: { kind: "sha256_der", value: "a".repeat(64) } });
    expect(assessTransport(pinned, SYNTHETIC_ORIGIN, conformingEnforcement())).toEqual([
      ChannelRefusal.CERT_PIN_NOT_ENFORCED,
    ]);
    expect(
      assessTransport(
        pinned,
        SYNTHETIC_ORIGIN,
        conformingEnforcement({ certificatePinEnforced: true }),
      ),
    ).toEqual([]);
  });
});
