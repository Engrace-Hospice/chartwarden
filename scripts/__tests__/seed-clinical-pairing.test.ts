// db:seed:clinical binds clinical details by stable scenario key and resolves the selected profile's patient.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../db/seed-clinical.ts", import.meta.url), "utf8");

describe("db:seed:clinical row pairing", () => {
  it("binds every clinical detail row to a stable scenario", () => {
    const detail = source.slice(
      source.indexOf("const DETAIL: ClinicalDetail[] = ["),
      source.indexOf("\n];"),
    );
    const scenarios = [...detail.matchAll(/scenario: "([a-z_]+)"/g)].map((m) => m[1]);
    expect(scenarios).toEqual([
      "revoked",
      "transfer_in",
      "deceased",
      "discharged",
      "hope_open",
      "flagship",
      "medicaid",
    ]);
  });

  it("resolves patients and addresses by the same selected scenario profile", () => {
    expect(source).toContain("demoPatientForScenario(detail.scenario, profile)");
    expect(source).toContain("const a = patient.primaryAddress;");
    expect(source).not.toContain("const ADDR = [");
  });
});
