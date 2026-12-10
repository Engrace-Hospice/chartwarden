// @chartwarden/saas-tenant-platform — platform-housekeeping services UNIT TESTS (M34 §3.7 / §3.9 / D14 / D19).
//
// Both services are pure functions over injected ports (clock + repositories), so the suite uses recording fakes and
// no database, MinIO or real time. It pins:
//   • SIGNUP TOKEN — `hashSignupToken` is a deterministic SHA256-hex that never equals the token; `issueSignupIntent`
//     persists ONLY the hash (the raw token is returned once), defaults the TTL to 1h and clamps any larger request
//     to the 24h platform floor (the DB CHECK is the backstop, this is the first line).
//   • BUNDLE-EXPIRY SWEEP — only bundles whose presigned-URL expiry has passed are reaped, in the order
//     delete object → clear handles → record event (a crash leaves a row still pointing at the object, never a cleared
//     row pointing at a live one); unexpired and expiry-less bundles are left alone.
import { type Mock, describe, expect, it, vi } from "vitest";
import {
  type BundleExpirySweepPorts,
  type ExpiringBundle,
  SIGNUP_TOKEN_DEFAULT_TTL_MS,
  SIGNUP_TOKEN_MAX_TTL_MS,
  type SignupIntentInput,
  type SignupIntentPorts,
  hashSignupToken,
  issueSignupIntent,
  runBundleExpirySweep,
} from "../src/services/sweeps";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;

// ── hashSignupToken ──────────────────────────────────────────────────────────────────────────────────

describe("hashSignupToken", () => {
  it("is the SHA256 hex digest of the token", () => {
    // Known vector: sha256("abc").
    expect(hashSignupToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("is deterministic and never equals the token it hashes", () => {
    const token = "raw-signup-token_0123456789";

    expect(hashSignupToken(token)).toBe(hashSignupToken(token));
    expect(hashSignupToken(token)).not.toBe(token);
    expect(hashSignupToken(token)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gives different tokens different hashes", () => {
    expect(hashSignupToken("token-a")).not.toBe(hashSignupToken("token-b"));
  });
});

// ── issueSignupIntent ────────────────────────────────────────────────────────────────────────────────

const INTENT: SignupIntentInput = {
  contactEmail: "contact@example.test",
  legalBusinessName: "Example Hospice LLC",
  intendedFirstAdminEmail: "admin@example.test",
  source: "platform_ops_manual",
};

function signupPorts(): {
  ports: SignupIntentPorts;
  createIntent: Mock<SignupIntentPorts["createIntent"]>;
  createToken: Mock<SignupIntentPorts["createToken"]>;
} {
  const createIntent = vi.fn<SignupIntentPorts["createIntent"]>(async () => ({ id: "intent-1" }));
  const createToken = vi.fn<SignupIntentPorts["createToken"]>(async () => ({ id: "token-1" }));
  return { ports: { now: () => NOW, createIntent, createToken }, createIntent, createToken };
}

describe("issueSignupIntent — the TTL", () => {
  it("defaults to SIGNUP_TOKEN_DEFAULT_TTL_MS (1h) from the injected clock", async () => {
    const { ports, createToken } = signupPorts();

    const result = await issueSignupIntent(INTENT, ports);

    expect(SIGNUP_TOKEN_DEFAULT_TTL_MS).toBe(HOUR_MS);
    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + SIGNUP_TOKEN_DEFAULT_TTL_MS));
    expect(createToken).toHaveBeenCalledWith(
      expect.objectContaining({ issuedAt: NOW, expiresAt: result.expiresAt }),
    );
  });

  it("honours a requested TTL under the platform floor", async () => {
    const { ports } = signupPorts();

    const result = await issueSignupIntent({ ...INTENT, tokenTtlMs: 10 * 60 * 1000 }, ports);

    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + 10 * 60 * 1000));
  });

  it("keeps a TTL exactly at SIGNUP_TOKEN_MAX_TTL_MS (24h)", async () => {
    const { ports } = signupPorts();

    const result = await issueSignupIntent(
      { ...INTENT, tokenTtlMs: SIGNUP_TOKEN_MAX_TTL_MS },
      ports,
    );

    expect(SIGNUP_TOKEN_MAX_TTL_MS).toBe(24 * HOUR_MS);
    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + SIGNUP_TOKEN_MAX_TTL_MS));
  });

  it("clamps a larger requested TTL to SIGNUP_TOKEN_MAX_TTL_MS", async () => {
    const { ports, createToken } = signupPorts();

    const result = await issueSignupIntent({ ...INTENT, tokenTtlMs: 30 * 24 * HOUR_MS }, ports);

    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + SIGNUP_TOKEN_MAX_TTL_MS));
    expect(createToken).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: new Date(NOW.getTime() + SIGNUP_TOKEN_MAX_TTL_MS) }),
    );
  });
});

describe("issueSignupIntent — what is persisted", () => {
  it("persists only the SHA256 of the raw token and returns the raw token once", async () => {
    const { ports, createIntent, createToken } = signupPorts();

    const result = await issueSignupIntent(INTENT, ports);

    const tokenRow = createToken.mock.calls[0]?.[0] as { tokenHash: string };
    expect(tokenRow.tokenHash).toBe(hashSignupToken(result.rawToken));
    expect(tokenRow.tokenHash).not.toBe(result.rawToken);
    const persisted = JSON.stringify([createIntent.mock.calls, createToken.mock.calls]);
    expect(persisted).not.toContain(result.rawToken);
  });

  it("mints a fresh URL-safe 32-byte token on every call", async () => {
    const first = await issueSignupIntent(INTENT, signupPorts().ports);
    const second = await issueSignupIntent(INTENT, signupPorts().ports);

    expect(first.rawToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.rawToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.rawToken).not.toBe(second.rawToken);
  });

  it("stores the intake on the intent and links the token to the created intent", async () => {
    const { ports, createIntent, createToken } = signupPorts();

    const result = await issueSignupIntent({ ...INTENT, source: "partner_referral" }, ports);

    expect(createIntent).toHaveBeenCalledWith({
      contactEmail: "contact@example.test",
      legalBusinessName: "Example Hospice LLC",
      intendedFirstAdminEmail: "admin@example.test",
      source: "partner_referral",
    });
    expect(createToken).toHaveBeenCalledWith(
      expect.objectContaining({ tenantSignupIntentId: "intent-1" }),
    );
    expect(result).toMatchObject({ intentId: "intent-1", tokenId: "token-1" });
  });

  it("issues an email_verification token by default and honours an explicit purpose", async () => {
    const byDefault = await issueSignupIntent(INTENT, signupPorts().ports);
    const explicit = await issueSignupIntent(
      { ...INTENT, tokenPurpose: "first_admin_setup" },
      signupPorts().ports,
    );

    expect(byDefault.tokenPurpose).toBe("email_verification");
    expect(explicit.tokenPurpose).toBe("first_admin_setup");
  });

  it("creates no token when the intent cannot be created", async () => {
    const { ports, createToken } = signupPorts();
    const boom = new Error("database unavailable");
    const failing: SignupIntentPorts = {
      ...ports,
      createIntent: async () => {
        throw boom;
      },
    };

    await expect(issueSignupIntent(INTENT, failing)).rejects.toBe(boom);

    expect(createToken).not.toHaveBeenCalled();
  });
});

// ── runBundleExpirySweep ─────────────────────────────────────────────────────────────────────────────

const bundle = (over: Partial<ExpiringBundle> & Pick<ExpiringBundle, "jobId">): ExpiringBundle => ({
  kind: "dsar",
  presignedUrlExpiresAt: new Date(NOW.getTime() - HOUR_MS),
  objectKey: `bundles/${over.jobId}.zip`,
  ...over,
});

function sweepPorts(bundles: readonly ExpiringBundle[]): {
  ports: BundleExpirySweepPorts;
  calls: string[];
} {
  const calls: string[] = [];
  const ports: BundleExpirySweepPorts = {
    now: () => NOW,
    listExpiringBundles: async () => bundles,
    deleteBundleObject: async (kind, key) => {
      calls.push(`delete:${kind}:${key}`);
    },
    clearBundleArtifact: async (kind, jobId) => {
      calls.push(`clear:${kind}:${jobId}`);
    },
    recordReapEvent: async (kind, jobId) => {
      calls.push(`event:${kind}:${jobId}`);
    },
  };
  return { ports, calls };
}

describe("runBundleExpirySweep", () => {
  it("reaps only the bundles past their expiry and leaves unexpired ones untouched", async () => {
    const { ports, calls } = sweepPorts([
      bundle({ jobId: "expired" }),
      bundle({ jobId: "still-valid", presignedUrlExpiresAt: new Date(NOW.getTime() + HOUR_MS) }),
    ]);

    const result = await runBundleExpirySweep(ports);

    expect(result.scanned).toBe(2);
    expect(result.reaped).toEqual([{ jobId: "expired", kind: "dsar", objectDeleted: true }]);
    expect(calls.join(" ")).not.toContain("still-valid");
  });

  it("reaps a bundle whose expiry is exactly now, but not one a millisecond away", async () => {
    const { ports } = sweepPorts([
      bundle({ jobId: "at-now", presignedUrlExpiresAt: new Date(NOW.getTime()) }),
      bundle({ jobId: "one-ms-left", presignedUrlExpiresAt: new Date(NOW.getTime() + 1) }),
    ]);

    const result = await runBundleExpirySweep(ports);

    expect(result.reaped.map((b) => b.jobId)).toEqual(["at-now"]);
  });

  it("leaves a bundle with no recorded expiry alone", async () => {
    const { ports, calls } = sweepPorts([
      bundle({ jobId: "no-expiry", presignedUrlExpiresAt: null }),
    ]);

    const result = await runBundleExpirySweep(ports);

    expect(result).toEqual({ scanned: 1, reaped: [], objectsDeleted: 0 });
    expect(calls).toEqual([]);
  });

  it("deletes the object, then clears the handles, then records the event, per bundle and per kind", async () => {
    const { ports, calls } = sweepPorts([
      bundle({ jobId: "d1", kind: "dsar" }),
      bundle({ jobId: "t1", kind: "tenant_export" }),
    ]);

    const result = await runBundleExpirySweep(ports);

    expect(calls).toEqual([
      "delete:dsar:bundles/d1.zip",
      "clear:dsar:d1",
      "event:dsar:d1",
      "delete:tenant_export:bundles/t1.zip",
      "clear:tenant_export:t1",
      "event:tenant_export:t1",
    ]);
    expect(result.objectsDeleted).toBe(2);
  });

  it("still clears the handles and records the reap for an expired bundle that never had an object", async () => {
    const { ports, calls } = sweepPorts([bundle({ jobId: "never-built", objectKey: null })]);

    const result = await runBundleExpirySweep(ports);

    expect(calls).toEqual(["clear:dsar:never-built", "event:dsar:never-built"]);
    expect(result.reaped).toEqual([{ jobId: "never-built", kind: "dsar", objectDeleted: false }]);
    expect(result.objectsDeleted).toBe(0);
  });

  it("does nothing for an empty candidate list", async () => {
    const { ports, calls } = sweepPorts([]);

    expect(await runBundleExpirySweep(ports)).toEqual({
      scanned: 0,
      reaped: [],
      objectsDeleted: 0,
    });
    expect(calls).toEqual([]);
  });

  it("does not clear the handles when the object delete fails, so the next run retries it", async () => {
    const { ports, calls } = sweepPorts([bundle({ jobId: "j1" })]);
    const boom = new Error("object store unavailable");
    const failing: BundleExpirySweepPorts = {
      ...ports,
      deleteBundleObject: async () => {
        throw boom;
      },
    };

    await expect(runBundleExpirySweep(failing)).rejects.toBe(boom);

    expect(calls).toEqual([]);
  });
});
