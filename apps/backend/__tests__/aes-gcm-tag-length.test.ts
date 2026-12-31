/**
 * CW-VM-01 follow-up — every AES-GCM decrypt that reads its tag from stored or transmitted data enforces a 16-byte tag.
 *
 * Node's `createDecipheriv("aes-256-gcm", …)` accepts a 4-, 8-, 12- or 15-byte tag unless it is told `authTagLength: 16`,
 * and checks only that prefix of the real tag: anyone who can write the row can forge a ciphertext against a 32-bit tag.
 * The 13 call sites below carried no length check of their own. Each one is sealed by the module's real cipher, must still
 * open it, and must refuse the SAME ciphertext once its tag is cut to a prefix of itself (which the real tag would pass
 * without the option). Synthetic data only; a refusal must carry no plaintext.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createWebhookPayloadCipher } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import { createHearthnoteCiphers } from "../src/modules/08-encounters/hearthnote-crypto";
import { createWebhookBodyCipher } from "../src/modules/12-dosespot/webhooks/body-crypto";
import {
  BereavementCipherBlobError,
  createBereavementCipher,
} from "../src/modules/16-bereavement/bereavement-crypto";
import { createCandidateValueCipher } from "../src/modules/22-documents/extraction/candidate-value-cipher";
import { createClaimMdEvidenceCipher } from "../src/modules/23-billing-medicare/claimmd-evidence/cipher";
import { createPsrFileStore } from "../src/modules/26-cap/psr/psr-file-store";
import { createInboundCipher } from "../src/modules/29-external-interfaces/inbound/inbound-crypto";
import { createOutboundPayloadCipher } from "../src/modules/29-external-interfaces/outbound/dispatch-crypto";
import { createCahpsPhiCipher } from "../src/modules/30-quality/cahps/phi-cipher";
import {
  createPortalPhiCipher,
  createPortalRoomCipher,
} from "../src/modules/31-portal/portal-crypto";
import { createAiPayloadCipher } from "../src/modules/32-ai-platform/invocation/payload-cipher";

const ORG = "11111111-1111-4111-8111-111111111111";
const PLAINTEXT = "synthetic-canary-patient-note-0042";
const DEK = randomBytes(32);

/** The truncations Node accepts for GCM without `authTagLength` (a valid prefix of the real tag). */
const SHORT_TAG_BYTES = [4, 8, 12, 15] as const;

const keys = {
  async dekForOrg() {
    return { version: "k1", key: DEK };
  },
  async dekForOrgVersion() {
    return { version: "k1", key: DEK };
  },
};

interface Site {
  /** Where the real tag sits in the `.`-separated envelope; ignored when `truncate` is given. */
  readonly tagIndex?: number;
  /** Seals {@link PLAINTEXT} (or an empty string, see `truncate`) with the module's real cipher. */
  readonly seal: () => Promise<string>;
  readonly open: (envelope: string) => Promise<unknown>;
  /** For an envelope whose tag is positional rather than dot-separated. */
  readonly truncate?: (envelope: string, tagBytes: number) => string;
  /** The module's own typed refusal, when it has one. */
  readonly refusal?: new (
    ...args: never[]
  ) => Error;
}

/** `envelope` with its tag cut to the first `tagBytes` bytes of itself. */
function withShortTag(site: Site, envelope: string, tagBytes: number): string {
  if (site.truncate) return site.truncate(envelope, tagBytes);
  const parts = envelope.split(".");
  const index = site.tagIndex ?? 3;
  const tag = Buffer.from(parts[index] as string, "base64url");
  expect(tag.byteLength).toBe(16);
  parts[index] = tag.subarray(0, tagBytes).toString("base64url");
  return parts.join(".");
}

const psrObjects = new Map<string, Uint8Array>();
const psrStore = createPsrFileStore({
  keys,
  objects: {
    async putObject({ objectKey, bytes }) {
      psrObjects.set(objectKey, bytes);
    },
    async getObject({ objectKey }) {
      return psrObjects.get(objectKey) as Uint8Array;
    },
  },
});

const psrRingStore = createPsrFileStore({
  keys,
  scheme: "ring",
  objects: {
    async putObject({ objectKey, bytes }) {
      psrObjects.set(objectKey, bytes);
    },
    async getObject({ objectKey }) {
      return psrObjects.get(objectKey) as Uint8Array;
    },
  },
});

const hearthnote = createHearthnoteCiphers(keys);
const bereavement = createBereavementCipher(keys);
const aiPayload = createAiPayloadCipher(keys);
const webhookPayload = createWebhookPayloadCipher(randomBytes(32), "synthetic-key-1", {
  vendor: "synthetic",
});
const webhookPayloadBound = createWebhookPayloadCipher(randomBytes(32), "synthetic-key-2", {
  vendor: "synthetic",
  scheme: "bound",
});
const evidence = createClaimMdEvidenceCipher(keys);
const evidenceInput = {
  evidenceId: "22222222-2222-4222-8222-222222222222",
  organizationId: ORG,
  providerEntityId: "33333333-3333-4333-8333-333333333333",
  attemptKey: "attempt-synthetic",
};

const WEBHOOK_ROW = "33333333-3333-4333-8333-333333333333";

/** Bytes before the AI payload's tag: format, version length, the version label, the 12-byte nonce. */
const aiHeaderBytes = (envelope: Buffer): number => 2 + (envelope[1] as number) + 12;

const SITES: Record<string, Site> = {
  "08-encounters hearthnote free text": {
    seal: () => hearthnote.freeText.seal(ORG, PLAINTEXT),
    open: (e) => hearthnote.freeText.open(ORG, e),
  },
  "12-dosespot webhook body": {
    tagIndex: 2,
    seal: async () => {
      const { cipher } = await createWebhookBodyCipher(keys).encrypt(ORG, WEBHOOK_ROW, PLAINTEXT);
      return cipher;
    },
    open: (e) => createWebhookBodyCipher(keys).decrypt(ORG, WEBHOOK_ROW, e, "k1"),
  },
  "16-bereavement": {
    seal: () => bereavement.encrypt(ORG, "bereaved_contact.email", PLAINTEXT),
    open: (e) => bereavement.decrypt(ORG, "bereaved_contact.email", e),
    refusal: BereavementCipherBlobError,
  },
  "22-documents candidate value": {
    seal: () => createCandidateValueCipher(keys).encrypt(ORG, PLAINTEXT),
    open: (e) => createCandidateValueCipher(keys).decrypt(ORG, e),
  },
  "23-billing-medicare claimmd evidence": {
    seal: () => evidence.seal({ ...evidenceInput, tin: PLAINTEXT }),
    open: (sealed) => evidence.open({ ...evidenceInput, sealed }),
  },
  "26-cap psr file store": {
    seal: async () => {
      await psrStore.put(ORG, "psr/synthetic.bin", Buffer.from(PLAINTEXT, "utf8"));
      return Buffer.from(psrObjects.get("psr/synthetic.bin") as Uint8Array).toString("utf8");
    },
    open: async (envelope) => {
      psrObjects.set("psr/synthetic.bin", Buffer.from(envelope, "utf8"));
      return Buffer.from(await psrStore.get(ORG, "psr/synthetic.bin")).toString("utf8");
    },
  },
  "26-cap psr file store (ring v2)": {
    // `v2.<b64url version>.<b64url envelope>`: an empty file leaves the tag as the last 16 bytes of the shared seal envelope.
    seal: async () => {
      await psrRingStore.put(ORG, "psr/synthetic-ring.bin", Buffer.alloc(0));
      return Buffer.from(psrObjects.get("psr/synthetic-ring.bin") as Uint8Array).toString("utf8");
    },
    open: async (envelope) => {
      psrObjects.set("psr/synthetic-ring.bin", Buffer.from(envelope, "utf8"));
      return Buffer.from(await psrRingStore.get(ORG, "psr/synthetic-ring.bin")).toString("utf8");
    },
    truncate: (e, tagBytes) => {
      const [prefix, version, body] = e.split(".");
      const envelope = Buffer.from(body as string, "base64url");
      return [
        prefix,
        version,
        envelope.subarray(0, envelope.byteLength - 16 + tagBytes).toString("base64url"),
      ].join(".");
    },
  },
  "29-external-interfaces inbound": {
    seal: () => createInboundCipher(keys).encrypt(ORG, "hl7_message_inbound.payload", PLAINTEXT),
    open: (e) => createInboundCipher(keys).decrypt(ORG, "hl7_message_inbound.payload", e),
  },
  "29-external-interfaces outbound dispatch": {
    seal: () => createOutboundPayloadCipher(keys).encrypt(ORG, "payload", PLAINTEXT),
    open: (e) => createOutboundPayloadCipher(keys).decrypt(ORG, "payload", e),
  },
  "30-quality cahps": {
    seal: async () =>
      (await createCahpsPhiCipher(keys).encrypt(ORG, "cahps_export_job.file_cipher", PLAINTEXT))
        .envelope,
    open: (e) => createCahpsPhiCipher(keys).decrypt(ORG, "cahps_export_job.file_cipher", e),
  },
  "31-portal room (telehealth)": {
    seal: () => createPortalRoomCipher(keys).encrypt(ORG, "vendor_room_url", PLAINTEXT),
    open: (e) => createPortalRoomCipher(keys).decrypt(ORG, "vendor_room_url", e),
  },
  "31-portal PHI columns": {
    seal: async () =>
      (await createPortalPhiCipher(keys).encrypt(ORG, "portal_account.email_cipher", PLAINTEXT))
        .envelope,
    open: (e) => createPortalPhiCipher(keys).decrypt(ORG, "portal_account.email_cipher", e),
  },
  "32-ai-platform invocation payload": {
    // The tag is a fixed 16-byte slice after the nonce, so a short tag only reaches the decipher when the envelope ends
    // early. An empty plaintext (no ciphertext after the tag) is the one shape that does.
    seal: async () =>
      (await aiPayload.encrypt(ORG, "", "ai_invocation.prompt_payload_cipher")).toString(
        "base64url",
      ),
    open: (e) =>
      aiPayload.decrypt(ORG, Buffer.from(e, "base64url"), "ai_invocation.prompt_payload_cipher"),
    truncate: (e, tagBytes) => {
      const envelope = Buffer.from(e, "base64url");
      expect(envelope.byteLength).toBe(aiHeaderBytes(envelope) + 16);
      return envelope.subarray(0, aiHeaderBytes(envelope) + tagBytes).toString("base64url");
    },
  },
  "packages/shared webhook payload": {
    tagIndex: 2,
    seal: async () => webhookPayload.encrypt(PLAINTEXT, "synthetic-event").ciphertext,
    open: async (e) => webhookPayload.decrypt(e, "synthetic-event"),
  },
  "packages/shared webhook payload (bound v2)": {
    // `v2.` + base64url(version ‖ nonce ‖ ciphertext ‖ tag): an empty plaintext leaves the tag as the last 16 bytes.
    seal: async () => webhookPayloadBound.encrypt("", "synthetic-event").ciphertext,
    open: async (e) => webhookPayloadBound.decrypt(e, "synthetic-event"),
    truncate: (e, tagBytes) => {
      const envelope = Buffer.from(e.slice(3), "base64url");
      return `v2.${envelope.subarray(0, envelope.byteLength - 16 + tagBytes).toString("base64url")}`;
    },
  },
};

describe("AES-GCM decrypt sites enforce a 16-byte auth tag (CW-VM-01)", () => {
  it("control: Node alone accepts a truncated GCM tag unless authTagLength is set", () => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", DEK, nonce);
    const ct = Buffer.concat([cipher.update(PLAINTEXT, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag().subarray(0, 12);

    const lax = createDecipheriv("aes-256-gcm", DEK, nonce);
    lax.setAuthTag(tag);
    expect(Buffer.concat([lax.update(ct), lax.final()]).toString("utf8")).toBe(PLAINTEXT);

    const strict = createDecipheriv("aes-256-gcm", DEK, nonce, { authTagLength: 16 });
    expect(() => strict.setAuthTag(tag)).toThrow();
  });

  it("covers the 13 flagged sites", () => {
    // 12 files; the portal file holds two sites (the room cipher and the PHI-column cipher).
    // Includes the shared-envelope variants of the webhook payload (bound v2) and the PS&R store (ring v2).
    expect(Object.keys(SITES)).toHaveLength(15);
  });

  describe.each(Object.entries(SITES))("%s", (_name, site) => {
    it("still opens the module's own ciphertext", async () => {
      const envelope = await site.seal();
      const opened = await site.open(envelope);
      const text = Buffer.isBuffer(opened) ? opened.toString("utf8") : String(opened);
      // The AI payload seals an empty string to make its tag truncatable (it alone has a `truncate`); every other site seals the canary.
      expect(text).toBe(site.truncate ? "" : PLAINTEXT);
    });

    it.each(SHORT_TAG_BYTES)("refuses a %i-byte prefix of the real tag", async (tagBytes) => {
      const envelope = await site.seal();
      const short = withShortTag(site, envelope, tagBytes);
      expect(short).not.toBe(envelope);

      const failure = await site.open(short).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      if (site.refusal) expect(failure).toBeInstanceOf(site.refusal);
      // Fail closed and PHI-free: the refusal names no plaintext and no key material.
      expect(String((failure as Error).message)).not.toContain(PLAINTEXT);
      expect(String((failure as Error).message)).not.toContain(DEK.toString("hex"));
      expect(String((failure as Error).message)).not.toContain(DEK.toString("base64"));
    });
  });
});
