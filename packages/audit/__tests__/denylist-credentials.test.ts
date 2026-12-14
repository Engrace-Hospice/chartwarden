// @chartwarden/audit — credential columns in write-audit images (read-side field denylist).
//
// chartwarden_audit_trigger() records a row as audit_event.before/after `to_jsonb(row)` keys: snake_case column names
// such as session tokens, password hashes, encrypted OAuth tokens, TOTP secrets and invitation/link token hashes (the
// scrub lists of migrations 1597 and 1610). The exact-key field denylist lists each of those names. Every value below is
// synthetic.
import { describe, expect, it } from "vitest";
import { AUDIT_FIELD_DENYLIST, CENSOR, redact } from "../src/index";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

/** One representative `to_jsonb(row)` per credential-bearing table: the credential keys, then the metadata that must survive. */
const IMAGES: ReadonlyArray<{
  readonly table: string;
  readonly credentials: Readonly<Record<string, unknown>>;
  readonly metadata: Readonly<Record<string, unknown>>;
}> = [
  {
    table: "account",
    credentials: {
      password_hash: "synthetic-password-hash-canary",
      access_token_encrypted: "synthetic-access-token-canary",
      refresh_token_encrypted: "synthetic-refresh-token-canary",
      id_token: "synthetic-id-token-canary",
    },
    metadata: { id: "acc-1", user_id: USER, provider_id: "credential", created_at: "2026-06-01" },
  },
  {
    table: "session",
    credentials: { token: "synthetic-session-token-canary" },
    metadata: { id: "ses-1", user_id: USER, expires_at: "2026-06-02", active_organization_id: ORG },
  },
  {
    table: "two_factor",
    credentials: {
      secret_encrypted: "synthetic-totp-secret-canary",
      backup_codes_encrypted: [{ hash: "synthetic-recovery-code-canary" }],
    },
    metadata: { id: "tf-1", user_id: USER, verified: true },
  },
  {
    table: "organization_invitation",
    credentials: { token_hash: "synthetic-invitation-hash-canary" },
    metadata: { id: "inv-1", organization_id: ORG, status: "pending", expires_at: "2026-06-09" },
  },
  {
    table: "auditor_magic_link",
    credentials: { token_hash: "synthetic-magic-link-hash-canary" },
    metadata: { id: "ml-1", organization_id: ORG, engagement_id: "eng-1", consumed_at: null },
  },
  {
    table: "collaborator_link",
    credentials: { token_hash: "synthetic-collaborator-hash-canary" },
    metadata: { id: "cl-1", organization_id: ORG, kind: "funeral_home", use_count: 0, max_uses: 1 },
  },
  {
    table: "tenant_signup_token",
    credentials: { token_hash: "synthetic-signup-hash-canary" },
    metadata: { id: "st-1", token_purpose: "signup", expires_at: "2026-06-09" },
  },
  {
    table: "delivery_endpoint",
    credentials: { verification_token_hash: "synthetic-verification-hash-canary" },
    metadata: { id: "de-1", user_id: USER, channel: "push", verification_status: "pending" },
  },
  {
    table: "provider_entity",
    credentials: { tax_id_encrypted: "synthetic-sealed-identifier-canary" },
    metadata: { id: "pe-1", organization_id: ORG, ccn: "123456", legal_name: "Provider A", status: "active" },
  },
];

describe("redact() — credential columns of write-audit images", () => {
  it.each(IMAGES)("$table: censors every credential key and keeps the other columns", (image) => {
    const row = { ...image.metadata, ...image.credentials };

    const out = redact(row) as Record<string, unknown>;

    for (const key of Object.keys(image.credentials)) expect(out[key]).toBe(CENSOR);
    expect(out).toMatchObject(image.metadata);
    expect(JSON.stringify(out)).not.toContain("canary");
  });

  it.each(IMAGES)("$table: censors the credential keys of a before/after pair and of a nested image", (image) => {
    const row = { ...image.metadata, ...image.credentials };
    // Distinct copies: redact() collapses a repeated reference to CIRCULAR, which would hide the nested case.
    const event = { before: row, after: { ...row }, context: { images: [{ ...row }] } };

    const out = redact(event);

    expect(JSON.stringify(out)).not.toContain("canary");
    for (const key of Object.keys(image.credentials)) {
      expect((out.before as Record<string, unknown>)[key]).toBe(CENSOR);
      expect((out.after as Record<string, unknown>)[key]).toBe(CENSOR);
      expect((out.context.images[0] as Record<string, unknown>)[key]).toBe(CENSOR);
    }
  });

  it("matches the camelCase form an app-built snapshot uses, whatever its case", () => {
    const out = redact({
      accessTokenEncrypted: "x",
      refreshTokenEncrypted: "x",
      idToken: "x",
      secretEncrypted: "x",
      backupCodesEncrypted: "x",
      tokenHash: "x",
      verificationTokenHash: "x",
      taxIdEncrypted: "x",
      TOKEN_HASH: "x",
    });

    expect(Object.values(out)).toEqual(Array(9).fill(CENSOR));
  });

  it("leaves a column that merely contains the word token untouched", () => {
    const out = redact({ token_purpose: "signup", token_key_fingerprint: "fp-1" });

    expect(out).toEqual({ token_purpose: "signup", token_key_fingerprint: "fp-1" });
  });

  it("lists every credential column the generic write-audit trigger scrubs (1597, 1610)", () => {
    for (const column of [
      "password_hash",
      "access_token_encrypted",
      "refresh_token_encrypted",
      "id_token",
      "token",
      "secret_encrypted",
      "backup_codes_encrypted",
      "token_hash",
      "verification_token_hash",
      "tax_id_encrypted",
    ]) {
      expect(AUDIT_FIELD_DENYLIST.has(column), column).toBe(true);
    }
  });
});
