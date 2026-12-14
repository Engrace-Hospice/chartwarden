// apps/backend/__tests__/m32-ai-payload-seal-scheme.test.ts — M32's sealed AI invocation payloads (`ai_invocation.prompt_payload_cipher`,
// `response_payload_cipher`, `chart_context_cipher`) under the two seal schemes (ADR-0117): `legacy` (the default) writes the binary
// `0x01 | verLen | version | nonce | tag | ciphertext`, `ring` writes the UTF-8 bytes of the shared ring value `<dekVersion>:<base64>`
// bound to the organisation, the purpose, the COLUMN label and the DEK version (row-less: the pipeline seals before the ledger row
// exists). Reads open both whatever the scheme. The stored rows are immutable, so a legacy row is never rewritten. Synthetic data only.
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AI_PAYLOAD_SEAL_SCHEME_ENV,
  type AiPayloadKeyProvider,
  aiPayloadSealSchemeFromEnv,
  createAiPayloadCipher,
} from "../src/modules/32-ai-platform/invocation/payload-cipher";
import {
  AI_PAYLOAD_COLUMNS,
  type AiPayloadColumn,
} from "../src/modules/32-ai-platform/invocation/service";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const PLAINTEXT = JSON.stringify({ prompt: "synthetic prompt text" });
const COL: AiPayloadColumn = "ai_invocation.prompt_payload_cipher";

const KEYS_BY_VERSION = new Map<string, Buffer>([
  ["7", Buffer.alloc(32, 0x07)],
  ["8", Buffer.alloc(32, 0x08)],
]);

function provider(current = "8", log: string[] = []): AiPayloadKeyProvider {
  return {
    dekForOrg: async () => ({ version: current, key: KEYS_BY_VERSION.get(current) as Buffer }),
    dekForOrgVersion: async (_org, version) => {
      log.push(version);
      const key = KEYS_BY_VERSION.get(version);
      if (!key) throw new Error("no such dek version");
      return { version, key };
    },
  };
}

const legacy = (current = "8") => createAiPayloadCipher(provider(current));
const ring = (current = "8", log: string[] = []) =>
  createAiPayloadCipher(provider(current, log), { scheme: "ring" });

/** A row written by the release before this change, built by hand (not by the code under test). */
function handWrittenLegacy(org: string, plaintext: string, version = "7"): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEYS_BY_VERSION.get(version) as Buffer, nonce);
  c.setAAD(Buffer.from(`m32:ai_invocation:payload:${org}`, "utf8"));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  const v = Buffer.from(version, "utf8");
  return Buffer.concat([Buffer.from([0x01, v.byteLength]), v, nonce, c.getAuthTag(), ct]);
}

describe("M32 AI payload seal scheme setting", () => {
  it("names its variable M32_AI_PAYLOAD_SEAL_SCHEME", () => {
    expect(AI_PAYLOAD_SEAL_SCHEME_ENV).toBe("M32_AI_PAYLOAD_SEAL_SCHEME");
  });

  it("defaults to legacy and reads ring from the environment", () => {
    expect(aiPayloadSealSchemeFromEnv({})).toBe("legacy");
    expect(aiPayloadSealSchemeFromEnv({ [AI_PAYLOAD_SEAL_SCHEME_ENV]: " Ring " })).toBe("ring");
  });

  it("refuses a typo in the environment by name, never echoing the value", () => {
    expect(() =>
      aiPayloadSealSchemeFromEnv({ [AI_PAYLOAD_SEAL_SCHEME_ENV]: "rign-secret" }),
    ).toThrow("M32_AI_PAYLOAD_SEAL_SCHEME must be 'legacy' or 'ring'");
  });

  it("refuses a typo handed to the constructor, never echoing the value", () => {
    expect(() => createAiPayloadCipher(provider(), { scheme: "rign-secret" as never })).toThrow(
      "M32_AI_PAYLOAD_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });
});

describe("M32 AI payload column labels", () => {
  it("names the three payload columns of ai_invocation, each once", () => {
    expect([...AI_PAYLOAD_COLUMNS].sort()).toEqual([
      "ai_invocation.chart_context_cipher",
      "ai_invocation.prompt_payload_cipher",
      "ai_invocation.response_payload_cipher",
    ]);
  });

  it.each(AI_PAYLOAD_COLUMNS)("opens a ring value under its own column: %s", async (column) => {
    const bytes = await ring().encrypt(ORG, PLAINTEXT, column);
    expect(await ring().decrypt(ORG, bytes, column)).toBe(PLAINTEXT);
  });

  it.each(AI_PAYLOAD_COLUMNS)(
    "refuses a ring value copied out of %s into every other column",
    async (column) => {
      const bytes = await ring().encrypt(ORG, PLAINTEXT, column);
      for (const other of AI_PAYLOAD_COLUMNS.filter((c) => c !== column)) {
        await expect(ring().decrypt(ORG, bytes, other)).rejects.toThrow(
          "AI payload envelope did not open",
        );
      }
    },
  );

  it("asks for a column on every ring write and read, and refuses a missing one", async () => {
    await expect(
      (ring().encrypt as (o: string, p: string) => Promise<Buffer>)(ORG, PLAINTEXT),
    ).rejects.toThrow();
    const bytes = await ring().encrypt(ORG, PLAINTEXT, COL);
    await expect(
      (ring().decrypt as (o: string, b: Buffer) => Promise<string>)(ORG, bytes),
    ).rejects.toThrow();
  });

  it("does not bind the legacy envelope to a column (a 0x01 row opens under any column, as it always did)", async () => {
    const bytes = await legacy().encrypt(ORG, PLAINTEXT, COL);
    expect(await legacy().decrypt(ORG, bytes, "ai_invocation.chart_context_cipher")).toBe(
      PLAINTEXT,
    );
    expect(await ring().decrypt(ORG, bytes, "ai_invocation.chart_context_cipher")).toBe(PLAINTEXT);
  });
});

describe("M32 AI payload write format", () => {
  it("writes the 0x01 binary envelope when no option is passed, and under the legacy scheme", async () => {
    const plain = await createAiPayloadCipher(provider()).encrypt(ORG, PLAINTEXT, COL);
    const named = await legacy().encrypt(ORG, PLAINTEXT, COL);
    for (const bytes of [plain, named]) {
      expect(bytes[0]).toBe(0x01);
      expect(bytes[1]).toBe(1);
      expect(bytes.subarray(2, 3).toString("utf8")).toBe("8");
    }
  });

  it("writes the ring value's UTF-8 bytes under the ring scheme, first byte never 0x01, no plaintext", async () => {
    const bytes = await ring().encrypt(ORG, PLAINTEXT, COL);
    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(bytes[0]).not.toBe(0x01);
    expect(bytes.toString("utf8").startsWith("8:")).toBe(true);
    expect(bytes.toString("utf8")).not.toContain("synthetic");
  });

  it("uses a fresh nonce for every ring seal", async () => {
    const cipher = ring();
    const a = await cipher.encrypt(ORG, PLAINTEXT, COL);
    const b = await cipher.encrypt(ORG, PLAINTEXT, COL);
    expect(a.equals(b)).toBe(false);
  });

  it("refuses to seal under a DEK that is not 32 bytes, under either scheme", async () => {
    const short: AiPayloadKeyProvider = {
      dekForOrg: async () => ({ version: "8", key: Buffer.alloc(16) }),
      dekForOrgVersion: async () => ({ version: "8", key: Buffer.alloc(16) }),
    };
    await expect(createAiPayloadCipher(short).encrypt(ORG, PLAINTEXT, COL)).rejects.toThrow(
      "tenant DEK must be 32 bytes",
    );
    await expect(
      createAiPayloadCipher(short, { scheme: "ring" }).encrypt(ORG, PLAINTEXT, COL),
    ).rejects.toThrow("tenant DEK must be 32 bytes");
  });

  it("refuses to write a ring value for a DEK version label the ring format cannot store", async () => {
    const odd: AiPayloadKeyProvider = {
      dekForOrg: async () => ({ version: "a:b", key: Buffer.alloc(32, 1) }),
      dekForOrgVersion: async () => ({ version: "a:b", key: Buffer.alloc(32, 1) }),
    };
    await expect(
      createAiPayloadCipher(odd, { scheme: "ring" }).encrypt(ORG, PLAINTEXT, COL),
    ).rejects.toThrow("DEK version label cannot be stored in the ring format");
  });
});

describe("M32 AI payload dual read", () => {
  it("opens a ring value through a cipher built with the legacy scheme", async () => {
    const bytes = await ring().encrypt(ORG, PLAINTEXT, COL);
    expect(await legacy().decrypt(ORG, bytes, COL)).toBe(PLAINTEXT);
  });

  it("opens a binary legacy envelope through a cipher built with the ring scheme", async () => {
    const bytes = await legacy().encrypt(ORG, PLAINTEXT, COL);
    expect(await ring().decrypt(ORG, bytes, COL)).toBe(PLAINTEXT);
  });

  it.each([
    ["legacy", legacy],
    ["ring", ring],
  ])("opens a hand-written legacy row under the %s scheme", async (_name, build) => {
    expect(await build().decrypt(ORG, handWrittenLegacy(ORG, PLAINTEXT), COL)).toBe(PLAINTEXT);
  });

  it("opens a ring value sealed under a rotated-out DEK version through dekForOrgVersion", async () => {
    const bytes = await ring("7").encrypt(ORG, PLAINTEXT, COL);
    const log: string[] = [];
    expect(await ring("8", log).decrypt(ORG, bytes, COL)).toBe(PLAINTEXT);
    expect(log).toEqual(["7"]);
  });
});

describe("M32 AI payload refusals", () => {
  it("will not open a ring value in another organisation", async () => {
    const cipher = ring();
    const bytes = await cipher.encrypt(ORG, PLAINTEXT, COL);
    await expect(cipher.decrypt(OTHER_ORG, bytes, COL)).rejects.toThrow(
      "AI payload envelope did not open",
    );
  });

  it("will not open a legacy envelope lifted into another organisation, as before", async () => {
    const bytes = handWrittenLegacy(ORG, PLAINTEXT);
    await expect(ring().decrypt(OTHER_ORG, bytes, COL)).rejects.toThrow();
  });

  it("refuses a tampered ring value with one constant message", async () => {
    const cipher = ring();
    const bytes = await cipher.encrypt(ORG, PLAINTEXT, COL);
    const text = bytes.toString("utf8");
    const flipped = Buffer.from(
      `${text.slice(0, -6)}${text.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}`,
      "utf8",
    );
    await expect(cipher.decrypt(ORG, flipped, COL)).rejects.toThrow(
      "AI payload envelope did not open",
    );
  });

  it("refuses a ring value relabelled to another DEK version", async () => {
    const sameKey = Buffer.alloc(32, 0x07);
    const cipher = createAiPayloadCipher(
      {
        dekForOrg: async () => ({ version: "7", key: sameKey }),
        dekForOrgVersion: async (_o, version) => ({ version, key: sameKey }),
      },
      { scheme: "ring" },
    );
    const bytes = await cipher.encrypt(ORG, PLAINTEXT, COL);
    expect(await cipher.decrypt(ORG, bytes, COL)).toBe(PLAINTEXT);
    const text = bytes.toString("utf8");
    const relabelled = Buffer.from(`8${text.slice(text.indexOf(":"))}`, "utf8");
    await expect(cipher.decrypt(ORG, relabelled, COL)).rejects.toThrow(
      "AI payload envelope did not open",
    );
  });

  it("refuses an empty value and a value that is neither format, under both schemes", async () => {
    for (const build of [legacy, ring]) {
      await expect(build().decrypt(ORG, Buffer.alloc(0), COL)).rejects.toThrow(
        "unrecognised AI payload envelope",
      );
      await expect(build().decrypt(ORG, Buffer.from("plain", "utf8"), COL)).rejects.toThrow(
        "unrecognised AI payload envelope",
      );
    }
  });

  it("refuses a ring-shaped value with an empty envelope before it asks for a key", async () => {
    const asked: string[] = [];
    await expect(ring("8", asked).decrypt(ORG, Buffer.from("8:!!", "utf8"), COL)).rejects.toThrow(
      "AI payload envelope did not open",
    );
    expect(asked).toEqual([]);
  });

  it("lets a key-provider outage on a ring open propagate untouched", async () => {
    const bytes = await ring().encrypt(ORG, PLAINTEXT, COL);
    const down: AiPayloadKeyProvider = {
      dekForOrg: async () => {
        throw new Error("key service unavailable");
      },
      dekForOrgVersion: async () => {
        throw new Error("key service unavailable");
      },
    };
    await expect(
      createAiPayloadCipher(down, { scheme: "ring" }).decrypt(ORG, bytes, COL),
    ).rejects.toThrow("key service unavailable");
  });

  it("never puts plaintext or ids in a refusal", async () => {
    const cipher = ring();
    const bytes = await cipher.encrypt(ORG, PLAINTEXT, COL);
    const err = (await cipher.decrypt(OTHER_ORG, bytes, COL).catch((e: Error) => e)) as Error;
    expect(err.message).not.toContain("synthetic");
    expect(err.message).not.toContain(OTHER_ORG);
  });
});
