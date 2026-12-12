// The stored-webhook-payload cipher: the bound (v2) format ties a ciphertext to its key id, event id and vendor; the
// legacy (v1) format still opens. Keys, ids and payloads are synthetic.
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SealOpenError } from "../src/crypto/seal-envelope";
import {
  WEBHOOK_PAYLOAD_ACCEPT_V1_ENV,
  WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV,
  WebhookPayloadKeyError,
  createWebhookPayloadCipher,
  webhookAcceptV1FromEnv,
  webhookCipherOptionsFromEnv,
  webhookSealSchemeFromEnv,
} from "../src/crypto/webhook-payload-cipher";

const KEY = Buffer.alloc(32, 0x31);
const OTHER_KEY = Buffer.alloc(32, 0x32);
const PLAINTEXT = JSON.stringify({ id: "evt_synthetic_1", note: "synthetic payload" });
const EVENT = "evt_synthetic_1";

const bound = (keyId = "key-a", vendor = "vendor-a", key = KEY) =>
  createWebhookPayloadCipher(key, keyId, { vendor, scheme: "bound" });
const legacy = (keyId = "key-a", vendor = "vendor-a", key = KEY) =>
  createWebhookPayloadCipher(key, keyId, { vendor, scheme: "legacy" });

/** A row written by the release before this change: `v1.<iv>.<tag>.<body>` (built by hand, not by the code under test). */
function handWrittenLegacy(plaintext: string, key = KEY): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), body]
    .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
    .join(".");
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error("expected the call to throw");
}

describe("webhook payload cipher: bound scheme", () => {
  it("round-trips and stamps the key id", () => {
    const cipher = bound();
    const sealed = cipher.encrypt(PLAINTEXT, EVENT);
    expect(sealed.dekRef).toBe("key-a");
    expect(sealed.ciphertext.startsWith("v2.")).toBe(true);
    expect(sealed.ciphertext).not.toContain("synthetic");
    expect(cipher.decrypt(sealed.ciphertext, EVENT)).toBe(PLAINTEXT);
  });

  it("uses a fresh nonce per seal", () => {
    const cipher = bound();
    expect(cipher.encrypt(PLAINTEXT, EVENT).ciphertext).not.toBe(
      cipher.encrypt(PLAINTEXT, EVENT).ciphertext,
    );
  });

  it("refuses a ciphertext moved to another event id", () => {
    const stored = bound().encrypt(PLAINTEXT, EVENT).ciphertext;
    expect(thrownBy(() => bound().decrypt(stored, "evt_synthetic_2"))).toBeInstanceOf(
      SealOpenError,
    );
  });

  it("refuses a ciphertext moved to another vendor", () => {
    const stored = bound().encrypt(PLAINTEXT, EVENT).ciphertext;
    expect(thrownBy(() => bound("key-a", "vendor-b").decrypt(stored, EVENT))).toBeInstanceOf(
      SealOpenError,
    );
  });

  it("refuses a ciphertext moved to another key id, even under the same key bytes", () => {
    const stored = bound("key-a").encrypt(PLAINTEXT, EVENT).ciphertext;
    expect(thrownBy(() => bound("key-b").decrypt(stored, EVENT))).toBeInstanceOf(SealOpenError);
  });

  it("refuses the wrong key", () => {
    const stored = bound().encrypt(PLAINTEXT, EVENT).ciphertext;
    expect(
      thrownBy(() => bound("key-a", "vendor-a", OTHER_KEY).decrypt(stored, EVENT)),
    ).toBeInstanceOf(SealOpenError);
  });

  it("refuses every tampered or mismatched input with the same error and message", () => {
    const cipher = bound();
    const stored = cipher.encrypt(PLAINTEXT, EVENT).ciphertext;
    const envelope = Buffer.from(stored.slice(3), "base64url");
    const flip = (at: number) => {
      const copy = Buffer.from(envelope);
      copy[at] = (copy[at] ?? 0) ^ 0x01;
      return `v2.${copy.toString("base64url")}`;
    };
    const failures = [
      thrownBy(() => cipher.decrypt(flip(0), EVENT)), // version byte
      thrownBy(() => cipher.decrypt(flip(5), EVENT)), // nonce
      thrownBy(() => cipher.decrypt(flip(14), EVENT)), // ciphertext
      thrownBy(() => cipher.decrypt(flip(envelope.length - 1), EVENT)), // tag
      thrownBy(() => cipher.decrypt(`v2.${envelope.subarray(0, 10).toString("base64url")}`, EVENT)), // truncated
      thrownBy(() => cipher.decrypt("v2.", EVENT)), // empty
      thrownBy(() => cipher.decrypt(stored, "evt_other")), // wrong event
      thrownBy(() => bound("key-b").decrypt(stored, EVENT)), // wrong key id
    ];
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(SealOpenError);
      expect((failure as Error).message).toBe("sealed envelope could not be opened");
      expect((failure as Error).cause).toBeUndefined();
    }
  });

  it("does not let a v2 ciphertext be relabelled v1", () => {
    const stored = bound().encrypt(PLAINTEXT, EVENT).ciphertext;
    expect(() => bound().decrypt(`v1.${stored.slice(3)}`, EVENT)).toThrow();
  });

  it("refuses an empty event id at seal time instead of binding nothing", () => {
    expect(() => bound().encrypt(PLAINTEXT, "")).toThrow();
  });

  it("refuses an empty vendor or key id when the cipher is built", () => {
    expect(() => createWebhookPayloadCipher(KEY, "key-a", { vendor: "", scheme: "bound" })).toThrow(
      WebhookPayloadKeyError,
    );
    expect(() => createWebhookPayloadCipher(KEY, "", { vendor: "v", scheme: "bound" })).toThrow(
      WebhookPayloadKeyError,
    );
  });
});

describe("webhook payload cipher: legacy rows and the legacy scheme", () => {
  it("opens a row written by the previous release under either scheme, whatever event id the caller names", () => {
    const stored = handWrittenLegacy(PLAINTEXT);
    expect(legacy().decrypt(stored, EVENT)).toBe(PLAINTEXT);
    expect(bound().decrypt(stored, "evt_unrelated")).toBe(PLAINTEXT);
  });

  it("writes the previous release's exact format under the legacy scheme", () => {
    const sealed = legacy().encrypt(PLAINTEXT, EVENT);
    expect(sealed.ciphertext.split(".")).toHaveLength(4);
    expect(sealed.ciphertext.startsWith("v1.")).toBe(true);
    expect(sealed.dekRef).toBe("key-a");
    expect(legacy().decrypt(sealed.ciphertext, EVENT)).toBe(PLAINTEXT);
  });

  it("still refuses a legacy row under the wrong key or a damaged tag", () => {
    const stored = handWrittenLegacy(PLAINTEXT);
    expect(() => bound("key-a", "vendor-a", OTHER_KEY).decrypt(stored, EVENT)).toThrow();
    const [format, iv, tag, body] = stored.split(".");
    const badTag = Buffer.from(tag ?? "", "base64url");
    badTag[0] = (badTag[0] ?? 0) ^ 1;
    expect(() =>
      bound().decrypt([format, iv, badTag.toString("base64url"), body].join("."), EVENT),
    ).toThrow();
  });

  it("refuses a format it does not know", () => {
    expect(() => bound().decrypt("v9.a.b.c", EVENT)).toThrow(WebhookPayloadKeyError);
    expect(() => bound().decrypt("", EVENT)).toThrow(WebhookPayloadKeyError);
  });

  it("defaults to the legacy scheme when none is given", () => {
    const cipher = createWebhookPayloadCipher(KEY, "key-a", { vendor: "vendor-a" });
    expect(cipher.encrypt(PLAINTEXT, EVENT).ciphertext.startsWith("v1.")).toBe(true);
  });
});

describe("WEBHOOK_PAYLOAD_ACCEPT_V1", () => {
  const boundOnly = (
    vendor = "vendor-a",
    onV1Refused?: (e: { vendor: string; count: number }) => void,
  ) =>
    createWebhookPayloadCipher(KEY, "key-a", {
      vendor,
      scheme: "bound",
      acceptV1: false,
      ...(onV1Refused ? { onV1Refused } : {}),
    });

  it("is true by default and parses true and false in any case", () => {
    expect(webhookAcceptV1FromEnv({})).toBe(true);
    expect(webhookAcceptV1FromEnv({ [WEBHOOK_PAYLOAD_ACCEPT_V1_ENV]: " " })).toBe(true);
    expect(webhookAcceptV1FromEnv({ [WEBHOOK_PAYLOAD_ACCEPT_V1_ENV]: " TRUE " })).toBe(true);
    expect(webhookAcceptV1FromEnv({ [WEBHOOK_PAYLOAD_ACCEPT_V1_ENV]: "False" })).toBe(false);
  });

  it("refuses any other value without echoing it", () => {
    for (const bad of ["no", "0", "enabled", "yes-secret-typo"]) {
      const err = thrownBy(() =>
        webhookAcceptV1FromEnv({ [WEBHOOK_PAYLOAD_ACCEPT_V1_ENV]: bad }),
      ) as Error;
      expect(err).toBeInstanceOf(WebhookPayloadKeyError);
      expect(err.message).toContain(WEBHOOK_PAYLOAD_ACCEPT_V1_ENV);
      expect(err.message).not.toContain(bad);
    }
  });

  it("opens a v1 row when v1 is accepted (the default), under either scheme", () => {
    const stored = handWrittenLegacy(PLAINTEXT);
    expect(legacy().decrypt(stored, EVENT)).toBe(PLAINTEXT);
    expect(bound().decrypt(stored, EVENT)).toBe(PLAINTEXT);
    expect(
      createWebhookPayloadCipher(KEY, "key-a", { vendor: "vendor-a", acceptV1: true }).decrypt(
        stored,
        EVENT,
      ),
    ).toBe(PLAINTEXT);
  });

  it("refuses a v1 row with the one opaque error when v1 is not accepted", () => {
    const err = thrownBy(() => boundOnly().decrypt(handWrittenLegacy(PLAINTEXT), EVENT)) as Error;
    expect(err).toBeInstanceOf(SealOpenError);
    expect(err.message).toBe("sealed envelope could not be opened");
    expect(err.cause).toBeUndefined();
  });

  it("still opens a v2 row when v1 is not accepted", () => {
    const stored = bound().encrypt(PLAINTEXT, EVENT).ciphertext;
    expect(boundOnly().decrypt(stored, EVENT)).toBe(PLAINTEXT);
  });

  it("keeps the format error for text that is not a v1 row", () => {
    expect(() => boundOnly().decrypt("v9.a.b.c", EVENT)).toThrow(WebhookPayloadKeyError);
    expect(() => boundOnly().decrypt("", EVENT)).toThrow(WebhookPayloadKeyError);
  });

  it("reports each refusal with the vendor and a running count, never data", () => {
    const seen: Array<{ vendor: string; count: number }> = [];
    const cipher = boundOnly("vendor-b", (e) => seen.push(e));
    for (let i = 0; i < 2; i += 1) {
      expect(() => cipher.decrypt(handWrittenLegacy(PLAINTEXT), EVENT)).toThrow(SealOpenError);
    }
    expect(seen).toEqual([
      { vendor: "vendor-b", count: 1 },
      { vendor: "vendor-b", count: 2 },
    ]);
    expect(JSON.stringify(seen)).not.toContain("synthetic");
  });

  it("does not count a v2 row or an unrecognised format", () => {
    const seen: unknown[] = [];
    const cipher = boundOnly("vendor-a", (e) => seen.push(e));
    cipher.decrypt(bound().encrypt(PLAINTEXT, EVENT).ciphertext, EVENT);
    expect(() => cipher.decrypt("v9.a.b.c", EVENT)).toThrow();
    expect(seen).toEqual([]);
  });

  it("still refuses the v1 row when the report callback throws", () => {
    const cipher = boundOnly("vendor-a", () => {
      throw new Error("sink down");
    });
    expect(thrownBy(() => cipher.decrypt(handWrittenLegacy(PLAINTEXT), EVENT))).toBeInstanceOf(
      SealOpenError,
    );
  });

  it("refuses to build a cipher that writes v1 but would not read it", () => {
    expect(() =>
      createWebhookPayloadCipher(KEY, "key-a", {
        vendor: "vendor-a",
        scheme: "legacy",
        acceptV1: false,
      }),
    ).toThrow(WebhookPayloadKeyError);
    expect(() =>
      createWebhookPayloadCipher(KEY, "key-a", { vendor: "vendor-a", acceptV1: false }),
    ).toThrow(WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV);
  });

  it("builds the options both vendors share from one environment", () => {
    const env = {
      [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: "bound",
      [WEBHOOK_PAYLOAD_ACCEPT_V1_ENV]: "false",
    };
    expect(webhookCipherOptionsFromEnv(env, "vendor-a")).toMatchObject({
      vendor: "vendor-a",
      scheme: "bound",
      acceptV1: false,
    });
    expect(webhookCipherOptionsFromEnv({}, "vendor-a")).toMatchObject({
      scheme: "legacy",
      acceptV1: true,
    });
    // v1 refused while the scheme is still legacy: the cipher is not built
    const mismatched = webhookCipherOptionsFromEnv(
      { [WEBHOOK_PAYLOAD_ACCEPT_V1_ENV]: "false" },
      "vendor-a",
    );
    expect(() => createWebhookPayloadCipher(KEY, "key-a", mismatched)).toThrow(
      WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV,
    );
  });
});

describe("WEBHOOK_PAYLOAD_SEAL_SCHEME", () => {
  it("is legacy by default and parses both values", () => {
    expect(webhookSealSchemeFromEnv({})).toBe("legacy");
    expect(webhookSealSchemeFromEnv({ [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: " " })).toBe("legacy");
    expect(webhookSealSchemeFromEnv({ [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: "Legacy" })).toBe(
      "legacy",
    );
    expect(webhookSealSchemeFromEnv({ [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: " bound " })).toBe(
      "bound",
    );
  });

  it("refuses a typo without echoing it", () => {
    const err = thrownBy(() =>
      webhookSealSchemeFromEnv({ [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: "bund-secret-typo" }),
    ) as Error;
    expect(err.message).toContain(WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV);
    expect(err.message).not.toContain("bund-secret-typo");
  });
});
