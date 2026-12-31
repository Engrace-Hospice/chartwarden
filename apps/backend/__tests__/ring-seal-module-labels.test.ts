/**
 * The purpose and column labels each module seals its ring values under (ADR-0117, batch 3). A ring value that is already stored
 * opens only under the exact label it was sealed with, so renaming one of these strings would strand every value written under it.
 * Each stored value below was produced once by the module's own cipher from the fixed, synthetic DEK; never regenerate one to make a
 * failing run pass, treat the failure as a format break. Keys, ids and text are synthetic.
 */
import { type RingValueErrors, openRowlessRingValue, splitRingValue } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import { createBereavementCipher } from "../src/modules/16-bereavement/bereavement-crypto";
import { createCandidateValueCipher } from "../src/modules/22-documents/extraction/candidate-value-cipher";
import { createInboundCipher } from "../src/modules/29-external-interfaces/inbound/inbound-crypto";
import { createOutboundPayloadCipher } from "../src/modules/29-external-interfaces/outbound/dispatch-crypto";
import { createCahpsPhiCipher } from "../src/modules/30-quality/cahps/phi-cipher";
import {
  createPortalPhiCipher,
  createPortalRoomCipher,
} from "../src/modules/31-portal/portal-crypto";

const KEY = Buffer.alloc(32, 0x5a);
const keys = {
  dekForOrg: async () => ({ version: "v1", key: KEY }),
  dekForOrgVersion: async (_org: string, version: string) => ({ version, key: KEY }),
};
const ORG = "00000000-0000-4000-8000-0000000000a1";
const ROW = "00000000-0000-4000-8000-0000000000c1";
const OTHER_ROW = "00000000-0000-4000-8000-0000000000c2";
const PLAINTEXT = "pinned plaintext";

const M16 = "v1:gGs5Qc/WbuZdh4pZJIuJJ+3rIpJM5eOiYDUNITkMVJbI3dhZ8GMxCapO9cXh";
const M22 = "v1:gBZ7g4SsKe6IF3BdIVYnsAfgFQsVEExexq/FfTbDLue+mZMQ9smI5opautOz";
const M29_IN_PAYLOAD = "v1:gIRAiHERf6NQEQpWigfEZcsvvaWzGH2l5a56IZuf/0sCd7d/2z+ZRgx+xBMp";
const M29_IN_SECRET = "v1:gB/hDcUE2r4rAGdbO1ipgO9gEVn+Eq5lpXzR6Wp289L7r1moG/0ehuqmttDt";
const M29_OUT = "v1:gHuX9qyosNWl6wq91R6V6HUt8ogyTuDrxLM82e9MPnsSoDYrAtJ+OuieAYod";
const M30 = "v1:gAW0k9cJdkqBjyt/S3okQMsiBWWt6ZVhwDimVy5C76ILzS18dzgvZCDn6ZmxoBUMyCAAvfE=";
const M31_REASON = "v1:gIB/ZNZgnybsjgQqxW9ncaftbJiAQUwqkG3bBWsA84M7Ehv1T34jyrss30Ut";
const M31_ROOM = "v1:gCovp1D/Hf9Gg8zmqawEjDrOZ4a7WTLLWvwCpf8IAi8ZL30dzSA8Z/LBc/WP";
const M31_PHI = "v1:gCuHFaqBmq8XtkAcUBDrDYl16HxNlUEJhGdyTaEcmbAzVs4VaO4Z+Ei+lry9t+V+l07udfI=";

const errors: RingValueErrors = {
  keyUnavailable: () => new Error("key"),
  unreadable: () => new Error("unreadable"),
};

describe("ring value labels, per module (stored vectors, fixed DEK)", () => {
  it("M16 bereavement: purpose m16.bereavement, column bereaved_contact.phone", async () => {
    const cipher = createBereavementCipher(keys);
    await expect(cipher.decrypt(ORG, "bereaved_contact.phone", M16)).resolves.toBe(PLAINTEXT);
  });

  it("M22 candidate value: purpose m22.extraction-candidate, column value_cipher", async () => {
    await expect(createCandidateValueCipher(keys).decrypt(ORG, M22)).resolves.toBe(PLAINTEXT);
  });

  it("M29 inbound payload: purpose m29.hl7-inbound, column hl7_message_inbound.payload (row-less)", async () => {
    const cipher = createInboundCipher(keys);
    await expect(cipher.decrypt(ORG, "hl7_message_inbound.payload", M29_IN_PAYLOAD)).resolves.toBe(
      PLAINTEXT,
    );
  });

  it("M29 inbound feed credential: purpose m29.hl7-inbound, column external_feed_credential.secret, bound to its row", async () => {
    const cipher = createInboundCipher(keys);
    const column = "external_feed_credential.secret";
    await expect(cipher.decrypt(ORG, column, M29_IN_SECRET, ROW)).resolves.toBe(PLAINTEXT);
    await expect(cipher.decrypt(ORG, column, M29_IN_SECRET, OTHER_ROW)).rejects.toThrow();
    await expect(cipher.decrypt(ORG, column, M29_IN_SECRET)).rejects.toThrow();
  });

  it("M29 outbound: purpose m29.hl7-outbound, column payload", async () => {
    await expect(createOutboundPayloadCipher(keys).decrypt(ORG, "payload", M29_OUT)).resolves.toBe(
      PLAINTEXT,
    );
  });

  it("M30 CAHPS: purpose m30.cahps-phi, column cahps_export_job.file_cipher", async () => {
    const opened = await createCahpsPhiCipher(keys).decrypt(
      ORG,
      "cahps_export_job.file_cipher",
      M30,
    );
    expect(opened.toString("utf8")).toBe(PLAINTEXT);
  });

  it("M31 portal reason (write-only): purpose m31.portal, column portal_account.status_change_reason", () => {
    const ring = splitRingValue(M31_REASON);
    if (!ring) throw new Error("not a ring value");
    const spec = {
      purpose: "m31.portal",
      column: "portal_account.status_change_reason",
      organizationId: ORG,
    };
    expect(openRowlessRingValue(ring, KEY, spec, errors)).toBe(PLAINTEXT);
  });

  it("M31 portal room: purpose m31.portal, column telehealth_visit.vendor_room_id", async () => {
    await expect(
      createPortalRoomCipher(keys).decrypt(ORG, "vendor_room_id", M31_ROOM),
    ).resolves.toBe(PLAINTEXT);
  });

  it("M31 portal PHI: purpose m31.portal, column portal_account.email_cipher", async () => {
    const opened = await createPortalPhiCipher(keys).decrypt(
      ORG,
      "portal_account.email_cipher",
      M31_PHI,
    );
    expect(opened.toString("utf8")).toBe(PLAINTEXT);
  });
});
