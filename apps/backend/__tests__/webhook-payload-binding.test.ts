// The Claim.MD receipt binding key, the Claim.MD / Stripe cipher wiring, and the docs naming the webhook payload seal flag.
// All values are synthetic.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import {
  CLAIMMD_WEBHOOK_PAYLOAD_KEY_ENV,
  CLAIMMD_WEBHOOK_VENDOR,
  claimMdWebhookConfigFromEnv,
} from "../src/modules/23-billing-medicare/claimmd-webhook/config";
import { claimMdPayloadBinding } from "../src/modules/23-billing-medicare/claimmd-webhook/receipt-store";
import { loadM35StripeConfig } from "../src/modules/35-subscription/billing-runtime/stripe-config";

const KEY_B64 = Buffer.alloc(32, 0x41).toString("base64");
const runner = (async () => undefined) as never;
const squash = (text: string) => text.replace(/\s+/g, " ");

describe("claimMdPayloadBinding", () => {
  it("separates every part of the natural key, whatever the values", () => {
    const keys = [
      claimMdPayloadBinding("test", "99999", "e1"),
      claimMdPayloadBinding("production", "99999", "e1"),
      claimMdPayloadBinding("test", "88888", "e1"),
      claimMdPayloadBinding("test", "99999", "e2"),
      claimMdPayloadBinding("test", "", "99999e1"),
      claimMdPayloadBinding("test", "99999e", "1"),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("is never empty, even when the account number is", () => {
    expect(claimMdPayloadBinding("test", "", "e1").length).toBeGreaterThan(0);
  });
});

describe("webhook payload cipher wiring", () => {
  const claimEnv = {
    CLAIMMD_WEBHOOK_ENABLED: "true",
    CLAIMMD_ACCOUNT_KEY: "synthetic-account-key",
    CLAIMMD_ACCOUNT_USAGE: "test",
    [CLAIMMD_WEBHOOK_PAYLOAD_KEY_ENV]: KEY_B64,
  };

  it("writes the old format by default and the bound one when the flag says so, for Claim.MD", () => {
    const legacy = claimMdWebhookConfigFromEnv(claimEnv, runner).bound?.cipher;
    const bound = claimMdWebhookConfigFromEnv(
      { ...claimEnv, [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: "bound" },
      runner,
    ).bound?.cipher;
    expect(legacy?.encrypt("{}", "evt").ciphertext.startsWith("v1.")).toBe(true);
    expect(bound?.encrypt("{}", "evt").ciphertext.startsWith("v2.")).toBe(true);
  });

  it("writes the old format by default and the bound one when the flag says so, for Stripe", () => {
    const base = { M35_WEBHOOK_PAYLOAD_KEY: KEY_B64 } as NodeJS.ProcessEnv;
    const legacy = loadM35StripeConfig(base).cipher;
    const bound = loadM35StripeConfig({
      ...base,
      [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: "bound",
    }).cipher;
    expect(legacy?.encrypt("{}", "evt").ciphertext.startsWith("v1.")).toBe(true);
    expect(bound?.encrypt("{}", "evt").ciphertext.startsWith("v2.")).toBe(true);
  });

  it("does not open one vendor's bound payload as the other's, even under the same key bytes", () => {
    const env = { [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: "bound" };
    const claim = claimMdWebhookConfigFromEnv({ ...claimEnv, ...env }, runner).bound?.cipher;
    const stripe = loadM35StripeConfig({
      ...env,
      M35_WEBHOOK_PAYLOAD_KEY: KEY_B64,
    } as NodeJS.ProcessEnv).cipher;
    const sealed = claim?.encrypt("{}", "evt").ciphertext ?? "";
    expect(() => stripe?.decrypt(sealed, "evt")).toThrow("sealed envelope could not be opened");
    expect(CLAIMMD_WEBHOOK_VENDOR).toBe("claimmd");
  });

  it("refuses to build either cipher on a typo in the flag", () => {
    const typo = { [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: "bund" };
    expect(() => claimMdWebhookConfigFromEnv({ ...claimEnv, ...typo }, runner)).toThrow(
      WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV,
    );
    expect(() =>
      loadM35StripeConfig({ ...typo, M35_WEBHOOK_PAYLOAD_KEY: KEY_B64 } as NodeJS.ProcessEnv),
    ).toThrow(WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV);
  });
});

describe("docs", () => {
  const read = (...parts: string[]) => readFileSync(join(__dirname, "../../..", ...parts), "utf8");
  const RUNBOOK = squash(read("docs/architecture/CHARTWARDEN_OPS_RUNBOOK_v0.1.md"));

  it("the runbook names the flag, both tables and both formats", () => {
    expect(RUNBOOK).toContain("Stored webhook payloads");
    for (const needle of [
      WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV,
      "claimmd_webhook_event.payload_cipher",
      "stripe_webhook_event.payload_ciphertext",
      "`v1.<iv>.<tag>.<ciphertext>`",
      "`v2.<envelope>`",
    ]) {
      expect(RUNBOOK).toContain(needle);
    }
  });

  it("the two read-side settings are named by the runbook, the ADR, both env examples and the compose allow-list", () => {
    const compose = read("deploy/production/compose.yml");
    for (const name of ["WEBHOOK_PAYLOAD_ACCEPT_V1", "STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS"]) {
      expect(RUNBOOK).toContain(name);
      expect(read("docs/adr/ADR-0117-symmetric-encryption-primitive-and-hybrid-tls.md")).toContain(
        name,
      );
      expect(read(".env.example")).toContain(name);
      expect(read("deploy/production/.env.production.example")).toContain(`# ${name}=`);
      expect(compose).toMatch(new RegExp(`^ {2}${name}:$`, "m"));
    }
  });

  it("the ADR amendment, the env examples and the production template name the flag", () => {
    expect(read("docs/adr/ADR-0117-symmetric-encryption-primitive-and-hybrid-tls.md")).toContain(
      WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV,
    );
    expect(read(".env.example")).toContain(WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV);
    expect(read("deploy/production/.env.production.example")).toContain(
      `# ${WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV}=legacy`,
    );
  });
});
