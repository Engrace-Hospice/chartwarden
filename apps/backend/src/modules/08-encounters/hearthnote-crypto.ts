// apps/backend/src/modules/08-encounters/hearthnote-crypto.ts — the DEK envelopes over M8's two
// PHI-bearing text columns: `hearthnote_selection.free_text_cipher` (§3.6, #114) and
// `hearthnote_assembled_output.layer1_cipher` / `final_cipher` (§2.6, #122).
//
// Mirrors M39's `consent-crypto.ts` and M31's `portal-crypto.ts`, with one addition they do not need:
// this one DECRYPTS. The two of them seal a field nothing reads back; a clinical note that cannot be read
// back is the defect this file exists to fix, so `open` is part of the contract from the start.
//
// WHAT IS SEALED AND WHAT IS NOT. `selections` holds vocabulary CODES and their numeric slot params — a
// structured tree of identifiers, stored in the clear so the assembly engine, the Layer-3 gate and the
// eraser can all work with it. `free_text_cipher` holds only the clinician's verbatim prose, keyed by
// section. That split IS the §3.6 PHI-minimization rule: the codes are a controlled vocabulary, the prose
// is unbounded and is the part that must never sit readable at rest or enter `audit_event`.
//
// The AAD binds the ciphertext to (module, table, column, tenant), so a blob lifted from another column or
// another org fails to open rather than decrypting into the wrong chart. That is why there are TWO ciphers
// over one key rather than one cipher used twice: the selection tree's free text and the assembled
// narrative are different columns with different lifetimes (the eraser NULLs the first and shreds
// the second to its empty sentinel), and an envelope moved between them must fail rather than open. The DEK version travels in
// the envelope, and `open` resolves THAT version rather than the current one, so a key rotation leaves
// every historical note readable.
//
// TWO STORED FORMATS (all columns below), told apart by the stored text (a reader never tries one and falls back to the other):
//   v1.<dekVersion>.<nonce>.<tag>.<ct>   (base64url parts) the envelope above. What every row written before the `ring` scheme is, and what the
//                                        `legacy` scheme still writes, so the previous release can read it. Never contains `:`.
//   <dekVersion>:<base64>                the shared ring value (ADR-0117, packages/shared ring-value-seal.ts): the shared seal envelope under a
//                                        per-label subkey of the tenant DEK (HKDF-SHA256), bound to the organisation, the purpose, the label
//                                        and the DEK version. ROW-LESS: the writers seal before the row exists and the interfaces carry no
//                                        row id, so a value can be moved to another row of the SAME organisation and label and still open,
//                                        exactly as the legacy AAD allows; it cannot cross an organisation, a label or a DEK version. One
//                                        label per column: the draft free text (`hearthnote_selection.free_text_cipher`) and the three narrative
//                                        columns (`layer1_cipher`, `final_cipher`, and the signed sections' `text_cipher`), so none of the four opens
//                                        in another (the legacy AAD told the three narrative columns apart not at all).
// WHICH ONE IS WRITTEN is `M8_HEARTHNOTE_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `seal` only. A release that predates the
// ring format cannot read a ring value, so `ring` is switched on only after every process that reads these rows runs this release. READS open
// both whatever the scheme says. No backfill: a `v1.` row stays `v1.`, and a signed note's narrative and sections cannot be rewritten at all
// (migrations 1518 and 1521), so the `v1.` reader stays in this file (arch:cipher-primitive baseline) for as long as one such row exists.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  type RingSealScheme,
  type RingValueErrors,
  type RowlessRingValueSpec,
  checkedRingSealScheme,
  isRingKeyId,
  openRowlessRingValue,
  ringSealSchemeFromEnv,
  sealRowlessRingValue,
  splitRingValue,
} from "@chartwarden/shared";

/** The variable that chooses the format NEW M8 text envelopes use. Reads understand both whatever it says. */
export const HEARTHNOTE_SEAL_SCHEME_ENV = "M8_HEARTHNOTE_SEAL_SCHEME";

/** `M8_HEARTHNOTE_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function hearthnoteSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  return ringSealSchemeFromEnv(HEARTHNOTE_SEAL_SCHEME_ENV, env);
}

export interface HearthnoteCipherOptions {
  /** The format NEW values are written in. Default `legacy`. */
  readonly scheme?: RingSealScheme;
}

const SEAL_PURPOSE = "m8.hearthnote";
/** The ring label of the draft free text: its own column, shared with no narrative column. */
const FREE_TEXT_LABEL = "hearthnote_selection.free_text_cipher";

/**
 * The columns the narrative envelope seals, and so the ring labels it uses (the label IS the column name, so a rename is a format break: the
 * stored-value vectors in ring-seal-batch5-labels.test.ts pin them). `layer2_cipher` is not here: nothing writes it.
 */
export const HEARTHNOTE_NARRATIVE_COLUMNS = [
  "hearthnote_assembled_output.layer1_cipher",
  "hearthnote_assembled_output.final_cipher",
  "hearthnote_signed_section.text_cipher",
] as const;
export type HearthnoteNarrativeColumn = (typeof HEARTHNOTE_NARRATIVE_COLUMNS)[number];

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error("hearthnote envelope did not open"),
};

const ringSpec = (organizationId: string, column: string): RowlessRingValueSpec => ({
  purpose: SEAL_PURPOSE,
  column,
  organizationId,
});

/** The M34 key-ring slice this module needs. `dekForOrgVersion` is what makes rotation survivable. */
export interface EncounterTenantKeyProvider {
  dekForOrg(organizationId: string): Promise<{ version: string; key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ version: string; key: Buffer }>;
}

/** Seals and opens the draft free text (`hearthnote_selection.free_text_cipher`). Absent from the deps ⇒ that column is REFUSED. */
export interface HearthnoteEnvelopeCipher {
  seal(organizationId: string, plaintext: string): Promise<string>;
  open(organizationId: string, envelope: string): Promise<string>;
}

/**
 * Seals and opens the narrative text, whose ring label is the column it is stored in: the pinned Layer 1 and final text and every signed
 * section are three labels, so a value moved from one to another does not open under the ring format. The legacy format has one narrative
 * AAD and ignores the column. Absent from the deps ⇒ those columns are REFUSED.
 */
export interface HearthnoteNarrativeCipher {
  seal(
    organizationId: string,
    plaintext: string,
    column: HearthnoteNarrativeColumn,
  ): Promise<string>;
  open(
    organizationId: string,
    envelope: string,
    column: HearthnoteNarrativeColumn,
  ): Promise<string>;
}

/** Back-compat alias for the free-text envelope's original name (#114). */
export type HearthnoteFreeTextCipher = HearthnoteEnvelopeCipher;

/**
 * The two envelopes M8's write paths need. Both are backed by the SAME tenant DEK — they differ only in
 * AAD, which is the point (see the header). A service handed neither refuses both columns; one is never
 * bound without the other, because they come from one key provider.
 */
export interface HearthnoteCiphers {
  /** `hearthnote_selection.free_text_cipher` — the clinician's verbatim prose (§3.6). */
  readonly freeText: HearthnoteEnvelopeCipher;
  /** `hearthnote_assembled_output.layer1_cipher` / `final_cipher` and `hearthnote_signed_section.text_cipher` — the narrative (§2.6). */
  readonly narrative: HearthnoteNarrativeCipher;
}

/**
 * `dekForOrg`, with the reads that overlap in time sharing one. The provider answers each call with a pooled transaction on the tenant
 * key ring, and a signed note seals its narrative twice and every one of its sections at once: unshared, that is N + 2 connections taken
 * beside the one the sign already holds (and the encounter row lock it holds with it). Nothing is kept once the read settles, so a key
 * rotation or a destroyed key is seen by the very next seal, and a failed read is shared only by the seals that were waiting on it.
 */
function shareOverlappingDekReads(
  keys: EncounterTenantKeyProvider,
): EncounterTenantKeyProvider["dekForOrg"] {
  const inFlight = new Map<string, Promise<{ version: string; key: Buffer }>>();
  return (organizationId) => {
    const shared = inFlight.get(organizationId);
    if (shared !== undefined) return shared;
    const read = keys.dekForOrg(organizationId).finally(() => inFlight.delete(organizationId));
    inFlight.set(organizationId, read);
    return read;
  };
}

/** The shared body of both envelopes: the label of a ring value is a call argument, checked against the labels the envelope may use. */
interface LabelledEnvelopeCipher {
  seal(organizationId: string, plaintext: string, ringLabel: string): Promise<string>;
  open(organizationId: string, envelope: string, ringLabel: string): Promise<string>;
}

/**
 * The `legacy` scheme: AES-256-GCM envelope `v1.<dekVersion>.<nonce>.<tag>.<ciphertext>`, all base64url after the version (one AAD per
 * envelope; the label is not used). The `ring` scheme: the shared ring value `<dekVersion>:<base64>` under `ringLabel`, which must be one of
 * `allowedLabels` (a label outside them is refused before any key is read). `open` reads both.
 */
function createEnvelopeCipher(
  keys: EncounterTenantKeyProvider,
  aad: (organizationId: string) => Buffer,
  allowedLabels: ReadonlySet<string>,
  options: HearthnoteCipherOptions,
): LabelledEnvelopeCipher {
  const scheme = checkedRingSealScheme(HEARTHNOTE_SEAL_SCHEME_ENV, options.scheme);
  const currentDek = shareOverlappingDekReads(keys);
  const checkedLabel = (ringLabel: string): string => {
    if (!allowedLabels.has(ringLabel))
      throw new Error("hearthnote ring label is not a column of this envelope");
    return ringLabel;
  };
  return {
    async seal(organizationId, plaintext, ringLabel) {
      if (scheme === "ring") checkedLabel(ringLabel);
      const dek = await currentDek(organizationId);
      const { version, key } = dek;
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      if (scheme === "ring") {
        // the ring format stores the version label beside the value, so it must be a plain label (the legacy format took any text)
        if (!isRingKeyId(version)) {
          throw new Error("tenant DEK version label cannot be stored in the ring format");
        }
        return sealRowlessRingValue(
          plaintext,
          dek,
          ringSpec(organizationId, ringLabel),
          ringErrors,
        );
      }
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad(organizationId));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return [
        "v1",
        version,
        nonce.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    },
    async open(organizationId, envelope, ringLabel) {
      // A legacy value never contains `:`, so a `<legal version>:` prefix says "ring"; anything else is read as the dotted v1 text.
      const ringValue = splitRingValue(envelope);
      if (ringValue) {
        checkedLabel(ringLabel);
        // an empty envelope can only be refused: say so before asking the key service for a DEK
        if (ringValue.envelope.byteLength === 0) throw ringErrors.unreadable();
        const { key } = await keys.dekForOrgVersion(organizationId, ringValue.keyId);
        return openRowlessRingValue(
          ringValue,
          key,
          ringSpec(organizationId, ringLabel),
          ringErrors,
        );
      }
      const [format, version, nonce, tag, ciphertext] = envelope.split(".");
      if (format !== "v1" || !version || !nonce || !tag || ciphertext === undefined) {
        throw new Error("hearthnote free-text envelope is malformed");
      }
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
        authTagLength: 16,
      });
      decipher.setAAD(aad(organizationId));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}

/** The §3.6 free-text envelope over `hearthnote_selection.free_text_cipher` (#114). */
export function createHearthnoteFreeTextCipher(
  keys: EncounterTenantKeyProvider,
  options: HearthnoteCipherOptions = {},
): HearthnoteEnvelopeCipher {
  const core = createEnvelopeCipher(
    keys,
    (organizationId) => Buffer.from(`m8:hearthnote_selection:free_text:${organizationId}`, "utf8"),
    new Set([FREE_TEXT_LABEL]),
    options,
  );
  return {
    seal: (organizationId, plaintext) => core.seal(organizationId, plaintext, FREE_TEXT_LABEL),
    open: (organizationId, envelope) => core.open(organizationId, envelope, FREE_TEXT_LABEL),
  };
}

/**
 * The §2.6 narrative envelope over `hearthnote_assembled_output.layer1_cipher` / `final_cipher` (#122) and the signed sections'
 * `hearthnote_signed_section.text_cipher`. The legacy format has ONE AAD for all of them (in Phase 1, Layer 2 off, the Layer 1 and final
 * columns hold byte-identical text, and an AAD that told them apart would only assert a difference the data does not have); the ring format
 * labels each column, so a ring value opens only in the column it was sealed for.
 */
export function createHearthnoteNarrativeCipher(
  keys: EncounterTenantKeyProvider,
  options: HearthnoteCipherOptions = {},
): HearthnoteNarrativeCipher {
  return createEnvelopeCipher(
    keys,
    (organizationId) =>
      Buffer.from(`m8:hearthnote_assembled_output:narrative:${organizationId}`, "utf8"),
    new Set<string>(HEARTHNOTE_NARRATIVE_COLUMNS),
    options,
  );
}

/** Both M8 envelopes over one tenant-key provider — what the composition root binds. */
export function createHearthnoteCiphers(
  keys: EncounterTenantKeyProvider,
  options: HearthnoteCipherOptions = {},
): HearthnoteCiphers {
  return {
    freeText: createHearthnoteFreeTextCipher(keys, options),
    narrative: createHearthnoteNarrativeCipher(keys, options),
  };
}
