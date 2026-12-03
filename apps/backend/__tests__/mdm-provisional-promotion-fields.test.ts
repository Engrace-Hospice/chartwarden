import type { IdentifyingFields } from "@chartwarden/mdm";
import { describe, expect, it } from "vitest";
import { provisionalPromotionFields } from "../src/modules/40-mdm/mdm-store-db";

describe("MDM provisional promotion fields", () => {
  it("flattens physician identity fields to the migration writer contract", () => {
    const identifying: IdentifyingFields<"physician"> = {
      identifierType: "npi",
      identifierValue: "1234567893",
      proposed: {
        firstName: "Casey",
        lastName: "Testclinician",
        displayName: "Casey Testclinician",
        credentials: "MD",
        isNp: false,
        specialtyTaxonomy: "207Q00000X",
        licenseStates: ["OR"],
      },
    };
    expect(provisionalPromotionFields("physician", identifying)).toEqual({
      npi: "1234567893",
      firstName: "Casey",
      lastName: "Testclinician",
      credentials: "MD",
      specialtyTaxonomy: "207Q00000X",
    });
  });

  it("maps the public payer proposal to the promotion function's payer columns", () => {
    const identifying: IdentifyingFields<"payer"> = {
      identifierType: "x12_payer_id",
      identifierValue: "02001",
      proposed: {
        identifierType: "x12_payer_id",
        identifierValue: "02001",
        displayName: "Synthetic Medicare test payer",
        x12PayerId: "02001",
        kind: "medicare",
        stateCode: "OR",
      },
    };
    expect(provisionalPromotionFields("payer", identifying)).toEqual({
      payerId: "02001",
      name: "Synthetic Medicare test payer",
      kind: "medicare",
      stateCode: "OR",
    });
  });
});
