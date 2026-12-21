// The shared seal/open primitive: what it seals, and every way it must refuse. Keys, plaintexts and ids are synthetic.
import { createCipheriv, createSecretKey, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type SealContext,
  SealUsageError,
  canonicalizeSealContext,
  encodeSealAad as encodeCanonicalAad,
} from "../src/crypto/seal-context";
import * as sealModule from "../src/crypto/seal-envelope";
import {
  SEAL_ENVELOPE_VERSION,
  SealOpenError,
  openEnvelope,
  sealEnvelope,
} from "../src/crypto/seal-envelope";

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY = Buffer.alloc(32, 0x11);
const OTHER_KEY = Buffer.alloc(32, 0x22);
const PLAINTEXT = Buffer.from("synthetic secret value", "utf8");
const CONTEXT: SealContext = {
  purpose: "cw.test.seal",
  fields: { org: "org-1", row: "row-9", column: "secret" },
};

const encodeSealAad = (version: number, context: SealContext): Buffer =>
  encodeCanonicalAad(version, canonicalizeSealContext(context));
const sealed = (): Buffer => sealEnvelope(KEY, PLAINTEXT, CONTEXT);
const flipByteAt = (envelope: Buffer, index: number): Buffer => {
  const copy = Buffer.from(envelope);
  copy[index] = (copy[index] ?? 0) ^ 0x01;
  return copy;
};
const asContext = (value: unknown): SealContext => value as SealContext;
const asBytes = (value: unknown): Uint8Array => value as Uint8Array;
const captured = (run: () => unknown): Error => {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error("expected the call to throw");
};

describe("sealEnvelope / openEnvelope round trip", () => {
  it("opens what it sealed", () => {
    const opened = openEnvelope(KEY, sealed(), CONTEXT);

    expect(opened.equals(PLAINTEXT)).toBe(true);
  });

  it.each([
    ["an empty plaintext", Buffer.alloc(0)],
    ["a single byte", Buffer.from([0x00])],
    ["every byte value", Buffer.from(Array.from({ length: 256 }, (_, i) => i))],
    ["64 KiB", randomBytes(64 * 1024)],
  ])("round-trips %s", (_label, plaintext) => {
    const envelope = sealEnvelope(KEY, plaintext, CONTEXT);

    expect(openEnvelope(KEY, envelope, CONTEXT).equals(plaintext)).toBe(true);
  });

  it("writes version(1) ‖ nonce(12) ‖ ciphertext ‖ tag(16) with the module's version byte first", () => {
    const envelope = sealed();

    expect(SEAL_ENVELOPE_VERSION).toBe(0x80);
    expect(envelope[0]).toBe(SEAL_ENVELOPE_VERSION);
    expect(envelope.byteLength).toBe(1 + NONCE_BYTES + PLAINTEXT.byteLength + TAG_BYTES);
  });

  it("seals an empty plaintext to the 29-byte minimum", () => {
    expect(sealEnvelope(KEY, Buffer.alloc(0), CONTEXT).byteLength).toBe(
      1 + NONCE_BYTES + TAG_BYTES,
    );
  });

  it("gives a different envelope each time the same plaintext is sealed", () => {
    const first = sealed();
    const second = sealed();

    expect(first.equals(second)).toBe(false);
    expect(first.subarray(1, 1 + NONCE_BYTES).equals(second.subarray(1, 1 + NONCE_BYTES))).toBe(
      false,
    );
  });

  // A uniqueness check, not a randomness proof: it catches a repeated or constant nonce, not a predictable counter. The
  // source is node's CSPRNG and the known-answer test pins that the module asks it for exactly 12 bytes per seal.
  it("never repeats a nonce across 10,000 seals", () => {
    const nonces = new Set<string>();

    for (let i = 0; i < 10_000; i += 1) {
      const envelope = sealEnvelope(KEY, PLAINTEXT, CONTEXT);
      nonces.add(envelope.subarray(1, 1 + NONCE_BYTES).toString("hex"));
    }

    expect(nonces.size).toBe(10_000);
  });

  it("opens under the same context whatever order its fields are listed in", () => {
    const reordered: SealContext = {
      purpose: CONTEXT.purpose,
      fields: { row: "row-9", column: "secret", org: "org-1" },
    };

    expect(openEnvelope(KEY, sealed(), reordered).equals(PLAINTEXT)).toBe(true);
  });

  it("round-trips non-ASCII context values", () => {
    const context: SealContext = {
      purpose: "cw.test.seal",
      fields: { name: "Zoë 日本語 \u{1F600}" },
    };

    const envelope = sealEnvelope(KEY, PLAINTEXT, context);

    expect(openEnvelope(KEY, envelope, context).equals(PLAINTEXT)).toBe(true);
  });

  it("leaves the key, the plaintext and the context untouched", () => {
    const key = Buffer.from(KEY);
    const plaintext = Buffer.from(PLAINTEXT);
    const context: SealContext = { purpose: CONTEXT.purpose, fields: { ...CONTEXT.fields } };
    Object.freeze(context.fields);
    Object.freeze(context);

    const envelope = sealEnvelope(key, plaintext, context);
    openEnvelope(key, envelope, context);

    expect(key.equals(KEY)).toBe(true);
    expect(plaintext.equals(PLAINTEXT)).toBe(true);
    expect(context.fields).toEqual(CONTEXT.fields);
  });

  it("returns plaintext that shares no memory with the envelope", () => {
    const envelope = sealed();

    openEnvelope(KEY, envelope, CONTEXT).fill(0);

    expect(openEnvelope(KEY, envelope, CONTEXT).equals(PLAINTEXT)).toBe(true);
  });
});

describe("context binding", () => {
  it("refuses an envelope opened under a different purpose", () => {
    const wrong: SealContext = { ...CONTEXT, purpose: "cw.test.other" };

    expect(() => openEnvelope(KEY, sealed(), wrong)).toThrow(SealOpenError);
  });

  it.each(["org", "row", "column"])("refuses an envelope when the %s field changes", (name) => {
    const wrong: SealContext = {
      purpose: CONTEXT.purpose,
      fields: { ...CONTEXT.fields, [name]: "other" },
    };

    expect(() => openEnvelope(KEY, sealed(), wrong)).toThrow(SealOpenError);
  });

  it("refuses an envelope when a field is renamed, added or removed", () => {
    const { org, ...withoutOrg } = CONTEXT.fields;
    const renamed: SealContext = {
      purpose: CONTEXT.purpose,
      fields: { ...withoutOrg, tenant: org ?? "x" },
    };
    const added: SealContext = {
      purpose: CONTEXT.purpose,
      fields: { ...CONTEXT.fields, extra: "x" },
    };
    const removed: SealContext = { purpose: CONTEXT.purpose, fields: withoutOrg };

    for (const wrong of [renamed, added, removed]) {
      expect(() => openEnvelope(KEY, sealed(), wrong)).toThrow(SealOpenError);
    }
  });

  it("refuses a case-changed field value", () => {
    const wrong: SealContext = {
      purpose: CONTEXT.purpose,
      fields: { ...CONTEXT.fields, org: "ORG-1" },
    };

    expect(() => openEnvelope(KEY, sealed(), wrong)).toThrow(SealOpenError);
  });

  // Each pair is two DIFFERENT contexts whose naive concatenation (or delimiter-joining) would be identical.
  const COLLIDING_PAIRS: readonly (readonly [string, SealContext, SealContext])[] = [
    [
      "values that split a string differently",
      { purpose: "p", fields: { a: "ab", b: "c" } },
      { purpose: "p", fields: { a: "a", b: "bc" } },
    ],
    [
      "a name that ends where a value begins",
      { purpose: "p", fields: { ab: "c" } },
      { purpose: "p", fields: { a: "bc" } },
    ],
    [
      "a purpose that ends where a field name begins",
      { purpose: "ab", fields: { c: "x" } },
      { purpose: "a", fields: { bc: "x" } },
    ],
    [
      "two fields versus one field holding a delimiter",
      { purpose: "p", fields: { a: "1", b: "2" } },
      { purpose: "p", fields: { a: "1,b=2" } },
    ],
    [
      "two fields versus one value that looks like a length prefix",
      { purpose: "p", fields: { a: "x", b: "y" } },
      { purpose: "p", fields: { a: "x\u0000\u0000\u0000\u0001b\u0000\u0000\u0000\u0001y" } },
    ],
    [
      "a purpose that contains a field-looking suffix",
      { purpose: "p", fields: { a: "y" } },
      { purpose: "p:a", fields: { a: "y" } },
    ],
  ];

  it.each(COLLIDING_PAIRS)("keeps contexts apart: %s", (_label, left, right) => {
    const envelope = sealEnvelope(KEY, PLAINTEXT, left);

    expect(
      encodeSealAad(SEAL_ENVELOPE_VERSION, left).equals(
        encodeSealAad(SEAL_ENVELOPE_VERSION, right),
      ),
    ).toBe(false);
    expect(() => openEnvelope(KEY, envelope, right)).toThrow(SealOpenError);
    expect(openEnvelope(KEY, envelope, left).equals(PLAINTEXT)).toBe(true);
  });

  // "Same context" here is judged by the module's own canonicalizer, so the exact count below (not only the map
  // consistency) is what proves nothing collapsed: 270 distinct contexts must give 270 distinct encodings.
  it("encodes every distinct context in a small grammar to distinct bytes (injective), and each context to one encoding", () => {
    const purposes = ["p", "pp", "p:q"];
    const names = ["a", "b", "ab"];
    const values = ["x", "y", "xy", "x\u0000y", "\u0000\u0000\u0000\u0001a"];
    const contexts: SealContext[] = [];
    for (const purpose of purposes) {
      for (const first of names) {
        for (const firstValue of values) {
          contexts.push({ purpose, fields: { [first]: firstValue } });
          for (const second of names) {
            if (second === first) continue;
            for (const secondValue of values) {
              contexts.push({ purpose, fields: { [first]: firstValue, [second]: secondValue } });
            }
          }
        }
      }
    }
    const encodingToContext = new Map<string, string>();
    const contextToEncoding = new Map<string, string>();

    for (const context of contexts) {
      const canonical = JSON.stringify(canonicalizeSealContext(context));
      const encoding = encodeSealAad(SEAL_ENVELOPE_VERSION, context).toString("hex");
      expect(encodingToContext.get(encoding) ?? canonical).toBe(canonical);
      expect(contextToEncoding.get(canonical) ?? encoding).toBe(encoding);
      encodingToContext.set(encoding, canonical);
      contextToEncoding.set(canonical, encoding);
    }

    expect(encodingToContext.size).toBe(contextToEncoding.size);
    // 3 purposes × (3 names × 5 values one-field contexts + 3 unordered name pairs × 5 × 5 values) = 270.
    expect(encodingToContext.size).toBe(270);
  });

  it("puts the version byte first in the AAD, so a different version never shares one", () => {
    const first = encodeSealAad(0x80, CONTEXT);
    const second = encodeSealAad(0x81, CONTEXT);

    expect(first[0]).toBe(0x80);
    expect(second[0]).toBe(0x81);
    expect(first.equals(second)).toBe(false);
  });
});

describe("tamper and truncation detection", () => {
  const envelope = sealed();
  const ciphertextStart = 1 + NONCE_BYTES;
  const tagStart = envelope.byteLength - TAG_BYTES;

  it("refuses a changed version byte", () => {
    expect(() => openEnvelope(KEY, flipByteAt(envelope, 0), CONTEXT)).toThrow(SealOpenError);
  });

  it("refuses a changed byte anywhere in the nonce", () => {
    for (let i = 1; i < ciphertextStart; i += 1) {
      expect(() => openEnvelope(KEY, flipByteAt(envelope, i), CONTEXT)).toThrow(SealOpenError);
    }
  });

  it("refuses a changed byte anywhere in the ciphertext", () => {
    for (let i = ciphertextStart; i < tagStart; i += 1) {
      expect(() => openEnvelope(KEY, flipByteAt(envelope, i), CONTEXT)).toThrow(SealOpenError);
    }
  });

  it("refuses a changed byte anywhere in the tag", () => {
    for (let i = tagStart; i < envelope.byteLength; i += 1) {
      expect(() => openEnvelope(KEY, flipByteAt(envelope, i), CONTEXT)).toThrow(SealOpenError);
    }
  });

  it("refuses every truncation of the envelope, down to nothing", () => {
    for (let length = 0; length < envelope.byteLength; length += 1) {
      expect(() => openEnvelope(KEY, envelope.subarray(0, length), CONTEXT)).toThrow(SealOpenError);
    }
  });

  it.each([4, 8, 12, 15])("refuses a tag cut short to %i bytes", (kept) => {
    const cut = envelope.subarray(0, envelope.byteLength - (TAG_BYTES - kept));

    expect(() => openEnvelope(KEY, cut, CONTEXT)).toThrow(SealOpenError);
  });

  // The tag length itself is pinned by option, and that is asserted against the real createDecipheriv/createCipheriv
  // calls in seal-envelope-known-answer.test.ts. This case shows the other half: a short-tag GCM envelope never opens.
  it("refuses an envelope whose real GCM tag is only 4 bytes (a valid GCM message that node accepts when the tag length is not pinned)", () => {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", KEY, nonce, { authTagLength: 4 });
    cipher.setAAD(encodeSealAad(SEAL_ENVELOPE_VERSION, CONTEXT));
    const ciphertext = Buffer.concat([cipher.update(Buffer.alloc(32, 0x41)), cipher.final()]);
    const shortTagEnvelope = Buffer.concat([
      Buffer.from([SEAL_ENVELOPE_VERSION]),
      nonce,
      ciphertext,
      cipher.getAuthTag(),
    ]);

    expect(shortTagEnvelope.byteLength).toBeGreaterThanOrEqual(1 + NONCE_BYTES + TAG_BYTES);
    expect(() => openEnvelope(KEY, shortTagEnvelope, CONTEXT)).toThrow(SealOpenError);
  });

  it("refuses an envelope with bytes appended or prepended", () => {
    expect(() => openEnvelope(KEY, Buffer.concat([envelope, Buffer.from([0])]), CONTEXT)).toThrow(
      SealOpenError,
    );
    expect(() => openEnvelope(KEY, Buffer.concat([Buffer.from([0]), envelope]), CONTEXT)).toThrow(
      SealOpenError,
    );
  });

  it.each([0x00, 0x01, 0x02, 0x03, 0x7f, 0x81, 0xff])(
    "refuses version byte %i even when the envelope is genuinely authenticated under that version",
    (version) => {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv("aes-256-gcm", KEY, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(encodeSealAad(version, CONTEXT));
      const ciphertext = Buffer.concat([cipher.update(PLAINTEXT), cipher.final()]);
      const foreign = Buffer.concat([
        Buffer.from([version]),
        nonce,
        ciphertext,
        cipher.getAuthTag(),
      ]);

      expect(() => openEnvelope(KEY, foreign, CONTEXT)).toThrow(SealOpenError);
    },
  );

  it("refuses the wrong key, including one that differs by a single bit", () => {
    const nearKey = Buffer.from(KEY);
    nearKey[31] = (nearKey[31] ?? 0) ^ 0x01;

    expect(() => openEnvelope(OTHER_KEY, envelope, CONTEXT)).toThrow(SealOpenError);
    expect(() => openEnvelope(nearKey, envelope, CONTEXT)).toThrow(SealOpenError);
  });
});

describe("key, argument and context refusal", () => {
  it.each([0, 1, 16, 24, 31, 33, 64])("refuses a %i-byte key, on seal and on open", (length) => {
    const key = Buffer.alloc(length, 0x33);

    expect(() => sealEnvelope(key, PLAINTEXT, CONTEXT)).toThrow(SealUsageError);
    expect(() => openEnvelope(key, sealed(), CONTEXT)).toThrow(SealUsageError);
  });

  it.each([
    ["a string", "k".repeat(32)],
    ["null", null],
    ["undefined", undefined],
    ["a plain array of 32 numbers", Array.from({ length: 32 }, () => 1)],
  ])("refuses %s as a key", (_label, key) => {
    expect(() => sealEnvelope(asBytes(key), PLAINTEXT, CONTEXT)).toThrow(SealUsageError);
    expect(() => openEnvelope(asBytes(key), sealed(), CONTEXT)).toThrow(SealUsageError);
  });

  it("refuses a plaintext or an envelope that is not bytes", () => {
    expect(() => sealEnvelope(KEY, asBytes("text"), CONTEXT)).toThrow(SealUsageError);
    expect(() => openEnvelope(KEY, asBytes("text"), CONTEXT)).toThrow(SealUsageError);
  });

  const BAD_CONTEXTS: readonly (readonly [string, unknown])[] = [
    ["no context", undefined],
    ["a null context", null],
    ["an empty object", {}],
    ["an empty purpose", { purpose: "", fields: { a: "b" } }],
    ["a missing purpose", { fields: { a: "b" } }],
    ["a non-string purpose", { purpose: 7, fields: { a: "b" } }],
    ["a purpose with a space", { purpose: "a b", fields: { a: "b" } }],
    ["a purpose over 128 characters", { purpose: "p".repeat(129), fields: { a: "b" } }],
    ["no fields", { purpose: "p", fields: {} }],
    ["missing fields", { purpose: "p" }],
    ["fields as an array", { purpose: "p", fields: ["a", "b"] }],
    ["an empty field value", { purpose: "p", fields: { a: "" } }],
    ["a non-string field value", { purpose: "p", fields: { a: 5 } }],
    ["an undefined field value", { purpose: "p", fields: { a: undefined } }],
    ["a field name starting with a digit", { purpose: "p", fields: { "1a": "b" } }],
    ["a field name with a space", { purpose: "p", fields: { "a b": "b" } }],
    ["an empty field name", { purpose: "p", fields: { "": "b" } }],
    [
      "seventeen fields",
      {
        purpose: "p",
        fields: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`f${i}`, "v"])),
      },
    ],
    ["a value over 1024 bytes", { purpose: "p", fields: { a: "v".repeat(1025) } }],
    [
      "a value over 1024 bytes once UTF-8 encoded",
      { purpose: "p", fields: { a: "é".repeat(513) } },
    ],
    ["a lone high surrogate", { purpose: "p", fields: { a: "x\uD800y" } }],
    ["a lone low surrogate", { purpose: "p", fields: { a: "x\uDC00y" } }],
  ];

  it.each(BAD_CONTEXTS)("refuses %s, on seal and on open", (_label, context) => {
    expect(() => sealEnvelope(KEY, PLAINTEXT, asContext(context))).toThrow(SealUsageError);
    expect(() => openEnvelope(KEY, sealed(), asContext(context))).toThrow(SealUsageError);
  });

  it("raises a usage error before it looks at the envelope, so a bad context never depends on stored bytes", () => {
    const garbage = Buffer.from("not an envelope");

    expect(() => openEnvelope(KEY, garbage, asContext({}))).toThrow(SealUsageError);
    expect(() => openEnvelope(Buffer.alloc(5), garbage, CONTEXT)).toThrow(SealUsageError);
    expect(() => openEnvelope(KEY, garbage, CONTEXT)).toThrow(SealOpenError);
  });

  it("accepts the documented limits: 16 fields, a 1024-byte value, a 128-character purpose", () => {
    const context: SealContext = {
      purpose: "p".repeat(128),
      fields: {
        ...Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`f${i}`, "v"])),
        big: "v".repeat(1024),
      },
    };

    const envelope = sealEnvelope(KEY, PLAINTEXT, context);

    expect(openEnvelope(KEY, envelope, context).equals(PLAINTEXT)).toBe(true);
  });
});

describe("one opaque failure", () => {
  const envelope = sealed();
  const failures: readonly (readonly [string, () => unknown])[] = [
    ["wrong key", () => openEnvelope(OTHER_KEY, envelope, CONTEXT)],
    ["wrong context", () => openEnvelope(KEY, envelope, { ...CONTEXT, purpose: "cw.test.other" })],
    ["tampered ciphertext", () => openEnvelope(KEY, flipByteAt(envelope, 14), CONTEXT)],
    [
      "tampered tag",
      () => openEnvelope(KEY, flipByteAt(envelope, envelope.byteLength - 1), CONTEXT),
    ],
    ["tampered nonce", () => openEnvelope(KEY, flipByteAt(envelope, 2), CONTEXT)],
    ["tampered version", () => openEnvelope(KEY, flipByteAt(envelope, 0), CONTEXT)],
    ["truncated envelope", () => openEnvelope(KEY, envelope.subarray(0, 20), CONTEXT)],
    ["empty envelope", () => openEnvelope(KEY, Buffer.alloc(0), CONTEXT)],
  ];

  it("throws the same error type, name and message for every failure, with no cause", () => {
    const errors = failures.map(([, run]) => captured(run));

    for (const error of errors) {
      expect(error).toBeInstanceOf(SealOpenError);
      expect(error.name).toBe("SealOpenError");
      expect(error.cause).toBeUndefined();
    }
    expect(new Set(errors.map((error) => error.message)).size).toBe(1);
  });

  it("puts no plaintext, key or context value in any error it raises", () => {
    const canaryPlaintext = "CANARY-PLAINTEXT-7f3a91";
    const canaryOrg = "CANARY-ORG-5be2c4";
    const canaryKey = Buffer.alloc(32, 0x5a);
    const context: SealContext = { purpose: "cw.test.seal", fields: { org: canaryOrg } };
    const canaryEnvelope = sealEnvelope(canaryKey, Buffer.from(canaryPlaintext), context);
    const errors = [
      captured(() => openEnvelope(OTHER_KEY, canaryEnvelope, context)),
      captured(() =>
        openEnvelope(canaryKey, canaryEnvelope, { ...context, fields: { org: "another" } }),
      ),
      captured(() => openEnvelope(canaryKey, flipByteAt(canaryEnvelope, 20), context)),
      captured(() => openEnvelope(canaryKey, canaryEnvelope.subarray(0, 10), context)),
      captured(() =>
        sealEnvelope(canaryKey.subarray(0, 31), Buffer.from(canaryPlaintext), context),
      ),
      captured(() =>
        sealEnvelope(canaryKey, Buffer.from(canaryPlaintext), {
          purpose: "p",
          fields: { org: "" },
        }),
      ),
      captured(() =>
        sealEnvelope(canaryKey, Buffer.from(canaryPlaintext), {
          purpose: "p",
          fields: { [`${canaryOrg} bad`]: "v" },
        }),
      ),
    ];
    const text = errors
      .map((error) => `${error.name} ${error.message} ${error.stack ?? ""}`)
      .join("\n");

    for (const secret of [
      canaryPlaintext,
      canaryOrg,
      canaryKey.toString("hex"),
      canaryKey.toString("base64"),
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe("byte inputs", () => {
  it("accepts a key that is a 32-byte view into a larger buffer (non-zero byteOffset)", () => {
    const backing = randomBytes(64);
    const view = backing.subarray(8, 40);
    const copy = Buffer.from(view);

    const envelope = sealEnvelope(view, PLAINTEXT, CONTEXT);

    expect(openEnvelope(copy, envelope, CONTEXT).equals(PLAINTEXT)).toBe(true);
  });

  it("accepts plain Uint8Arrays (not Buffers) for key, plaintext and envelope", () => {
    const envelope = sealEnvelope(new Uint8Array(KEY), new Uint8Array(PLAINTEXT), CONTEXT);

    expect(
      openEnvelope(new Uint8Array(KEY), new Uint8Array(envelope), CONTEXT).equals(PLAINTEXT),
    ).toBe(true);
  });

  it.each([
    ["a KeyObject", () => createSecretKey(Buffer.alloc(32, 1))],
    ["a Uint16Array of 32 bytes", () => new Uint16Array(16)],
    ["a Float32Array of 32 bytes", () => new Float32Array(8)],
    ["a DataView of 32 bytes", () => new DataView(new ArrayBuffer(32))],
    ["a plain ArrayBuffer of 32 bytes", () => new ArrayBuffer(32)],
  ])("refuses %s as a key", (_label, make) => {
    expect(() => sealEnvelope(asBytes(make()), PLAINTEXT, CONTEXT)).toThrow(SealUsageError);
    expect(() => openEnvelope(asBytes(make()), sealed(), CONTEXT)).toThrow(SealUsageError);
  });

  it("does not modify the envelope it opens", () => {
    const envelope = sealed();
    const before = Buffer.from(envelope);

    openEnvelope(KEY, envelope, CONTEXT);
    expect(() => openEnvelope(OTHER_KEY, envelope, CONTEXT)).toThrow(SealOpenError);

    expect(envelope.equals(before)).toBe(true);
  });

  it("returns plaintext that owns its ArrayBuffer instead of a slice of node's shared pool", () => {
    for (const plaintext of [Buffer.alloc(0), PLAINTEXT, Buffer.alloc(3000, 7)]) {
      const opened = openEnvelope(KEY, sealEnvelope(KEY, plaintext, CONTEXT), CONTEXT);

      expect(opened.byteOffset).toBe(0);
      expect(opened.buffer.byteLength).toBe(opened.byteLength);
    }
  });
});

describe("context shapes that must not be silently reinterpreted", () => {
  const sealUnder = (context: unknown) => sealEnvelope(KEY, PLAINTEXT, asContext(context));

  it("refuses an inherited purpose or inherited fields", () => {
    const inheritedContext = Object.create({ purpose: "cw.test.seal", fields: { a: "b" } });
    const inheritedFields = { purpose: "cw.test.seal", fields: Object.create({ a: "b" }) };

    expect(() => sealUnder(inheritedContext)).toThrow(SealUsageError);
    expect(() => sealUnder(inheritedFields)).toThrow(SealUsageError);
  });

  it("refuses a fields object that is a class instance, has a symbol key, or has a non-enumerable property", () => {
    class Fields {
      org = "org-1";
    }
    const withSymbol = { a: "b", [Symbol("hidden")]: "c" };
    const withHidden = { a: "b" };
    Object.defineProperty(withHidden, "secretField", { value: "c", enumerable: false });

    for (const fields of [new Fields(), withSymbol, withHidden]) {
      expect(() => sealUnder({ purpose: "cw.test.seal", fields })).toThrow(SealUsageError);
    }
  });

  it("treats `constructor` as an ordinary field name and refuses `__proto__`", () => {
    const ordinary: SealContext = { purpose: "cw.test.seal", fields: { constructor: "x" } };
    const hostile = JSON.parse('{"purpose":"cw.test.seal","fields":{"__proto__":"x","a":"b"}}');

    const envelope = sealEnvelope(KEY, PLAINTEXT, ordinary);

    expect(openEnvelope(KEY, envelope, ordinary).equals(PLAINTEXT)).toBe(true);
    expect(() =>
      openEnvelope(KEY, envelope, { ...ordinary, fields: { constructor: "y" } }),
    ).toThrow(SealOpenError);
    expect(() => sealUnder(hostile)).toThrow(SealUsageError);
  });

  it("binds values byte for byte: NFC and NFD forms of the same text are different contexts", () => {
    const nfc: SealContext = { purpose: "cw.test.seal", fields: { name: "caf\u00e9" } };
    const nfd: SealContext = { purpose: "cw.test.seal", fields: { name: "cafe\u0301" } };

    const envelope = sealEnvelope(KEY, PLAINTEXT, nfc);

    expect(() => openEnvelope(KEY, envelope, nfd)).toThrow(SealOpenError);
  });

  it("treats field names as case-sensitive", () => {
    const lower: SealContext = { purpose: "cw.test.seal", fields: { org: "org-1" } };
    const upper: SealContext = { purpose: "cw.test.seal", fields: { Org: "org-1" } };

    expect(() => openEnvelope(KEY, sealEnvelope(KEY, PLAINTEXT, lower), upper)).toThrow(
      SealOpenError,
    );
  });

  it("will not open an envelope copied between two rows of the same purpose", () => {
    const rowOne: SealContext = { purpose: "cw.test.seal", fields: { org: "org-1", row: "row-1" } };
    const rowTwo: SealContext = { purpose: "cw.test.seal", fields: { org: "org-1", row: "row-2" } };
    const first = sealEnvelope(KEY, Buffer.from("first"), rowOne);
    const second = sealEnvelope(KEY, Buffer.from("second"), rowTwo);

    expect(() => openEnvelope(KEY, first, rowTwo)).toThrow(SealOpenError);
    expect(() => openEnvelope(KEY, second, rowOne)).toThrow(SealOpenError);
    expect(openEnvelope(KEY, first, rowOne).toString()).toBe("first");
    expect(openEnvelope(KEY, second, rowTwo).toString()).toBe("second");
  });
});

describe("surface", () => {
  it("exports only seal, open, the version constant and the opaque error: no algorithm, nonce or tag parameter", () => {
    expect(Object.keys(sealModule).sort()).toEqual([
      "SEAL_ENVELOPE_VERSION",
      "SealOpenError",
      "openEnvelope",
      "sealEnvelope",
    ]);
    expect(sealEnvelope.length).toBe(3);
    expect(openEnvelope.length).toBe(3);
  });
});
