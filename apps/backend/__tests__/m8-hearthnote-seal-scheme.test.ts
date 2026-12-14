// apps/backend/__tests__/m8-hearthnote-seal-scheme.test.ts — M8's two sealed text envelopes (the draft free text and the assembled / signed
// narrative) under the two seal schemes (ADR-0117): `legacy` (the default) writes the dotted `v1.<dekVersion>.<nonce>.<tag>.<ct>` text,
// `ring` writes the shared ring value `<dekVersion>:<base64>` bound to the organisation, the purpose, the label of the envelope and the DEK
// version (row-less: these writers seal before the row exists). Reads open both whatever the scheme. Keys, ids and text are synthetic.
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  type EncounterTenantKeyProvider,
  HEARTHNOTE_SEAL_SCHEME_ENV,
  type HearthnoteCiphers,
  createHearthnoteCiphers,
  hearthnoteSealSchemeFromEnv,
} from "../src/modules/08-encounters/hearthnote-crypto";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const PLAINTEXT = "synthetic visit note, patient comfortable, no distress";

const KEYS_BY_VERSION = new Map<string, Buffer>([
  ["7", Buffer.alloc(32, 0x07)],
  ["8", Buffer.alloc(32, 0x08)],
]);

function provider(current = "8", log: string[] = []): EncounterTenantKeyProvider {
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

const legacy = (current = "8") => createHearthnoteCiphers(provider(current));
const ring = (current = "8", log: string[] = []) =>
  createHearthnoteCiphers(provider(current, log), { scheme: "ring" });

/** A value written by the release before this change, built by hand (not by the code under test). */
function handWrittenLegacy(
  aadLabel: string,
  org: string,
  plaintext: string,
  version = "7",
): string {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEYS_BY_VERSION.get(version) as Buffer, nonce);
  c.setAAD(Buffer.from(`${aadLabel}:${org}`, "utf8"));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return [
    "v1",
    version,
    nonce.toString("base64url"),
    c.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

const FREE_TEXT_AAD = "m8:hearthnote_selection:free_text";
const NARRATIVE_AAD = "m8:hearthnote_assembled_output:narrative";

const LAYER1 = "hearthnote_assembled_output.layer1_cipher";
const FINAL = "hearthnote_assembled_output.final_cipher";
const SECTION = "hearthnote_signed_section.text_cipher";
const NARRATIVE_COLUMNS = [LAYER1, FINAL, SECTION] as const;

/** Seal / open one of the two envelope kinds; the narrative is sealed under its final-text column unless a test says otherwise. */
const put = (
  c: HearthnoteCiphers,
  kind: "freeText" | "narrative",
  text: string,
): Promise<string> =>
  kind === "freeText" ? c.freeText.seal(ORG, text) : c.narrative.seal(ORG, text, FINAL);
const get = (
  c: HearthnoteCiphers,
  kind: "freeText" | "narrative",
  text: string,
): Promise<string> =>
  kind === "freeText" ? c.freeText.open(ORG, text) : c.narrative.open(ORG, text, FINAL);

describe("M8 hearthnote seal scheme setting", () => {
  it("names its variable M8_HEARTHNOTE_SEAL_SCHEME", () => {
    expect(HEARTHNOTE_SEAL_SCHEME_ENV).toBe("M8_HEARTHNOTE_SEAL_SCHEME");
  });

  it("defaults to legacy and reads ring from the environment", () => {
    expect(hearthnoteSealSchemeFromEnv({})).toBe("legacy");
    expect(hearthnoteSealSchemeFromEnv({ [HEARTHNOTE_SEAL_SCHEME_ENV]: " Ring " })).toBe("ring");
  });

  it("refuses a typo in the environment by name, never echoing the value", () => {
    expect(() =>
      hearthnoteSealSchemeFromEnv({ [HEARTHNOTE_SEAL_SCHEME_ENV]: "rign-secret" }),
    ).toThrow("M8_HEARTHNOTE_SEAL_SCHEME must be 'legacy' or 'ring'");
  });

  it("refuses a typo handed to a constructor, never echoing the value", () => {
    expect(() => createHearthnoteCiphers(provider(), { scheme: "rign-secret" as never })).toThrow(
      "M8_HEARTHNOTE_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });

  it("is legacy when a caller passes no options", async () => {
    const text = await createHearthnoteCiphers(provider()).narrative.seal(ORG, PLAINTEXT, FINAL);
    expect(text.startsWith("v1.8.")).toBe(true);
  });
});

describe("M8 hearthnote write format", () => {
  it.each(["freeText", "narrative"] as const)(
    "%s: legacy writes the dotted v1 text",
    async (kind) => {
      const text = await put(legacy(), kind, PLAINTEXT);
      expect(text.startsWith("v1.8.")).toBe(true);
      expect(text).not.toContain(":");
    },
  );

  it.each(["freeText", "narrative"] as const)(
    "%s: ring writes `<dekVersion>:<base64>`, not a v1 text, and no plaintext",
    async (kind) => {
      const text = await put(ring(), kind, PLAINTEXT);
      expect(text.startsWith("8:")).toBe(true);
      expect(text.startsWith("v1.")).toBe(false);
      expect(text).not.toContain("synthetic");
    },
  );

  it("uses a fresh nonce for every ring seal", async () => {
    const { narrative } = ring();
    expect(await narrative.seal(ORG, PLAINTEXT, FINAL)).not.toBe(
      await narrative.seal(ORG, PLAINTEXT, FINAL),
    );
  });

  it("refuses to seal under a DEK that is not 32 bytes, under either scheme", async () => {
    const short: EncounterTenantKeyProvider = {
      dekForOrg: async () => ({ version: "8", key: Buffer.alloc(16) }),
      dekForOrgVersion: async () => ({ version: "8", key: Buffer.alloc(16) }),
    };
    await expect(
      createHearthnoteCiphers(short).narrative.seal(ORG, PLAINTEXT, FINAL),
    ).rejects.toThrow("tenant DEK must be 32 bytes");
    await expect(
      createHearthnoteCiphers(short, { scheme: "ring" }).narrative.seal(ORG, PLAINTEXT, FINAL),
    ).rejects.toThrow("tenant DEK must be 32 bytes");
  });

  it("refuses to write a ring value for a DEK version label the ring format cannot store", async () => {
    const odd: EncounterTenantKeyProvider = {
      dekForOrg: async () => ({ version: "a:b", key: Buffer.alloc(32, 1) }),
      dekForOrgVersion: async () => ({ version: "a:b", key: Buffer.alloc(32, 1) }),
    };
    await expect(
      createHearthnoteCiphers(odd, { scheme: "ring" }).narrative.seal(ORG, PLAINTEXT, FINAL),
    ).rejects.toThrow("DEK version label cannot be stored in the ring format");
  });

  it("keeps the shared key-ring read under the ring scheme: twelve overlapping seals read the key once", async () => {
    const dekForOrg = vi.fn(async () => ({
      version: "8",
      key: KEYS_BY_VERSION.get("8") as Buffer,
    }));
    const { narrative } = createHearthnoteCiphers(
      {
        dekForOrg,
        dekForOrgVersion: async (_o, v) => ({ version: v, key: KEYS_BY_VERSION.get(v) as Buffer }),
      },
      { scheme: "ring" },
    );
    const texts = Array.from({ length: 12 }, (_, i) => `section ${i}`);

    const sealed = await Promise.all(texts.map((t) => narrative.seal(ORG, t, FINAL)));

    expect(dekForOrg).toHaveBeenCalledTimes(1);
    expect(await Promise.all(sealed.map((s) => narrative.open(ORG, s, FINAL)))).toEqual(texts);
  });
});

describe("M8 hearthnote dual read", () => {
  it.each(["freeText", "narrative"] as const)(
    "%s: a ring value opens through a legacy-built cipher",
    async (kind) => {
      const text = await put(ring(), kind, PLAINTEXT);
      expect(await get(legacy(), kind, text)).toBe(PLAINTEXT);
    },
  );

  it.each(["freeText", "narrative"] as const)(
    "%s: a dotted value opens through a ring-built cipher",
    async (kind) => {
      const text = await put(legacy(), kind, PLAINTEXT);
      expect(await get(ring(), kind, text)).toBe(PLAINTEXT);
    },
  );

  it.each([
    ["freeText", FREE_TEXT_AAD],
    ["narrative", NARRATIVE_AAD],
  ] as const)("%s: a hand-written v1 row opens under both schemes", async (kind, aad) => {
    const text = handWrittenLegacy(aad, ORG, PLAINTEXT);
    expect(await get(legacy(), kind, text)).toBe(PLAINTEXT);
    expect(await get(ring(), kind, text)).toBe(PLAINTEXT);
  });

  it("opens a ring value sealed under a rotated-out DEK version through dekForOrgVersion", async () => {
    const blob = await ring("7").narrative.seal(ORG, PLAINTEXT, FINAL);
    const log: string[] = [];
    expect(await ring("8", log).narrative.open(ORG, blob, FINAL)).toBe(PLAINTEXT);
    expect(log).toEqual(["7"]);
  });

  it("opens the pinned narrative and a signed section with the one narrative cipher, each under its own column", async () => {
    const { narrative } = ring();
    const layer1 = await narrative.seal(ORG, "pinned narrative", LAYER1);
    const section = await narrative.seal(ORG, "signed section", SECTION);
    expect(await narrative.open(ORG, layer1, LAYER1)).toBe("pinned narrative");
    expect(await narrative.open(ORG, section, SECTION)).toBe("signed section");
  });

  it("refuses a ring value moved to another narrative column or to the free-text envelope", async () => {
    const { narrative, freeText } = ring();
    for (const from of NARRATIVE_COLUMNS) {
      const text = await narrative.seal(ORG, PLAINTEXT, from);
      for (const to of NARRATIVE_COLUMNS.filter((c) => c !== from)) {
        await expect(narrative.open(ORG, text, to)).rejects.toThrow();
      }
      await expect(freeText.open(ORG, text)).rejects.toThrow();
    }
    const prose = await freeText.seal(ORG, PLAINTEXT);
    for (const column of NARRATIVE_COLUMNS) {
      await expect(narrative.open(ORG, prose, column)).rejects.toThrow();
    }
  });

  it("refuses a ring seal or open under a column that is not a narrative column, and a missing one", async () => {
    const { narrative } = ring();
    const sealed = await narrative.seal(ORG, PLAINTEXT, FINAL);
    await expect(narrative.seal(ORG, PLAINTEXT, "other.column" as never)).rejects.toThrow();
    await expect(narrative.seal(ORG, PLAINTEXT, undefined as never)).rejects.toThrow();
    await expect(narrative.open(ORG, sealed, "other.column" as never)).rejects.toThrow();
    await expect(narrative.open(ORG, sealed, undefined as never)).rejects.toThrow();
  });

  it("opens a legacy value under any narrative column: the legacy format has one narrative AAD", async () => {
    const text = handWrittenLegacy(NARRATIVE_AAD, ORG, PLAINTEXT);
    for (const column of NARRATIVE_COLUMNS) {
      expect(await legacy().narrative.open(ORG, text, column)).toBe(PLAINTEXT);
    }
  });
});

describe("M8 hearthnote refusals", () => {
  it("will not open a ring value in another organisation", async () => {
    const { narrative } = ring();
    const text = await narrative.seal(ORG, PLAINTEXT, FINAL);
    await expect(narrative.open(OTHER_ORG, text, FINAL)).rejects.toThrow(
      "hearthnote envelope did not open",
    );
  });

  it("will not open a free-text ring value as the narrative, nor the reverse", async () => {
    const { freeText, narrative } = ring();
    const prose = await freeText.seal(ORG, PLAINTEXT);
    const note = await narrative.seal(ORG, PLAINTEXT, FINAL);
    await expect(narrative.open(ORG, prose, FINAL)).rejects.toThrow(
      "hearthnote envelope did not open",
    );
    await expect(freeText.open(ORG, note)).rejects.toThrow("hearthnote envelope did not open");
  });

  it("will not open a dotted value lifted into the other envelope, as before", async () => {
    const prose = handWrittenLegacy(FREE_TEXT_AAD, ORG, PLAINTEXT);
    await expect(ring().narrative.open(ORG, prose, FINAL)).rejects.toThrow();
  });

  it("refuses a tampered ring value with one constant message", async () => {
    const { narrative } = ring();
    const text = await narrative.seal(ORG, PLAINTEXT, FINAL);
    const flipped = `${text.slice(0, -6)}${text.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}`;
    await expect(narrative.open(ORG, flipped, FINAL)).rejects.toThrow(
      "hearthnote envelope did not open",
    );
  });

  it("refuses a ring value relabelled to another DEK version", async () => {
    const sameKey = Buffer.alloc(32, 0x07);
    const keys: EncounterTenantKeyProvider = {
      dekForOrg: async () => ({ version: "7", key: sameKey }),
      dekForOrgVersion: async (_o, version) => ({ version, key: sameKey }),
    };
    const { narrative } = createHearthnoteCiphers(keys, { scheme: "ring" });
    const text = await narrative.seal(ORG, PLAINTEXT, FINAL);
    expect(await narrative.open(ORG, text, FINAL)).toBe(PLAINTEXT);
    await expect(narrative.open(ORG, `8${text.slice(text.indexOf(":"))}`, FINAL)).rejects.toThrow(
      "hearthnote envelope did not open",
    );
  });

  it("refuses the eraser's empty sentinel and a value that is neither format, under both schemes", async () => {
    for (const build of [legacy, ring]) {
      await expect(build().narrative.open(ORG, "", FINAL)).rejects.toThrow();
      await expect(build().freeText.open(ORG, "plain")).rejects.toThrow();
    }
  });

  it("refuses a ring-shaped value with an empty envelope before it asks for a key", async () => {
    const asked: string[] = [];
    const { narrative } = ring("8", asked);
    await expect(narrative.open(ORG, "8:!!", FINAL)).rejects.toThrow(
      "hearthnote envelope did not open",
    );
    expect(asked).toEqual([]);
  });

  it("lets a key-provider outage on a ring open propagate untouched", async () => {
    const text = await ring().narrative.seal(ORG, PLAINTEXT, FINAL);
    const down: EncounterTenantKeyProvider = {
      dekForOrg: async () => {
        throw new Error("key service unavailable");
      },
      dekForOrgVersion: async () => {
        throw new Error("key service unavailable");
      },
    };
    await expect(
      createHearthnoteCiphers(down, { scheme: "ring" }).narrative.open(ORG, text, FINAL),
    ).rejects.toThrow("key service unavailable");
  });

  it("never puts plaintext or ids in a refusal", async () => {
    const { narrative } = ring();
    const text = await narrative.seal(ORG, PLAINTEXT, FINAL);
    const err = (await narrative.open(OTHER_ORG, text, FINAL).catch((e: Error) => e)) as Error;
    expect(err.message).not.toContain("synthetic");
    expect(err.message).not.toContain(OTHER_ORG);
  });
});
