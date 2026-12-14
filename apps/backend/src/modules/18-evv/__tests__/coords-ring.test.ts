// apps/backend/src/modules/18-evv/__tests__/coords-ring.test.ts — `evv_event.coords_cipher` and
// `evv_geofence_evaluation.device_coords_cipher` under the two seal schemes (ADR-0117): `legacy` (the default) writes the dotted
// `v1.<dekVersion>.<nonce>.<tag>.<ct>` envelope, `ring` writes the shared ring value `<dekVersion>:<base64>` (row-less variant,
// purpose `m18.evv`, column label `evv.coords`, the SAME label for both copies because both hold the same bytes). Reads open both
// whatever the scheme, told apart by the stored text. Keys, ids and coordinates are synthetic.
import { createCipheriv, randomBytes } from "node:crypto";
import {
  type RingValueErrors,
  openRowlessRingValue,
  sealRingValue,
  sealRowlessRingValue,
  splitRingValue,
} from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import {
  EVV_COORDS_RING_COLUMN,
  EVV_COORDS_RING_PURPOSE,
  EVV_COORDS_SEAL_SCHEME_ENV,
  type EvvCoordsKeyProvider,
  EvvCoordsKeyUnboundError,
  LEGACY_COORDS_DEK_VERSION,
  UNBOUND_EVV_COORDS_CIPHER,
  createEvvCoordsCipher,
  evvCoordsSealSchemeFromEnv,
  isLegacyStoredCoords,
  storedCoordsFormat,
} from "../coords";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const PORTLAND = { lat: 45.5152, lng: -122.6784 };
const SALEM = { lat: 44.9429, lng: -123.0351 };

const KEY_V7 = Buffer.alloc(32, 0x07);
const KEY_V8 = Buffer.alloc(32, 0x08);

/** Two DEK versions with different key bytes; `current` is what the ring seals under. */
function provider(current = "v8"): EvvCoordsKeyProvider {
  const byVersion: Record<string, Buffer> = { v7: KEY_V7, v8: KEY_V8 };
  return {
    dekForOrg: async () => ({ version: current, key: byVersion[current] as Buffer }),
    dekForOrgVersion: async (_org, version) => {
      const key = byVersion[version];
      if (!key) throw new Error("no such dek version");
      return { version, key };
    },
  };
}

const legacyCipher = (current = "v8") => createEvvCoordsCipher(provider(current));
const ringCipher = (current = "v8") => createEvvCoordsCipher(provider(current), { scheme: "ring" });

/** A value written by the release before this change, built by hand (not by the code under test). */
function handWrittenV1(org: string, coords: { lat: number; lng: number }, version = "v7"): string {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", version === "v7" ? KEY_V7 : KEY_V8, nonce);
  c.setAAD(Buffer.from(`m18:evv:coords:${org}`, "utf8"));
  const ct = Buffer.concat([c.update(`${coords.lat},${coords.lng}`, "utf8"), c.final()]);
  return [
    "v1",
    version,
    nonce.toString("base64url"),
    c.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

const errors: RingValueErrors = {
  keyUnavailable: () => new Error("key"),
  unreadable: () => new Error("unreadable"),
};

const spec = (organizationId = ORG) => ({
  purpose: EVV_COORDS_RING_PURPOSE,
  column: EVV_COORDS_RING_COLUMN,
  organizationId,
});

const legacyBase64 = (): string => Buffer.from("45.5,-122.6").toString("base64");

describe("EVV coordinate seal scheme setting", () => {
  it("defaults to legacy and reads ring from the environment", () => {
    expect(evvCoordsSealSchemeFromEnv({})).toBe("legacy");
    expect(evvCoordsSealSchemeFromEnv({ [EVV_COORDS_SEAL_SCHEME_ENV]: "ring" })).toBe("ring");
    expect(evvCoordsSealSchemeFromEnv({ [EVV_COORDS_SEAL_SCHEME_ENV]: " Ring " })).toBe("ring");
  });

  it("names its variable M18_EVV_COORDS_SEAL_SCHEME", () => {
    expect(EVV_COORDS_SEAL_SCHEME_ENV).toBe("M18_EVV_COORDS_SEAL_SCHEME");
  });

  it("names one purpose and one column label, shared by both copies", () => {
    expect(EVV_COORDS_RING_PURPOSE).toBe("m18.evv");
    expect(EVV_COORDS_RING_COLUMN).toBe("evv.coords");
  });

  it("refuses a typo in the environment by name, never echoing the value", () => {
    expect(() =>
      evvCoordsSealSchemeFromEnv({ [EVV_COORDS_SEAL_SCHEME_ENV]: "rign-secret" }),
    ).toThrow("M18_EVV_COORDS_SEAL_SCHEME must be 'legacy' or 'ring'");
    expect(() =>
      evvCoordsSealSchemeFromEnv({ [EVV_COORDS_SEAL_SCHEME_ENV]: "rign-secret" }),
    ).not.toThrow(/rign-secret/);
  });

  it("refuses a typo handed to the constructor, never echoing the value", () => {
    expect(() => createEvvCoordsCipher(provider(), { scheme: "rign-secret" as never })).toThrow(
      "M18_EVV_COORDS_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
    expect(() => createEvvCoordsCipher(provider(), { scheme: "rign-secret" as never })).not.toThrow(
      /rign-secret/,
    );
  });
});

describe("EVV coordinate write format", () => {
  it("writes the dotted v1 envelope by default", async () => {
    const sealed = await legacyCipher().seal(ORG, PORTLAND);
    expect(sealed.cipher.startsWith("v1.v8.")).toBe(true);
    expect(sealed.cipher).not.toContain(":");
    expect(sealed.dekVersion).toBe("v8");
  });

  it("writes the ring value under the ring scheme, DEK version first, not a v1 envelope", async () => {
    const sealed = await ringCipher().seal(ORG, PORTLAND);
    expect(sealed.cipher.startsWith("v8:")).toBe(true);
    expect(sealed.cipher.startsWith("v1.")).toBe(false);
    expect(sealed.cipher).not.toContain("45.5152");
    expect(sealed.dekVersion).toBe("v8");
  });

  it("returns ONE sealed string, so both copies are written with the same bytes", async () => {
    const sealed = await ringCipher().seal(ORG, PORTLAND);
    expect(Object.keys(sealed).sort()).toEqual(["cipher", "dekVersion"]);
    expect(await ringCipher().open(ORG, sealed.cipher)).toEqual(PORTLAND);
  });

  it("uses a fresh nonce for every ring seal", async () => {
    const cipher = ringCipher();
    expect((await cipher.seal(ORG, PORTLAND)).cipher).not.toBe(
      (await cipher.seal(ORG, PORTLAND)).cipher,
    );
  });

  it("lets the caller name the format: the rotation re-seals a row in the format it already has", async () => {
    const asRing = await legacyCipher().seal(ORG, PORTLAND, "ring");
    const asV1 = await ringCipher().seal(ORG, PORTLAND, "v1");
    expect(storedCoordsFormat(asRing.cipher)).toBe("ring");
    expect(storedCoordsFormat(asV1.cipher)).toBe("v1");
  });

  it("refuses to seal under a DEK that is not 32 bytes, under either scheme", async () => {
    const short: EvvCoordsKeyProvider = {
      dekForOrg: async () => ({ version: "v8", key: Buffer.alloc(16) }),
      dekForOrgVersion: async () => ({ version: "v8", key: Buffer.alloc(16) }),
    };
    await expect(createEvvCoordsCipher(short).seal(ORG, PORTLAND)).rejects.toThrow(/32 bytes/);
    await expect(
      createEvvCoordsCipher(short, { scheme: "ring" }).seal(ORG, PORTLAND),
    ).rejects.toThrow(/32 bytes/);
  });

  it.each(["v.8", "v8:x", ""])(
    "refuses a DEK version label that could be mistaken for the other format (%j), under either scheme",
    async (label) => {
      const odd: EvvCoordsKeyProvider = {
        dekForOrg: async () => ({ version: label, key: KEY_V8 }),
        dekForOrgVersion: async () => ({ version: label, key: KEY_V8 }),
      };
      await expect(createEvvCoordsCipher(odd).seal(ORG, PORTLAND)).rejects.toThrow();
      await expect(
        createEvvCoordsCipher(odd, { scheme: "ring" }).seal(ORG, PORTLAND),
      ).rejects.toThrow();
    },
  );

  it("refuses a DEK version label the ring value cannot carry (a blank), under the ring scheme", async () => {
    const odd: EvvCoordsKeyProvider = {
      dekForOrg: async () => ({ version: "v 8", key: KEY_V8 }),
      dekForOrgVersion: async () => ({ version: "v 8", key: KEY_V8 }),
    };
    await expect(
      createEvvCoordsCipher(odd, { scheme: "ring" }).seal(ORG, PORTLAND),
    ).rejects.toThrow();
  });

  it("still refuses an out-of-range coordinate under the ring scheme", async () => {
    await expect(ringCipher().seal(ORG, { lat: 91, lng: 0 })).rejects.toThrow();
  });
});

describe("EVV coordinate dual read, by format", () => {
  it("opens a ring value through a cipher built with the legacy scheme", async () => {
    const sealed = await ringCipher().seal(ORG, PORTLAND);
    expect(await legacyCipher().open(ORG, sealed.cipher)).toEqual(PORTLAND);
  });

  it("opens a dotted value through a cipher built with the ring scheme", async () => {
    const sealed = await legacyCipher().seal(ORG, PORTLAND);
    expect(await ringCipher().open(ORG, sealed.cipher)).toEqual(PORTLAND);
  });

  it.each([
    ["legacy", legacyCipher],
    ["ring", ringCipher],
  ])("opens a hand-written v1 value under the %s scheme", async (_name, build) => {
    expect(await build().open(ORG, handWrittenV1(ORG, SALEM))).toEqual(SALEM);
  });

  it("opens a ring value sealed under a rotated-out DEK version through dekForOrgVersion", async () => {
    const old = await ringCipher("v7").seal(ORG, PORTLAND);
    expect(old.dekVersion).toBe("v7");
    expect(await ringCipher("v8").open(ORG, old.cipher)).toEqual(PORTLAND);
  });

  it("round-trips the extremes and a genuine zero pair as ring values", async () => {
    const cipher = ringCipher();
    for (const coords of [
      { lat: 90, lng: 180 },
      { lat: -90, lng: -180 },
      { lat: 0, lng: 0 },
    ]) {
      expect(await cipher.open(ORG, (await cipher.seal(ORG, coords)).cipher)).toEqual(coords);
    }
  });

  describe("storedCoordsFormat", () => {
    it("tells the shapes apart by their text, never by trying one and falling back", async () => {
      const ring = (await ringCipher().seal(ORG, PORTLAND)).cipher;
      const v1 = (await legacyCipher().seal(ORG, PORTLAND)).cipher;
      expect(storedCoordsFormat(ring)).toBe("ring");
      expect(storedCoordsFormat(v1)).toBe("v1");
      expect(storedCoordsFormat(legacyBase64())).toBe("legacy");
    });

    it("never calls a value that carries ':' legacy base64: base64 has no ':'", () => {
      expect(storedCoordsFormat("not a label:AAAA")).toBe("malformed");
      expect(storedCoordsFormat(":AAAA")).toBe("malformed");
      // A body that is not standard base64 is not a ring value as this module writes it.
      expect(storedCoordsFormat("v8:not base64!")).toBe("malformed");
      expect(storedCoordsFormat("v8:")).toBe("malformed");
      expect(storedCoordsFormat("v8:AAAA\n")).toBe("malformed");
    });

    it("calls a dotted value that carries ':' malformed, so no stored text reaches a key lookup", () => {
      expect(storedCoordsFormat("v1.x:AAAA")).toBe("malformed");
      expect(storedCoordsFormat("v1.v2.AAAA.AAAA.AAAA:x")).toBe("malformed");
    });

    it("reads a ring value with a '-' or '_' in its label as ring", () => {
      expect(storedCoordsFormat("v8-b_2:AAAA")).toBe("ring");
    });

    it("keeps isLegacyStoredCoords for legacy base64 only", async () => {
      const ring = (await ringCipher().seal(ORG, PORTLAND)).cipher;
      expect(isLegacyStoredCoords(ring)).toBe(false);
      expect(isLegacyStoredCoords("garbage:AAAA")).toBe(false);
      expect(isLegacyStoredCoords(legacyBase64())).toBe(true);
      expect(isLegacyStoredCoords(null)).toBe(false);
    });
  });

  it("a ring value does not read as unavailable: it opens to its coordinate, never to null", async () => {
    const sealed = await ringCipher().seal(ORG, PORTLAND);
    expect(await legacyCipher().open(ORG, sealed.cipher)).not.toBeNull();
  });

  it("still reads legacy base64 as unavailable without consulting a key", async () => {
    let consulted = false;
    const cipher = createEvvCoordsCipher({
      dekForOrg: async () => {
        consulted = true;
        throw new Error("unexpected");
      },
      dekForOrgVersion: async () => {
        consulted = true;
        throw new Error("unexpected");
      },
    });
    expect(await cipher.open(ORG, legacyBase64())).toBeNull();
    expect(consulted).toBe(false);
  });

  it("fails loud on a value that carries ':' but is not a ring value", async () => {
    await expect(ringCipher().open(ORG, "not a label:AAAA")).rejects.toThrow("malformed");
  });
});

describe("EVV coordinate ring refusals (relabel and copy)", () => {
  const plaintext = `${PORTLAND.lat},${PORTLAND.lng}`;
  const dek = { version: "v8", key: KEY_V8 };

  it("will not open a ring value in another organisation", async () => {
    const sealed = await ringCipher().seal(ORG, PORTLAND);
    await expect(ringCipher().open(OTHER_ORG, sealed.cipher)).rejects.toThrow();
  });

  it("will not open a value sealed for another column of the same module and organisation", async () => {
    const other = sealRowlessRingValue(
      plaintext,
      dek,
      { ...spec(), column: "evv_event.other_cipher" },
      errors,
    );
    await expect(ringCipher().open(ORG, other)).rejects.toThrow();
  });

  it("will not open a value sealed for another purpose, even under the same column label", async () => {
    const other = sealRowlessRingValue(
      plaintext,
      dek,
      { ...spec(), purpose: "m20.field-safety" },
      errors,
    );
    await expect(ringCipher().open(ORG, other)).rejects.toThrow();
  });

  it("will not open another module's ring value that holds a well-formed coordinate", async () => {
    const other = sealRowlessRingValue(
      plaintext,
      dek,
      { purpose: "m16.bereavement", column: "bereaved_contact.phone", organizationId: ORG },
      errors,
    );
    await expect(ringCipher().open(ORG, other)).rejects.toThrow();
  });

  it("will not open a row-bound value (it never opens as a row-less one)", async () => {
    const rowBound = sealRingValue(
      plaintext,
      dek,
      { ...spec(), rowId: "00000000-0000-4000-8000-0000000000c1" },
      errors,
    );
    await expect(ringCipher().open(ORG, rowBound)).rejects.toThrow();
  });

  it("refuses a ring value relabelled to another DEK version", async () => {
    // Both versions hand back the SAME key bytes, so the only thing that differs is the authenticated label.
    const sameKey: EvvCoordsKeyProvider = {
      dekForOrg: async () => ({ version: "v7", key: KEY_V7 }),
      dekForOrgVersion: async (_org, version) => ({ version, key: KEY_V7 }),
    };
    const cipher = createEvvCoordsCipher(sameKey, { scheme: "ring" });
    const sealed = await cipher.seal(ORG, PORTLAND);
    expect(await cipher.open(ORG, sealed.cipher)).toEqual(PORTLAND);
    const relabelled = `v9${sealed.cipher.slice(sealed.cipher.indexOf(":"))}`;
    await expect(cipher.open(ORG, relabelled)).rejects.toThrow();
  });

  it("refuses a tampered ring value with a message that names no id and no coordinate", async () => {
    const cipher = ringCipher();
    const sealed = await cipher.seal(ORG, PORTLAND);
    const end = sealed.cipher.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA";
    const flipped = `${sealed.cipher.slice(0, -6)}${end}`;
    const err = await cipher.open(ORG, flipped).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(ORG);
    expect((err as Error).message).not.toMatch(/45\.5|122\.6/);
  });

  it("lets a key-provider outage on a ring open propagate untouched", async () => {
    const sealed = await ringCipher().seal(ORG, PORTLAND);
    const down: EvvCoordsKeyProvider = {
      dekForOrg: async () => {
        throw new Error("key service unavailable");
      },
      dekForOrgVersion: async () => {
        throw new Error("key service unavailable");
      },
    };
    await expect(
      createEvvCoordsCipher(down, { scheme: "ring" }).open(ORG, sealed.cipher),
    ).rejects.toThrow("key service unavailable");
  });

  it("an unbound cipher refuses to seal and to open a ring value, but reads absent and legacy as null", async () => {
    const sealed = await ringCipher().seal(ORG, PORTLAND);
    await expect(UNBOUND_EVV_COORDS_CIPHER.seal(ORG, PORTLAND)).rejects.toBeInstanceOf(
      EvvCoordsKeyUnboundError,
    );
    await expect(UNBOUND_EVV_COORDS_CIPHER.open(ORG, sealed.cipher)).rejects.toBeInstanceOf(
      EvvCoordsKeyUnboundError,
    );
    expect(await UNBOUND_EVV_COORDS_CIPHER.open(ORG, null)).toBeNull();
    expect(await UNBOUND_EVV_COORDS_CIPHER.open(ORG, legacyBase64())).toBeNull();
  });

  it("keeps the legacy sentinel", () => {
    expect(LEGACY_COORDS_DEK_VERSION).toBe("legacy-unencrypted");
  });
});

describe("EVV coordinate ring value, stored vector (fixed synthetic DEK)", () => {
  // Produced once by `ringCipher("v7").seal(ORG, PORTLAND)` under KEY_V7 (32 bytes of 0x07). Never regenerate it to make a failing run
  // pass: a failure here means the purpose, the column label, the key derivation or the stored form changed, which strands every ring
  // value already written.
  const VECTOR = "v7:gOcaAuzXCr6bdRTviPlK46PXtC+uxtRHrap8IWxFweq09yhEwPkt0I46WfSVyQ==";

  it("opens the stored vector through the module's own cipher", async () => {
    expect(await ringCipher("v8").open(ORG, VECTOR)).toEqual(PORTLAND);
  });

  it("opens only under purpose m18.evv, column evv.coords, this organisation and the named DEK version", () => {
    const ring = splitRingValue(VECTOR);
    if (!ring) throw new Error("not a ring value");
    expect(ring.keyId).toBe("v7");
    expect(ring.envelope[0]).toBe(0x80);
    expect(openRowlessRingValue(ring, KEY_V7, spec(), errors)).toBe("45.5152,-122.6784");
    expect(() =>
      openRowlessRingValue(ring, KEY_V7, { ...spec(), column: "coords" }, errors),
    ).toThrow();
    expect(() =>
      openRowlessRingValue(ring, KEY_V7, { ...spec(), purpose: "m18" }, errors),
    ).toThrow();
    expect(() => openRowlessRingValue(ring, KEY_V7, spec(OTHER_ORG), errors)).toThrow();
  });

  it("is not a v1 value and not legacy base64", () => {
    expect(storedCoordsFormat(VECTOR)).toBe("ring");
    expect(isLegacyStoredCoords(VECTOR)).toBe(false);
  });
});
