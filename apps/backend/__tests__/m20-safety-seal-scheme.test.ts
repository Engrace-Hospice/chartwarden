// apps/backend/__tests__/m20-safety-seal-scheme.test.ts — M20's sealed `_cipher` bytea columns on the three tables the app role may UPDATE
// (`safety_check_in`, `safety_sos_alert`, `safety_incident`) under the two seal schemes (ADR-0117): `legacy` (the default) writes the
// UTF-8 bytes of `v1.<dekVersion>.<nonce>.<tag>.<ct>`, `ring` writes the UTF-8 bytes of the shared ring value `<dekVersion>:<base64>`
// bound to the organisation, the purpose, the COLUMN label and the DEK version (row-less: the writers seal before the row exists and the
// readers are handed only the bytes). Reads open both whatever the scheme. Synthetic ids, keys and coordinates only.
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  SAFETY_NO_COORDINATE_SENTINEL,
  encodeCoordinates,
} from "../src/modules/20-field-safety/routes/coordinates";
import {
  SAFETY_CIPHER_COLUMNS,
  type SafetyCipherColumn,
} from "../src/modules/20-field-safety/safety-cipher-columns";
import {
  FIELD_SAFETY_SEAL_SCHEME_ENV,
  type SafetyTenantKeyProvider,
  createCoordinateDecipher,
  createSafetyCiphers,
  encryptOrNull,
  fieldSafetySealSchemeFromEnv,
} from "../src/modules/20-field-safety/safety-crypto";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const PLAINTEXT = "synthetic incident narrative, no injury";
const COL: SafetyCipherColumn = "safety_incident.narrative_cipher";
const OTHER_COL: SafetyCipherColumn = "safety_incident.witnesses_cipher";
const COORD_COL: SafetyCipherColumn = "safety_sos_alert.posted_coordinates_cipher";

const KEYS_BY_VERSION = new Map<string, Buffer>([
  ["7", Buffer.alloc(32, 0x07)],
  ["8", Buffer.alloc(32, 0x08)],
]);

function provider(current = "8", log: string[] = []): SafetyTenantKeyProvider {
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

type Ciphers = ReturnType<typeof createSafetyCiphers>;
const legacy = (current = "8") => createSafetyCiphers(provider(current));
const ring = (current = "8", log: string[] = []) =>
  createSafetyCiphers(provider(current, log), undefined, { scheme: "ring" });

const put = (c: Ciphers, plaintext = PLAINTEXT, column: SafetyCipherColumn = COL, org = ORG) =>
  c.cipher.encrypt({ organizationId: org, plaintext, column });
const get = (c: Ciphers, cipher: Uint8Array, column: SafetyCipherColumn = COL, org = ORG) =>
  c.decipher.decrypt({ organizationId: org, cipher, column });

/** A value written by the release before this change, built by hand (not by the code under test). */
function handWrittenLegacy(org: string, plaintext: string, version = "7"): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEYS_BY_VERSION.get(version) as Buffer, nonce);
  c.setAAD(Buffer.from(`m20:field_safety:cipher:${org}`, "utf8"));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return Buffer.from(
    [
      "v1",
      version,
      nonce.toString("base64url"),
      c.getAuthTag().toString("base64url"),
      ct.toString("base64url"),
    ].join("."),
    "utf8",
  );
}

describe("M20 field-safety seal scheme setting", () => {
  it("names its variable M20_FIELD_SAFETY_SEAL_SCHEME", () => {
    expect(FIELD_SAFETY_SEAL_SCHEME_ENV).toBe("M20_FIELD_SAFETY_SEAL_SCHEME");
  });

  it("defaults to legacy and reads ring from the environment", () => {
    expect(fieldSafetySealSchemeFromEnv({})).toBe("legacy");
    expect(fieldSafetySealSchemeFromEnv({ [FIELD_SAFETY_SEAL_SCHEME_ENV]: " Ring " })).toBe("ring");
  });

  it("refuses a typo in the environment by name, never echoing the value", () => {
    expect(() =>
      fieldSafetySealSchemeFromEnv({ [FIELD_SAFETY_SEAL_SCHEME_ENV]: "rign-secret" }),
    ).toThrow("M20_FIELD_SAFETY_SEAL_SCHEME must be 'legacy' or 'ring'");
  });

  it("refuses a typo handed to the constructor, never echoing the value", () => {
    expect(() =>
      createSafetyCiphers(provider(), undefined, { scheme: "rign-secret" as never }),
    ).toThrow("M20_FIELD_SAFETY_SEAL_SCHEME must be 'legacy' or 'ring'");
  });
});

describe("M20 field-safety column labels", () => {
  it("names one label per sealed column, each a table.column pair, none repeated", () => {
    expect(new Set(SAFETY_CIPHER_COLUMNS).size).toBe(SAFETY_CIPHER_COLUMNS.length);
    for (const column of SAFETY_CIPHER_COLUMNS) expect(column).toMatch(/^safety_[a-z_]+\.[a-z_]+$/);
    expect([...SAFETY_CIPHER_COLUMNS].sort()).toEqual(
      [
        "safety_check_in.posted_coordinates_cipher",
        "safety_emergency_contact_consent.scope_detail_contact",
        "safety_incident.action_plan_cipher",
        "safety_incident.narrative_cipher",
        "safety_incident.witnesses_cipher",
        "safety_sos_alert.posted_coordinates_cipher",
        "safety_sos_alert.resolution_narrative_cipher",
        "safety_sos_location_stream.coordinates_cipher",
      ].sort(),
    );
  });

  it.each(SAFETY_CIPHER_COLUMNS)("opens a ring value under its own column: %s", async (column) => {
    const bytes = await put(ring(), PLAINTEXT, column);
    expect(await get(ring(), bytes, column)).toBe(PLAINTEXT);
  });

  it.each(SAFETY_CIPHER_COLUMNS)(
    "refuses a ring value copied out of %s into every other column",
    async (column) => {
      const bytes = await put(ring(), PLAINTEXT, column);
      for (const other of SAFETY_CIPHER_COLUMNS.filter((c) => c !== column)) {
        await expect(get(ring(), bytes, other)).rejects.toThrow("M20 cipher envelope did not open");
      }
    },
  );

  it("asks for a column on every ring write and read, and refuses a missing one", async () => {
    await expect(
      ring().cipher.encrypt({ organizationId: ORG, plaintext: PLAINTEXT } as never),
    ).rejects.toThrow();
    const bytes = await put(ring());
    await expect(
      ring().decipher.decrypt({ organizationId: ORG, cipher: bytes } as never),
    ).rejects.toThrow();
  });

  it("does not bind the legacy format to a column (a v1 value opens under any column, as it always did)", async () => {
    const bytes = await put(legacy(), PLAINTEXT, COL);
    expect(await get(legacy(), bytes, OTHER_COL)).toBe(PLAINTEXT);
    expect(await get(ring(), bytes, OTHER_COL)).toBe(PLAINTEXT);
  });
});

describe("M20 field-safety write format", () => {
  it("writes the dotted v1 bytes when no option is passed, and under the legacy scheme", async () => {
    const plain = await put(createSafetyCiphers(provider()));
    const named = await put(legacy());
    for (const bytes of [plain, named]) {
      expect(bytes.toString("utf8").startsWith("v1.8.")).toBe(true);
      expect(bytes.toString("utf8")).not.toContain(":");
    }
  });

  it("writes the ring value's UTF-8 bytes under the ring scheme, not a v1 text, no plaintext", async () => {
    const bytes = await put(ring());
    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(bytes.toString("utf8").startsWith("8:")).toBe(true);
    expect(bytes.toString("utf8")).not.toContain("synthetic");
  });

  it("uses a fresh nonce for every ring seal", async () => {
    const c = ring();
    expect((await put(c)).equals(await put(c))).toBe(false);
  });

  it("refuses to seal under a DEK that is not 32 bytes, under either scheme", async () => {
    const short: SafetyTenantKeyProvider = {
      dekForOrg: async () => ({ version: "8", key: Buffer.alloc(16) }),
      dekForOrgVersion: async () => ({ version: "8", key: Buffer.alloc(16) }),
    };
    await expect(put(createSafetyCiphers(short))).rejects.toThrow("tenant DEK must be 32 bytes");
    await expect(put(createSafetyCiphers(short, undefined, { scheme: "ring" }))).rejects.toThrow(
      "tenant DEK must be 32 bytes",
    );
  });

  it("refuses to write a ring value for a DEK version label the ring format cannot store", async () => {
    const odd: SafetyTenantKeyProvider = {
      dekForOrg: async () => ({ version: "a:b", key: Buffer.alloc(32, 1) }),
      dekForOrgVersion: async () => ({ version: "a:b", key: Buffer.alloc(32, 1) }),
    };
    await expect(put(createSafetyCiphers(odd, undefined, { scheme: "ring" }))).rejects.toThrow(
      "DEK version label cannot be stored in the ring format",
    );
  });

  it("keeps the typed 503 for a keyless tenant, and the fault reporter, under the ring scheme", async () => {
    const faults: unknown[] = [];
    const named = (name: string): Error => Object.assign(new Error("x"), { name });
    const keyless = createSafetyCiphers(
      {
        ...provider(),
        dekForOrg: async () => {
          throw named("TenantKeyMissing");
        },
      },
      (cause) => faults.push(cause),
      { scheme: "ring" },
    );
    await expect(put(keyless, "x")).rejects.toMatchObject({
      code: "SAFETY_CIPHER_UNBOUND",
      statusCode: 503,
    });
    expect(faults).toEqual([]);

    const boom = new Error("KMS timeout");
    const faulty = createSafetyCiphers(
      {
        ...provider(),
        dekForOrg: async () => {
          throw boom;
        },
      },
      (cause) => faults.push(cause),
      { scheme: "ring" },
    );
    await expect(put(faulty, "x")).rejects.toMatchObject({
      code: "SAFETY_KEY_UNAVAILABLE",
      statusCode: 503,
      cause: boom,
    });
    expect(faults).toEqual([boom]);
  });

  it("still degrades to null for a panic-path coordinate when the tenant has no key, under ring", async () => {
    const keyless = createSafetyCiphers(
      {
        ...provider(),
        dekForOrg: async () => {
          throw Object.assign(new Error("x"), { name: "TenantKeyDestroyed" });
        },
      },
      undefined,
      { scheme: "ring" },
    );
    expect(
      await encryptOrNull(keyless.cipher, {
        organizationId: ORG,
        plaintext: "45.5,-122.6",
        column: COORD_COL,
      }),
    ).toBeNull();
  });
});

describe("M20 field-safety dual read", () => {
  it("opens a ring value through a cipher built with the legacy scheme", async () => {
    expect(await get(legacy(), await put(ring()))).toBe(PLAINTEXT);
  });

  it("opens a dotted value through a cipher built with the ring scheme", async () => {
    expect(await get(ring(), await put(legacy()))).toBe(PLAINTEXT);
  });

  it.each([
    ["legacy", legacy],
    ["ring", ring],
  ])("opens a hand-written v1 row under the %s scheme", async (_name, build) => {
    expect(await get(build(), handWrittenLegacy(ORG, PLAINTEXT))).toBe(PLAINTEXT);
  });

  it("opens a ring value sealed under a rotated-out DEK version through dekForOrgVersion", async () => {
    const bytes = await put(ring("7"));
    const log: string[] = [];
    expect(await get(ring("8", log), bytes)).toBe(PLAINTEXT);
    expect(log).toEqual(["7"]);
  });

  it("opens a ring coordinate for M32's incident projection, and answers null for the no-consent sentinel", async () => {
    const c = ring();
    const sealed = await put(
      c,
      encodeCoordinates({ latitude: 45.5, longitude: -122.6, accuracyM: 12 }),
      COORD_COL,
    );
    const open = createCoordinateDecipher(c.decipher, () => ORG);
    expect(await open(sealed)).toEqual({ lat: 45.5, lng: -122.6 });
    expect(await open(SAFETY_NO_COORDINATE_SENTINEL)).toBeNull();
  });

  it("answers null for a coordinate sealed under a different column (the decipher reads the SOS coordinate column only)", async () => {
    const c = ring();
    const sealed = await put(
      c,
      encodeCoordinates({ latitude: 45.5, longitude: -122.6, accuracyM: 12 }),
      "safety_check_in.posted_coordinates_cipher",
    );
    expect(await createCoordinateDecipher(c.decipher, () => ORG)(sealed)).toBeNull();
  });
});

describe("M20 field-safety refusals", () => {
  it("will not open a ring value in another organisation", async () => {
    const bytes = await put(ring());
    await expect(get(ring(), bytes, COL, OTHER_ORG)).rejects.toThrow(
      "M20 cipher envelope did not open",
    );
  });

  it("will not open a dotted value lifted into another organisation, as before", async () => {
    await expect(get(ring(), handWrittenLegacy(ORG, PLAINTEXT), COL, OTHER_ORG)).rejects.toThrow();
  });

  it("refuses a tampered ring value with one constant message", async () => {
    const text = (await put(ring())).toString("utf8");
    const flipped = Buffer.from(
      `${text.slice(0, -6)}${text.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}`,
      "utf8",
    );
    await expect(get(ring(), flipped)).rejects.toThrow("M20 cipher envelope did not open");
  });

  it("refuses a ring value relabelled to another DEK version", async () => {
    const sameKey = Buffer.alloc(32, 0x07);
    const same = createSafetyCiphers(
      {
        dekForOrg: async () => ({ version: "7", key: sameKey }),
        dekForOrgVersion: async (_o, version) => ({ version, key: sameKey }),
      },
      undefined,
      { scheme: "ring" },
    );
    const bytes = await put(same);
    expect(await get(same, bytes)).toBe(PLAINTEXT);
    const text = bytes.toString("utf8");
    const relabelled = Buffer.from(`8${text.slice(text.indexOf(":"))}`, "utf8");
    await expect(get(same, relabelled)).rejects.toThrow("M20 cipher envelope did not open");
  });

  it("throws on the no-consent sentinel and on a value that is neither format, without asking for a key", async () => {
    const log: string[] = [];
    for (const build of [legacy, ring]) {
      const c = createSafetyCiphers(
        provider("8", log),
        undefined,
        build === ring ? { scheme: "ring" } : {},
      );
      for (const cipher of [SAFETY_NO_COORDINATE_SENTINEL, Buffer.from("plain", "utf8")]) {
        await expect(get(c, cipher)).rejects.toThrow("M20 cipher envelope is malformed");
      }
    }
    expect(log).toEqual([]);
  });

  it("lets a key-provider outage on a ring open propagate untouched", async () => {
    const bytes = await put(ring());
    const down: SafetyTenantKeyProvider = {
      dekForOrg: async () => {
        throw new Error("key service unavailable");
      },
      dekForOrgVersion: async () => {
        throw new Error("key service unavailable");
      },
    };
    await expect(
      get(createSafetyCiphers(down, undefined, { scheme: "ring" }), bytes),
    ).rejects.toThrow("key service unavailable");
  });

  it("never puts plaintext or ids in a refusal", async () => {
    const bytes = await put(ring());
    const err = (await get(ring(), bytes, COL, OTHER_ORG).catch((e: Error) => e)) as Error;
    expect(err.message).not.toContain("synthetic");
    expect(err.message).not.toContain(OTHER_ORG);
  });
});
