/**
 * The purpose and column labels the batch 5 modules (M8 note text, M20 field safety, M32 AI payloads) seal their ring values under
 * (ADR-0117). A ring value that is already stored opens only under the exact label it was sealed with, so renaming one of these strings
 * would strand every value written under it. Each stored value below was produced once by the module's own cipher from the fixed,
 * synthetic DEK; never regenerate one to make a failing run pass, treat the failure as a format break. Keys, ids and text are synthetic.
 */
import { describe, expect, it } from "vitest";
import {
  HEARTHNOTE_NARRATIVE_COLUMNS,
  type HearthnoteNarrativeColumn,
  createHearthnoteCiphers,
} from "../src/modules/08-encounters/hearthnote-crypto";
import {
  SAFETY_CIPHER_COLUMNS,
  type SafetyCipherColumn,
} from "../src/modules/20-field-safety/safety-cipher-columns";
import { createSafetyCiphers } from "../src/modules/20-field-safety/safety-crypto";
import { openPosition } from "../src/modules/20-field-safety/terminus/psap";
import { createAiPayloadCipher } from "../src/modules/32-ai-platform/invocation/payload-cipher";
import {
  AI_PAYLOAD_COLUMNS,
  type AiPayloadColumn,
} from "../src/modules/32-ai-platform/invocation/service";

const KEY = Buffer.alloc(32, 0x5a);
const keys = {
  dekForOrg: async () => ({ version: "v1", key: KEY }),
  dekForOrgVersion: async (_org: string, version: string) => ({ version, key: KEY }),
};
const ORG = "00000000-0000-4000-8000-0000000000a1";
const PLAINTEXT = "pinned plaintext";

const M20: Readonly<Record<SafetyCipherColumn, string>> = {
  "safety_check_in.posted_coordinates_cipher":
    "v1:gHYKL1MDj6CVWqT+pjUO+2N7t0WkxFYcjA76sP9M5/PKaZwDTTZqLiLPBmK2",
  "safety_emergency_contact_consent.scope_detail_contact":
    "v1:gOWtQgC6Ds7Tn/dbzD8lz42UQpU7ebzmeVJ/171tzhvNlc83WkHjVRpNV2D1",
  "safety_incident.action_plan_cipher":
    "v1:gL+8pzzH9c20b4V7lav3nSGg9iPelBGcg1Xxd0TvA+sLxQidFdK3ka3hMQHr",
  "safety_incident.narrative_cipher":
    "v1:gDI1DDX4YTxCubyQ2Ayh/QFo7oRtNQOXGcmd6ZRPCASYOA0V/NeyUhak5qzL",
  "safety_incident.witnesses_cipher":
    "v1:gDUAWIZeuBd5qwi5snqtQigpWfkHuTPR/ZeNcOLISXEiRgA6xMPodXZ372gw",
  "safety_sos_alert.posted_coordinates_cipher":
    "v1:gC488acU3hBqozOiunSaEc2daZyW/MaOwZfHXZN8nWj373mAXuLWLitzTaFr",
  "safety_sos_alert.resolution_narrative_cipher":
    "v1:gMOCmcJvqF4ZpnUHby2MVlf1X0pxMwwgIMRK/9/WvJmpswe1kdTuqpSH4m1U",
  "safety_sos_location_stream.coordinates_cipher":
    "v1:gP+r/qRpPVWc7qQIihYkRpilvvAj/gH4S4Sem1i6HDXDkj0spGAKVth+FySf",
};

const M32: Readonly<Record<AiPayloadColumn, string>> = {
  "ai_invocation.chart_context_cipher":
    "v1:gJEeYyeFZfT6Sj4+YJFM0dZnj3cerOKWrhtEa7P6UjH/c3nGFrvcPz6vbCxF",
  "ai_invocation.prompt_payload_cipher":
    "v1:gC9Jiew1oucEA2XuF0I0jdi3TdIZRxMEEKuJfbO4Z6wEQcjLcF+183zDiw1l",
  "ai_invocation.response_payload_cipher":
    "v1:gCEBQIU4T+haDmttMC63gGbe5IMMlHaUJIPGc3W004pcD2S4oXAtUCIAqvu0",
};

const M8_FREE_TEXT = "v1:gHIAWluB8r0mP8sDBCcvZlijY69mTWkXfUwr2P9wFqYCy2fRH16GsF3hxHq7";
const M8_NARRATIVE: Readonly<Record<HearthnoteNarrativeColumn, string>> = {
  "hearthnote_assembled_output.layer1_cipher":
    "v1:gOV3GR/8BiT29RAKwBxOspdVraBW8JfpCS8mLkQeLRl60VLVd2SdT7dn6uhI",
  "hearthnote_assembled_output.final_cipher":
    "v1:gJYREegTQPoP/R2c5Slx4mZyTHA9mFFlKCQjZUVTNSCY+xONe+K7PangBKlA",
  "hearthnote_signed_section.text_cipher":
    "v1:gG7jAUfLIrBCEqlhqj2kvoJXbxiWVdibt4KHmTgzYTs4QF54OCBYzfl1aZHW",
};

describe("batch 5 ring value labels (stored vectors, fixed DEK)", () => {
  it("covers every M20 and M32 column", () => {
    expect(Object.keys(M20).sort()).toEqual([...SAFETY_CIPHER_COLUMNS].sort());
    expect(Object.keys(M32).sort()).toEqual([...AI_PAYLOAD_COLUMNS].sort());
  });

  it.each(SAFETY_CIPHER_COLUMNS)(
    "M20 opens its stored value under purpose m20.field-safety and column %s, and under no other column",
    async (column) => {
      const { decipher } = createSafetyCiphers(keys);
      const stored = Buffer.from(M20[column], "utf8");
      await expect(decipher.decrypt({ organizationId: ORG, cipher: stored, column })).resolves.toBe(
        PLAINTEXT,
      );
      for (const other of SAFETY_CIPHER_COLUMNS.filter((c) => c !== column)) {
        await expect(
          decipher.decrypt({ organizationId: ORG, cipher: stored, column: other }),
        ).rejects.toThrow();
      }
    },
  );

  it.each(AI_PAYLOAD_COLUMNS)(
    "M32 opens its stored value under purpose m32.ai-invocation and column %s, and under no other column",
    async (column) => {
      const cipher = createAiPayloadCipher(keys);
      const stored = Buffer.from(M32[column], "utf8");
      await expect(cipher.decrypt(ORG, stored, column)).resolves.toBe(PLAINTEXT);
      for (const other of AI_PAYLOAD_COLUMNS.filter((c) => c !== column)) {
        await expect(cipher.decrypt(ORG, stored, other)).rejects.toThrow();
      }
    },
  );

  it("the PSAP position opener asks for the column the cipher was read from, not a fixed one", async () => {
    const asked: string[] = [];
    const decipher = {
      decrypt: async ({ column }: { column: string }) => {
        asked.push(column);
        return JSON.stringify({ lat: 45.5, lng: -122.6, acc: 10 });
      },
    };
    for (const column of [
      "safety_sos_alert.posted_coordinates_cipher",
      "safety_sos_location_stream.coordinates_cipher",
    ] as const) {
      const point = await openPosition(
        { cipher: Buffer.from("v1:x"), accuracyM: 10, column },
        ORG,
        decipher as never,
      );
      expect(point).toEqual({ latitude: 45.5, longitude: -122.6 });
    }
    expect(asked).toEqual([
      "safety_sos_alert.posted_coordinates_cipher",
      "safety_sos_location_stream.coordinates_cipher",
    ]);
  });

  it("covers every M8 narrative column", () => {
    expect(Object.keys(M8_NARRATIVE).sort()).toEqual([...HEARTHNOTE_NARRATIVE_COLUMNS].sort());
  });

  it.each(HEARTHNOTE_NARRATIVE_COLUMNS)(
    "M8 opens its stored value under purpose m8.hearthnote and column %s, and under no other column",
    async (column) => {
      const { freeText, narrative } = createHearthnoteCiphers(keys);
      const stored = M8_NARRATIVE[column];
      await expect(narrative.open(ORG, stored, column)).resolves.toBe(PLAINTEXT);
      for (const other of HEARTHNOTE_NARRATIVE_COLUMNS.filter((c) => c !== column)) {
        await expect(narrative.open(ORG, stored, other)).rejects.toThrow();
      }
      await expect(freeText.open(ORG, stored)).rejects.toThrow();
    },
  );

  it("M8 opens its stored free text under its own label, and no narrative column opens it", async () => {
    const { freeText, narrative } = createHearthnoteCiphers(keys);
    await expect(freeText.open(ORG, M8_FREE_TEXT)).resolves.toBe(PLAINTEXT);
    for (const column of HEARTHNOTE_NARRATIVE_COLUMNS) {
      await expect(narrative.open(ORG, M8_FREE_TEXT, column)).rejects.toThrow();
    }
  });
});
