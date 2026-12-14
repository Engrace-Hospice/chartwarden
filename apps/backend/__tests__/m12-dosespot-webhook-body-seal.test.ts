// The stored DoseSpot webhook body: the `legacy` and `bound` formats, the setting that picks the write format, and the docs and
// settings lists that name it. No database; every value is synthetic. The same format through the real route and a real
// Postgres: m12-vendor-boundary.live.test.ts.
import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SealOpenError } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import {
  DOSESPOT_WEBHOOK_SEAL_SCHEME_ENV,
  type DoseSpotWebhookKeyProvider,
  createWebhookBodyCipher,
  doseSpotWebhookSealSchemeFromEnv,
} from "../src/modules/12-dosespot/webhooks/body-crypto";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const PLAINTEXT = '{"note":"synthetic webhook body"}';

const keyFor = (org: string, version: string) =>
  createHash("sha256").update(`dek:${org}:${version}`).digest();

/** A ring with one DEK per org and version. */
const ring: DoseSpotWebhookKeyProvider = {
  dekForOrg: async (org) => ({ version: "k1", key: keyFor(org, "k1") }),
  dekForOrgVersion: async (org, version) => ({ version, key: keyFor(org, version) }),
};
/** One key for every org and version, so only the context (not the key) can tell two slots apart. */
const sharedKey = Buffer.alloc(32, 7);
const sameKeyEverywhere: DoseSpotWebhookKeyProvider = {
  dekForOrg: async () => ({ version: "k1", key: sharedKey }),
  dekForOrgVersion: async (_org, version) => ({ version, key: sharedKey }),
};

const legacy = createWebhookBodyCipher(ring);
const bound = createWebhookBodyCipher(ring, { scheme: "bound" });

describe("the legacy format (the default)", () => {
  it("writes a v1 token that does not hold the plaintext, and opens it", async () => {
    const rowId = randomUUID();
    const sealed = await legacy.encrypt(ORG_A, rowId, PLAINTEXT);

    expect(legacy.scheme).toBe("legacy");
    expect(sealed.cipher.startsWith("v1.")).toBe(true);
    expect(sealed.cipher).not.toContain("synthetic");
    expect(sealed.dekRef).toBe("k1");
    expect(await legacy.decrypt(ORG_A, rowId, sealed.cipher, sealed.dekRef)).toBe(PLAINTEXT);
  });

  it("is chosen when no scheme is given", async () => {
    const cipher = createWebhookBodyCipher(ring);

    expect(cipher.scheme).toBe("legacy");
    expect((await cipher.encrypt(ORG_A, randomUUID(), PLAINTEXT)).cipher).toMatch(/^v1\./);
  });
});

describe("the bound format", () => {
  it("writes a v2 value that does not hold the plaintext, and opens it under the same org, row and key version", async () => {
    const rowId = randomUUID();
    const sealed = await bound.encrypt(ORG_A, rowId, PLAINTEXT);

    expect(bound.scheme).toBe("bound");
    expect(sealed.cipher).toMatch(/^v2\.[A-Za-z0-9_-]+$/);
    expect(sealed.cipher).not.toContain("synthetic");
    expect(sealed.dekRef).toBe("k1");
    expect(await bound.decrypt(ORG_A, rowId, sealed.cipher, sealed.dekRef)).toBe(PLAINTEXT);
  });

  it("seals the same body to a different value each time", async () => {
    const rowId = randomUUID();
    const first = await bound.encrypt(ORG_A, rowId, PLAINTEXT);
    const second = await bound.encrypt(ORG_A, rowId, PLAINTEXT);

    expect(first.cipher).not.toBe(second.cipher);
  });

  it("does not open when copied to another row, even under the same key", async () => {
    const shared = createWebhookBodyCipher(sameKeyEverywhere, { scheme: "bound" });
    const sealed = await shared.encrypt(ORG_A, randomUUID(), PLAINTEXT);

    await expect(
      shared.decrypt(ORG_A, randomUUID(), sealed.cipher, sealed.dekRef),
    ).rejects.toBeInstanceOf(SealOpenError);
  });

  it("does not open when copied to another organisation, even when both share one key", async () => {
    const shared = createWebhookBodyCipher(sameKeyEverywhere, { scheme: "bound" });
    const rowId = randomUUID();
    const sealed = await shared.encrypt(ORG_A, rowId, PLAINTEXT);

    expect(await shared.decrypt(ORG_A, rowId, sealed.cipher, sealed.dekRef)).toBe(PLAINTEXT);
    await expect(shared.decrypt(ORG_B, rowId, sealed.cipher, sealed.dekRef)).rejects.toBeInstanceOf(
      SealOpenError,
    );
  });

  it("does not open when the key version beside it is relabelled, even when both versions share one key", async () => {
    const shared = createWebhookBodyCipher(sameKeyEverywhere, { scheme: "bound" });
    const rowId = randomUUID();
    const sealed = await shared.encrypt(ORG_A, rowId, PLAINTEXT);

    await expect(shared.decrypt(ORG_A, rowId, sealed.cipher, "k2")).rejects.toBeInstanceOf(
      SealOpenError,
    );
  });

  it("does not open under a different tenant key", async () => {
    const rowId = randomUUID();
    const sealed = await bound.encrypt(ORG_A, rowId, PLAINTEXT);

    await expect(bound.decrypt(ORG_B, rowId, sealed.cipher, sealed.dekRef)).rejects.toBeInstanceOf(
      SealOpenError,
    );
  });

  it("refuses an altered value, a shortened value and an empty row id with the one error", async () => {
    const rowId = randomUUID();
    const sealed = await bound.encrypt(ORG_A, rowId, PLAINTEXT);
    const body = Buffer.from(sealed.cipher.slice(3), "base64url");
    body[body.length - 1] = (body[body.length - 1] ?? 0) ^ 0x01;
    const altered = `v2.${body.toString("base64url")}`;
    const shortened = sealed.cipher.slice(0, -8);

    for (const value of [altered, shortened]) {
      await expect(bound.decrypt(ORG_A, rowId, value, sealed.dekRef)).rejects.toBeInstanceOf(
        SealOpenError,
      );
    }
    await expect(bound.decrypt(ORG_A, "", sealed.cipher, sealed.dekRef)).rejects.toBeInstanceOf(
      SealOpenError,
    );
  });

  it("refuses a key version the ring cannot supply with the same error", async () => {
    const rowId = randomUUID();
    const sealed = await bound.encrypt(ORG_A, rowId, PLAINTEXT);
    const gone = createWebhookBodyCipher(
      {
        dekForOrg: ring.dekForOrg,
        dekForOrgVersion: async () => {
          throw new Error("version retired");
        },
      },
      { scheme: "bound" },
    );

    const failure = await gone.decrypt(ORG_A, rowId, sealed.cipher, sealed.dekRef).catch((e) => e);

    expect(failure).toBeInstanceOf(SealOpenError);
    expect(String((failure as Error).message)).not.toContain("retired");
  });

  it("refuses to write for an empty row id or a key that is not 32 bytes", async () => {
    await expect(bound.encrypt(ORG_A, "", PLAINTEXT)).rejects.toThrow();
    const short = createWebhookBodyCipher(
      { dekForOrg: async () => ({ version: "k1", key: Buffer.alloc(16) }) },
      { scheme: "bound" },
    );
    await expect(short.encrypt(ORG_A, randomUUID(), PLAINTEXT)).rejects.toThrow();
  });
});

describe("reading, whatever the scheme", () => {
  it("opens a v1 row under the bound scheme and a v2 row under the legacy scheme", async () => {
    const rowId = randomUUID();
    const old = await legacy.encrypt(ORG_A, rowId, PLAINTEXT);
    const fresh = await bound.encrypt(ORG_A, rowId, PLAINTEXT);

    expect(await bound.decrypt(ORG_A, rowId, old.cipher, old.dekRef)).toBe(PLAINTEXT);
    expect(await legacy.decrypt(ORG_A, rowId, fresh.cipher, fresh.dekRef)).toBe(PLAINTEXT);
  });

  it("opens a v1 row whatever row id is passed (the old format binds the organisation only)", async () => {
    const old = await legacy.encrypt(ORG_A, randomUUID(), PLAINTEXT);

    expect(await bound.decrypt(ORG_A, randomUUID(), old.cipher, old.dekRef)).toBe(PLAINTEXT);
  });

  it("opens a v1 value in the layout the previous release stored", async () => {
    const nonce = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", keyFor(ORG_A, "k1"), nonce);
    c.setAAD(Buffer.from(`m12:dosespot_webhook_event:raw_body:${ORG_A}`, "utf8"));
    const ct = Buffer.concat([c.update(PLAINTEXT, "utf8"), c.final()]);
    const stored = ["v1", nonce, c.getAuthTag(), ct]
      .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
      .join(".");

    expect(await bound.decrypt(ORG_A, randomUUID(), stored, "k1")).toBe(PLAINTEXT);
  });

  it("refuses an unknown prefix, an empty value and a malformed value with the one error, never trying another format", async () => {
    const rowId = randomUUID();
    const sealed = await bound.encrypt(ORG_A, rowId, PLAINTEXT);
    const messages = new Set<string>();

    for (const value of [
      "",
      "v3.abc",
      "v0.abc.def.ghi",
      `x${sealed.cipher}`,
      "v1.only",
      "v1.a.b.c",
      "v2.",
      "v2.!!!!",
      sealed.cipher.replace(/^v2\./, "v1."),
    ]) {
      const failure = await bound.decrypt(ORG_A, rowId, value, "k1").catch((e) => e);
      expect(failure).toBeInstanceOf(SealOpenError);
      messages.add((failure as Error).message);
    }
    expect(messages.size).toBe(1);
  });
});

describe("DOSESPOT_WEBHOOK_SEAL_SCHEME", () => {
  const fromEnv = (value: string) =>
    doseSpotWebhookSealSchemeFromEnv({ [DOSESPOT_WEBHOOK_SEAL_SCHEME_ENV]: value });

  it("reads unset and blank as legacy, and legacy and bound in any case", () => {
    expect(doseSpotWebhookSealSchemeFromEnv({})).toBe("legacy");
    expect(fromEnv("  ")).toBe("legacy");
    expect(fromEnv("Legacy")).toBe("legacy");
    expect(fromEnv(" BOUND ")).toBe("bound");
  });

  it("stops on a value that is neither, without repeating it", () => {
    expect(() => fromEnv("bund")).toThrow(
      `${DOSESPOT_WEBHOOK_SEAL_SCHEME_ENV} must be 'legacy' or 'bound'`,
    );
    expect(() => fromEnv("bund")).not.toThrow(/bund/);
  });
});

describe("where the setting is named", () => {
  const read = (path: string) => readFileSync(join(__dirname, "..", "..", "..", path), "utf8");

  it("is in the runbook, the ADR, both env examples and the compose allow-list", () => {
    const name = DOSESPOT_WEBHOOK_SEAL_SCHEME_ENV;

    expect(read("docs/architecture/CHARTWARDEN_OPS_RUNBOOK_v0.1.md")).toContain(name);
    expect(read("docs/adr/ADR-0117-symmetric-encryption-primitive-and-hybrid-tls.md")).toContain(
      name,
    );
    expect(read(".env.example")).toContain(name);
    expect(read("deploy/production/.env.production.example")).toContain(`# ${name}=`);
    expect(read("deploy/production/compose.yml")).toMatch(new RegExp(`^ {2}${name}:$`, "m"));
  });
});
