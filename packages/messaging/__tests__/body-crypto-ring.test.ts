// @chartwarden/messaging — the ring (v2) message body envelope (M36 WP 2.13 / ADR-0058 P1).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  bodyEnvelopeScheme,
  deriveOrgDek,
  openMessageBody,
  openMessageBodyRing,
  ringEnvelopeVersion,
  sealMessageBody,
  sealMessageBodyRing,
} from "../src/crypto";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const dek = () => ({ version: "v1", key: randomBytes(32) });

describe("ring body envelope (v2)", () => {
  it("round-trips and records the ring version in the envelope", () => {
    const d = dek();
    const sealed = sealMessageBodyRing("hello ring", d, ORG_A);
    expect(sealed[0]).toBe(2);
    expect(ringEnvelopeVersion(sealed)).toBe("v1");
    expect(openMessageBodyRing(sealed, d.key, ORG_A)).toBe("hello ring");
  });

  it("round-trips an empty body and a multi-byte body", () => {
    const d = dek();
    expect(openMessageBodyRing(sealMessageBodyRing("", d, ORG_A), d.key, ORG_A)).toBe("");
    const s = '{"a":"é漢🙂"}';
    expect(openMessageBodyRing(sealMessageBodyRing(s, d, ORG_A), d.key, ORG_A)).toBe(s);
  });

  it("is bound to the org: the same key under another org id fails (AAD)", () => {
    const d = dek();
    const sealed = sealMessageBodyRing("org A only", d, ORG_A);
    expect(() => openMessageBodyRing(sealed, d.key, ORG_B)).toThrow();
  });

  it("binds optional artifact identity context without changing legacy no-context envelopes", () => {
    const d = dek();
    const aad = "m23-medicare-notice-x12:v1:org:artifact";
    const sealed = sealMessageBodyRing("exact bytes\r~", d, ORG_A, aad);
    expect(openMessageBodyRing(sealed, d.key, ORG_A, aad)).toBe("exact bytes\r~");
    expect(() => openMessageBodyRing(sealed, d.key, ORG_A, "another-artifact")).toThrow();
    expect(() => openMessageBodyRing(sealed, d.key, ORG_B, aad)).toThrow();
  });

  it("is bound to the version label: a relabelled envelope fails (AAD)", () => {
    const d = dek();
    const sealed = sealMessageBodyRing("x", d, ORG_A);
    const forged = Buffer.from(sealed);
    forged.write("v2", 2, "ascii");
    expect(() => openMessageBodyRing(forged, d.key, ORG_A)).toThrow();
  });

  it("rejects tamper, truncation, a wrong key and a bad version label", () => {
    const d = dek();
    const sealed = sealMessageBodyRing("integrity", d, ORG_A);
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 20] = (tampered[tampered.length - 20] ?? 0) ^ 1;
    expect(() => openMessageBodyRing(tampered, d.key, ORG_A)).toThrow();
    expect(() => openMessageBodyRing(sealed.subarray(0, 10), d.key, ORG_A)).toThrow(/malformed/);
    expect(() => openMessageBodyRing(sealed, randomBytes(32), ORG_A)).toThrow();
    expect(() => sealMessageBodyRing("x", { version: "bad label!", key: d.key }, ORG_A)).toThrow(
      /version/,
    );
    expect(() => sealMessageBodyRing("x", { version: "v1", key: randomBytes(16) }, ORG_A)).toThrow(
      /32/,
    );
  });

  it("classifies envelopes by scheme without decrypting", () => {
    const kek = randomBytes(32);
    const legacy = sealMessageBody("old", deriveOrgDek(kek, ORG_A));
    expect(bodyEnvelopeScheme(legacy)).toBe("legacy");
    expect(bodyEnvelopeScheme(sealMessageBodyRing("new", dek(), ORG_A))).toBe("ring");
    expect(bodyEnvelopeScheme(Buffer.alloc(0))).toBe("erased");
    expect(bodyEnvelopeScheme(Buffer.from([9, 1, 2]))).toBe("unknown");
  });

  it("the legacy opener refuses a ring envelope (no silent cross-scheme open)", () => {
    const d = dek();
    expect(() => openMessageBody(sealMessageBodyRing("n", d, ORG_A), d.key)).toThrow(/version/);
  });
});

// The stored layout is `0x02 ‖ labelLen ‖ label ‖ nonce(12) ‖ ciphertext ‖ tag(16)`, AES-256-GCM, AAD
// `chartwarden-message-body:v2:<org>:<label>`. It is rebuilt below with node:crypto directly, so a change to the layout, the
// AAD text or the algorithm fails even when the module's own seal and open still agree with each other. Rows already stored
// in this format (and every row the key-ring writer produces from now on) must keep opening.
describe("ring body envelope (v2): the stored layout is pinned independently of the module", () => {
  const KEY = Buffer.alloc(32, 7);
  const NONCE = Buffer.alloc(12, 3);
  // An optional context is one more `:<context>` segment; without one the AAD is exactly the two-field form.
  const aadFor = (org: string, label: string, context?: string) =>
    Buffer.from(
      `chartwarden-message-body:v2:${org}:${label}${context === undefined ? "" : `:${context}`}`,
      "utf8",
    );

  function referenceSeal(plaintext: string, label: string, org: string, context?: string): Buffer {
    const cipher = createCipheriv("aes-256-gcm", KEY, NONCE);
    cipher.setAAD(aadFor(org, label, context));
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const name = Buffer.from(label, "ascii");
    return Buffer.concat([Buffer.from([2, name.length]), name, NONCE, ct, cipher.getAuthTag()]);
  }

  function referenceOpen(envelope: Buffer, org: string, context?: string): string {
    expect(envelope[0]).toBe(2);
    const labelEnd = 2 + (envelope[1] ?? 0);
    const label = envelope.subarray(2, labelEnd).toString("ascii");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      KEY,
      envelope.subarray(labelEnd, labelEnd + 12),
      { authTagLength: 16 },
    );
    decipher.setAAD(aadFor(org, label, context));
    decipher.setAuthTag(envelope.subarray(envelope.length - 16));
    return Buffer.concat([
      decipher.update(envelope.subarray(labelEnd + 12, envelope.length - 16)),
      decipher.final(),
    ]).toString("utf8");
  }

  it("opens an envelope built by the reference layout", () => {
    const sealed = referenceSeal("known answer, é漢", "v3", ORG_A);
    expect(openMessageBodyRing(sealed, KEY, ORG_A)).toBe("known answer, é漢");
    expect(ringEnvelopeVersion(sealed)).toBe("v3");
  });

  it("writes the reference layout: an independent reader opens what the module seals", () => {
    const sealed = sealMessageBodyRing("written by the module", { version: "v3", key: KEY }, ORG_A);
    expect(referenceOpen(sealed, ORG_A)).toBe("written by the module");
    // 0x02, label length, label, nonce, ciphertext (one byte per plaintext byte under GCM), tag
    expect(sealed.length).toBe(2 + 2 + 12 + Buffer.byteLength("written by the module") + 16);
  });

  it("binds an optional context as a final `:<context>` AAD segment, in either direction", () => {
    const sealed = referenceSeal("with context", "v1", ORG_A, "artifact-1");
    expect(openMessageBodyRing(sealed, KEY, ORG_A, "artifact-1")).toBe("with context");
    expect(() => openMessageBodyRing(sealed, KEY, ORG_A)).toThrow();
    expect(() => openMessageBodyRing(sealed, KEY, ORG_A, "artifact-2")).toThrow();
    const written = sealMessageBodyRing(
      "with context",
      { version: "v1", key: KEY },
      ORG_A,
      "artifact-1",
    );
    expect(referenceOpen(written, ORG_A, "artifact-1")).toBe("with context");
    expect(() => referenceOpen(written, ORG_A)).toThrow();
  });

  it("uses a fresh nonce for every seal of the same plaintext", () => {
    const dek = { version: "v1", key: KEY };
    const first = sealMessageBodyRing("same plaintext", dek, ORG_A);
    const second = sealMessageBodyRing("same plaintext", dek, ORG_A);
    // 0x02, label length (2), "v1", then the 12-byte nonce
    expect(first.subarray(4, 16).equals(second.subarray(4, 16))).toBe(false);
    expect(first.equals(second)).toBe(false);
  });

  it("an envelope sealed for one org does not open under another, in either direction", () => {
    expect(() => openMessageBodyRing(referenceSeal("x", "v1", ORG_A), KEY, ORG_B)).toThrow();
    expect(() =>
      referenceOpen(sealMessageBodyRing("x", { version: "v1", key: KEY }, ORG_A), ORG_B),
    ).toThrow();
  });
});
