// M26 PS&R raw-file object (ADR-0117): `M26_PSR_SEAL_SCHEME` (legacy by default) picks the format NEW objects are written in; a read dispatches on the
// object's prefix and understands both. `v1.` is the legacy dotted envelope (the DEK version travels in the object), `v2.` is the shared seal envelope
// under a per-purpose subkey of the tenant DEK, bound to the organisation, the object key and the DEK version. Synthetic bytes and keys only.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PSR_SEAL_SCHEME_ENV,
  type PsrSealScheme,
  createPsrFileStore,
  psrSealSchemeFromEnv,
} from "../psr/psr-file-store";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const KEY_A = "psr/a/synthetic.csv";
const KEY_B = "psr/a/other.csv";
const CSV = Buffer.from("MBI,Paid Amount\nSYNTHETIC-0001,100.00\n");
// Not valid UTF-8: the store handles bytes, so a Latin-1 export must survive the round trip untouched.
const NON_UTF8 = Buffer.from([0x4d, 0x42, 0x49, 0x2c, 0xe9, 0xff, 0xfe, 0x0a]);

function fixture(scheme?: PsrSealScheme) {
  const objects = new Map<string, Uint8Array>();
  const deks = new Map<string, Buffer>([["1", randomBytes(32)]]);
  const keys = {
    dekForOrg: async () => ({ version: "1", key: deks.get("1") as Buffer }),
    dekForOrgVersion: async (_org: string, version: string) => {
      const key = deks.get(version);
      if (!key) throw new Error("no such DEK version");
      return { version, key };
    },
  };
  const client = {
    putObject: async ({
      organizationId,
      objectKey,
      bytes,
    }: {
      organizationId: string;
      objectKey: string;
      bytes: Uint8Array;
    }) => {
      objects.set(`${organizationId}/${objectKey}`, bytes);
    },
    getObject: async ({
      organizationId,
      objectKey,
    }: {
      organizationId: string;
      objectKey: string;
    }) => {
      const found = objects.get(`${organizationId}/${objectKey}`);
      if (!found) throw new Error("missing");
      return found;
    },
  };
  const storeFor = (as?: PsrSealScheme) =>
    createPsrFileStore({ keys, objects: client, ...(as ? { scheme: as } : {}) });
  return { objects, deks, store: storeFor(scheme), storeFor };
}

const text = (objects: Map<string, Uint8Array>, org: string, key: string): string =>
  Buffer.from(objects.get(`${org}/${key}`) as Uint8Array).toString("utf8");

describe("M26_PSR_SEAL_SCHEME", () => {
  it("defaults to legacy when unset or blank, and reads ring ignoring case and padding", () => {
    expect(psrSealSchemeFromEnv({})).toBe("legacy");
    expect(psrSealSchemeFromEnv({ [PSR_SEAL_SCHEME_ENV]: "" })).toBe("legacy");
    expect(psrSealSchemeFromEnv({ [PSR_SEAL_SCHEME_ENV]: " LEGACY " })).toBe("legacy");
    expect(psrSealSchemeFromEnv({ [PSR_SEAL_SCHEME_ENV]: " Ring " })).toBe("ring");
  });

  it("refuses a typo without echoing it", () => {
    const attempt = () => psrSealSchemeFromEnv({ [PSR_SEAL_SCHEME_ENV]: "rign-xyz" });
    expect(attempt).toThrow(PSR_SEAL_SCHEME_ENV);
    expect(attempt).not.toThrow(/rign-xyz/);
  });
});

describe("what is written", () => {
  it("writes the legacy v1. object when no scheme is named", async () => {
    const { store, objects } = fixture();
    await store.put(ORG_A, KEY_A, CSV);
    expect(text(objects, ORG_A, KEY_A).startsWith("v1.")).toBe(true);
  });

  it("writes the legacy v1. object under scheme legacy", async () => {
    const { store, objects } = fixture("legacy");
    await store.put(ORG_A, KEY_A, CSV);
    expect(text(objects, ORG_A, KEY_A).startsWith("v1.")).toBe(true);
  });

  it("writes the shared-envelope v2. object only under scheme ring, and never the plaintext", async () => {
    const { store, objects } = fixture("ring");
    await store.put(ORG_A, KEY_A, CSV);
    const stored = text(objects, ORG_A, KEY_A);
    expect(stored.startsWith("v2.")).toBe(true);
    expect(stored).not.toContain("SYNTHETIC-0001");
    expect(stored.split(".").length).toBe(3);
  });
});

describe("what is read", () => {
  it("round-trips under both schemes, including bytes that are not UTF-8", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const { store } = fixture(scheme);
      await store.put(ORG_A, KEY_A, CSV);
      await store.put(ORG_A, KEY_B, NON_UTF8);
      expect(Buffer.from(await store.get(ORG_A, KEY_A)).equals(CSV)).toBe(true);
      expect(Buffer.from(await store.get(ORG_A, KEY_B)).equals(NON_UTF8)).toBe(true);
    }
  });

  it("reads whatever the scheme says: each store opens the other's objects", async () => {
    const legacyWrote = fixture("legacy");
    await legacyWrote.store.put(ORG_A, KEY_A, CSV);
    expect(Buffer.from(await legacyWrote.storeFor("ring").get(ORG_A, KEY_A)).equals(CSV)).toBe(
      true,
    );
    const ringWrote = fixture("ring");
    await ringWrote.store.put(ORG_A, KEY_A, CSV);
    expect(Buffer.from(await ringWrote.storeFor("legacy").get(ORG_A, KEY_A)).equals(CSV)).toBe(
      true,
    );
  });

  it("opens an old object by the DEK version it names after the ring rotated", async () => {
    const f = fixture("ring");
    await f.store.put(ORG_A, KEY_A, CSV);
    f.deks.set("2", randomBytes(32));
    expect(Buffer.from(await f.store.get(ORG_A, KEY_A)).equals(CSV)).toBe(true);
  });

  it("refuses a v2. object copied to another organisation or another object key", async () => {
    const { store, objects } = fixture("ring");
    await store.put(ORG_A, KEY_A, CSV);
    const stored = objects.get(`${ORG_A}/${KEY_A}`) as Uint8Array;
    objects.set(`${ORG_B}/${KEY_A}`, stored);
    objects.set(`${ORG_A}/${KEY_B}`, stored);
    await expect(store.get(ORG_B, KEY_A)).rejects.toThrow();
    await expect(store.get(ORG_A, KEY_B)).rejects.toThrow();
  });

  it("refuses a v2. object relabelled under another DEK version (the version is authenticated)", async () => {
    const f = fixture("ring");
    await f.store.put(ORG_A, KEY_A, CSV);
    f.deks.set("2", f.deks.get("1") as Buffer); // same key bytes: only the authenticated label can refuse
    const [prefix, version, body] = text(f.objects, ORG_A, KEY_A).split(".");
    expect(version).toBe(Buffer.from("1", "utf8").toString("base64url"));
    const relabelled = [prefix, Buffer.from("2", "utf8").toString("base64url"), body].join(".");
    f.objects.set(`${ORG_A}/${KEY_A}`, Buffer.from(relabelled, "utf8"));
    await expect(f.store.get(ORG_A, KEY_A)).rejects.toThrow();
  });

  it("refuses a v2. object under another key, a flipped byte, a truncation and an unknown prefix", async () => {
    const f = fixture("ring");
    await f.store.put(ORG_A, KEY_A, CSV);
    const original = text(f.objects, ORG_A, KEY_A);
    const put = (value: string) => f.objects.set(`${ORG_A}/${KEY_A}`, Buffer.from(value, "utf8"));
    const [prefix, version, body] = original.split(".");
    const flipped = Buffer.from(body as string, "base64url");
    flipped[20] = (flipped[20] ?? 0) ^ 0xff;
    for (const bad of [
      [prefix, version, flipped.toString("base64url")].join("."),
      [prefix, version, (body as string).slice(0, 20)].join("."),
      `v3.${version}.${body}`,
      "garbage",
      "",
    ]) {
      put(bad);
      await expect(f.store.get(ORG_A, KEY_A)).rejects.toThrow();
    }
    f.deks.set("1", randomBytes(32)); // another key under the same version
    put(original);
    await expect(f.store.get(ORG_A, KEY_A)).rejects.toThrow();
  });

  it("refuses a malformed DEK label before the provider, and lets a provider failure through as itself", async () => {
    const f = fixture("ring");
    await f.store.put(ORG_A, KEY_A, CSV);
    const [prefix, , body] = text(f.objects, ORG_A, KEY_A).split(".");
    const badLabel = [prefix, Buffer.from("../x", "utf8").toString("base64url"), body].join(".");
    f.objects.set(`${ORG_A}/${KEY_A}`, Buffer.from(badLabel, "utf8"));
    await expect(f.store.get(ORG_A, KEY_A)).rejects.toThrow("PS&R file could not be opened");
    f.deks.delete("1"); // the key ring no longer knows the version: an outage-shaped failure, not a tampered file
    const original = [prefix, Buffer.from("1", "utf8").toString("base64url"), body].join(".");
    f.objects.set(`${ORG_A}/${KEY_A}`, Buffer.from(original, "utf8"));
    await expect(f.store.get(ORG_A, KEY_A)).rejects.toThrow("no such DEK version");
  });

  it("refuses a DEK that is not 32 bytes on write, under both schemes", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const f = fixture(scheme);
      f.deks.set("1", randomBytes(16));
      await expect(f.store.put(ORG_A, KEY_A, CSV)).rejects.toThrow("32 bytes");
    }
  });
});
