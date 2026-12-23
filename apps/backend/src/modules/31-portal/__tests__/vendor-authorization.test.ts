// Vendor media authorization: deny by default; every allow path needs an explicit, environment-scoped fact.
import { describe, expect, it } from "vitest";
import {
  type MediaVendorUse,
  readBundledRegister,
  vendorDenial,
} from "../telehealth/vendor-authorization";
import { signedAgreement, syntheticRegister } from "./vendor-register-fixture";

const TODAY = new Date("2026-10-08T12:00:00.000Z");

const DAILY: MediaVendorUse = {
  agreementIds: ["daily-co"],
  endpoint: "https://api.daily.co/v1",
  authorizedDomains: ["daily.co"],
};
const SELF_HOSTED: MediaVendorUse = {
  agreementIds: ["synthetic-media-host", "synthetic-relay"],
  endpoint: "wss://media.hospice.example.test",
  authorizedDomains: ["media.hospice.example.test"],
};

const PHI_ENV = { NODE_ENV: "production", TELEHEALTH_PRODUCTION_PHI_ENABLED: "true" };
const SYNTHETIC_ENV = { NODE_ENV: "test", TELEHEALTH_SYNTHETIC_ONLY: "true" };

const signedDaily = () => syntheticRegister({ "daily-co": signedAgreement() });
const pendingDaily = () => syntheticRegister({ "daily-co": { kind: "baa", status: "pending" } });

describe("vendorDenial - environment scope", () => {
  it("allows a signed, in-force agreement with the deployment switch on", () => {
    expect(vendorDenial(DAILY, PHI_ENV, signedDaily, TODAY)).toBeNull();
  });

  it.each([
    ["switch absent", { NODE_ENV: "production" }],
    ["switch mistyped", { NODE_ENV: "production", TELEHEALTH_PRODUCTION_PHI_ENABLED: "TRUE" }],
    ["non-production without a declaration", { NODE_ENV: "development" }],
    ["test without a declaration", { NODE_ENV: "test" }],
    ["NODE_ENV unset", {}],
  ])("denies when the %s", (_name, env) => {
    expect(vendorDenial(DAILY, env, signedDaily, TODAY)).toBe("DEPLOYMENT_SWITCH_OFF");
  });

  it.each([
    ["production", { NODE_ENV: "production", TELEHEALTH_SYNTHETIC_ONLY: "true" }],
    ["unset NODE_ENV", { TELEHEALTH_SYNTHETIC_ONLY: "true" }],
    ["mistyped NODE_ENV", { NODE_ENV: "prod", TELEHEALTH_SYNTHETIC_ONLY: "true" }],
    ["mistyped declaration", { NODE_ENV: "test", TELEHEALTH_SYNTHETIC_ONLY: "yes" }],
  ])("never exempts %s as synthetic-only", (_name, env) => {
    expect(vendorDenial(DAILY, env, pendingDaily, TODAY)).not.toBeNull();
  });

  it.each(["development", "test"])("exempts a %s run declared synthetic-only", (mode) => {
    const env = { NODE_ENV: mode, TELEHEALTH_SYNTHETIC_ONLY: "true" };
    expect(vendorDenial(DAILY, env, pendingDaily, TODAY)).toBeNull();
  });
});

describe("vendorDenial - agreement register", () => {
  const deny = (register: () => string) => vendorDenial(DAILY, PHI_ENV, register, TODAY);
  const withDaily = (patch: Record<string, unknown>, requires?: readonly string[]) => () =>
    syntheticRegister({ "daily-co": { ...signedAgreement(), ...patch } }, requires);

  it.each([
    ["pending", { status: "pending" }],
    ["not a BAA", { kind: "trading-partner" }],
    ["not yet signed", { signedOn: "2026-10-09" }],
    ["not yet effective", { effectiveOn: "2026-10-09" }],
    ["without an effective date", { effectiveOn: undefined }],
    ["expired", { expiresOn: "2026-10-07" }],
    ["dated nonsense", { effectiveOn: "2026-02-30" }],
    ["with an unreadable end date", { expiresOn: "soon" }],
    ["without phi coverage", { covers: ["zero-data-retention"] }],
    ["without a document reference", { documentRef: " " }],
    ["unconfirmed", { confirmedBy: undefined }],
  ])("denies a row that is %s", (_name, patch) => {
    expect(deny(withDaily(patch))).toBe("AGREEMENT_NOT_IN_FORCE");
  });

  // Hand-written YAML leaves dates unquoted; a loader that types them rolls 2026-09-31 over to October.
  it("denies an impossible date written unquoted", () => {
    const unquoted = () =>
      withDaily({ expiresOn: "2026-19-08" })().replace('"2026-19-08"', "2026-19-08");
    expect(deny(unquoted)).toBe("AGREEMENT_NOT_IN_FORCE");
  });

  it("is in force on its last day", () => {
    expect(deny(withDaily({ expiresOn: "2026-10-08" }))).toBeNull();
  });

  it("denies coverage short of what the row requires", () => {
    expect(deny(withDaily({}, ["zero-data-retention"]))).toBe("AGREEMENT_NOT_IN_FORCE");
  });

  it("denies a missing row, a duplicated row and a use that names no agreement", () => {
    expect(deny(() => syntheticRegister({ other: signedAgreement() }))).toBe(
      "AGREEMENT_NOT_IN_FORCE",
    );
    const row = { id: "daily-co", agreement: signedAgreement() };
    expect(deny(() => JSON.stringify({ vendors: [row, row] }))).toBe("AGREEMENT_NOT_IN_FORCE");
    expect(vendorDenial({ ...DAILY, agreementIds: [] }, PHI_ENV, signedDaily, TODAY)).toBe(
      "AGREEMENT_NOT_IN_FORCE",
    );
  });

  it.each([
    ["throws", () => readMissingFile()],
    ["is not YAML", () => "vendors: [unterminated"],
    ["is empty", () => ""],
    ["has no vendor list", () => "owner: privacy-officer"],
  ])("fails closed when the register %s", (_name, register) => {
    expect(deny(register)).toBe("AGREEMENT_UNREADABLE");
  });

  it("reads the register that ships with the repository", () => {
    const today = new Date();
    expect(vendorDenial(DAILY, PHI_ENV, readBundledRegister, today)).not.toBe(
      "AGREEMENT_UNREADABLE",
    );
  });
});

function readMissingFile(): string {
  throw new Error("ENOENT");
}

describe("vendorDenial - endpoints", () => {
  const at = (endpoint: string, env: Record<string, string> = PHI_ENV) =>
    vendorDenial({ ...DAILY, endpoint }, env, signedDaily, TODAY);

  it.each([
    "wss://synthetic-project.livekit.cloud",
    "https://synthetic-project.livekit.cloud/twirp",
    "WSS://Synthetic-Project.LiveKit.Cloud.:443",
    "https://synthetic.region.production.livekit.cloud",
    "turns://synthetic-project.turn.livekit.cloud",
    "https://livekit.cloud",
    "https://user@synthetic-project.livekit.cloud",
    "https://cloud-api.livekit.io",
    "https://synthetic-project%2Elivekit%2Ecloud",
    "synthetic-project.livekit.cloud",
    "",
  ])("refuses %j in every environment", (endpoint) => {
    expect(at(endpoint)).toBe("ENDPOINT_PROHIBITED");
    expect(at(endpoint, SYNTHETIC_ENV)).toBe("ENDPOINT_PROHIBITED");
  });

  it.each([
    "http://api.daily.co/v1",
    "https://api.daily.co.example.test/v1",
    "https://notdaily.co/v1",
    "https://api.daily.co@example.test/v1",
  ])("refuses %j where PHI is permitted", (endpoint) => {
    expect(at(endpoint)).toBe("ENDPOINT_NOT_AUTHORIZED");
  });

  it("lets a synthetic-only run point at a local stub", () => {
    expect(at("http://127.0.0.1:4010/v1", SYNTHETIC_ENV)).toBeNull();
  });
});

describe("vendorDenial - self-hosted media", () => {
  const signedHosting = () =>
    syntheticRegister({
      "synthetic-media-host": signedAgreement(),
      "synthetic-relay": signedAgreement(),
    });

  it("allows the configured endpoint once every hosting agreement is in force", () => {
    expect(vendorDenial(SELF_HOSTED, PHI_ENV, signedHosting, TODAY)).toBeNull();
  });

  it("denies while one hosting agreement is pending", () => {
    const register = () =>
      syntheticRegister({
        "synthetic-media-host": signedAgreement(),
        "synthetic-relay": { kind: "baa", status: "pending" },
      });
    expect(vendorDenial(SELF_HOSTED, PHI_ENV, register, TODAY)).toBe("AGREEMENT_NOT_IN_FORCE");
  });

  it("denies an endpoint other than the authorized one", () => {
    const use = { ...SELF_HOSTED, endpoint: "wss://other.example.test" };
    expect(vendorDenial(use, PHI_ENV, signedHosting, TODAY)).toBe("ENDPOINT_NOT_AUTHORIZED");
  });
});
