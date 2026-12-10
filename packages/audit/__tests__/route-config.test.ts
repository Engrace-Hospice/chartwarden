// @chartwarden/audit — `routeReadAuditMode` UNIT TESTS (M4 §2.5, §3.4).
//
// `routeReadAuditMode` turns a PHI read route's `config.auditRead` into the registry's `ReadAuditMode` at route
// registration. The boot coverage hook (apps/backend/src/bootstrap/plugins/read-audit.ts) refuses a governed route whose
// result is `null`, so what this function decides is what the §2.5 completeness gate sees:
//   • an ABSENT config is `null` (the hook then fails closed), never a silent waiver;
//   • a `none` waiver carries its justification through, VERBATIM, to `declareReadAudit`;
//   • any other config is an emit;
//   • an EMPTY waiver is passed through unchanged — it is `declareReadAudit` (the registry), not this normalizer, that
//     rejects it, so the two together are the contract pinned here.
import { beforeEach, describe, expect, it } from "vitest";
import {
  ReadAuditDeclarationError,
  declareReadAudit,
  getReadAuditDeclaration,
  resetReadAuditDeclarations,
  routeReadAuditMode,
} from "../src/index";

describe("routeReadAuditMode — an absent config", () => {
  it.each([undefined, null])("returns null for %s so the coverage hook fails closed", (value) => {
    expect(routeReadAuditMode(value)).toBeNull();
  });
});

describe("routeReadAuditMode — a justified waiver", () => {
  it("maps { none: reason } to a `none` mode carrying the justification verbatim", () => {
    expect(routeReadAuditMode({ none: "aggregate counts only, no PHI surfaced" })).toEqual({
      auditRead: "none",
      justification: "aggregate counts only, no PHI surfaced",
    });
  });

  it("does not trim or rewrite the justification", () => {
    expect(routeReadAuditMode({ none: "  padded  " })).toEqual({
      auditRead: "none",
      justification: "  padded  ",
    });
  });
});

describe("routeReadAuditMode — an emit config", () => {
  it("maps a minimal emit config to { auditRead: true }", () => {
    expect(routeReadAuditMode({ resourceKind: "patient" })).toEqual({ auditRead: true });
  });

  it("maps a fully specified emit config to the same mode (the route options are not part of the mode)", () => {
    expect(
      routeReadAuditMode({
        resourceKind: "patient",
        patientIdParam: "patientId",
        resourceIdParam: "patientId",
        list: true,
        failClosed: true,
        severity: "warn",
        fields: ["name", "dob"],
        filterOmit: ["q"],
      }),
    ).toEqual({ auditRead: true });
  });
});

describe("routeReadAuditMode — an empty waiver", () => {
  beforeEach(() => {
    resetReadAuditDeclarations();
  });

  it("is passed through as a `none` mode with an empty justification (this function does not judge it)", () => {
    expect(routeReadAuditMode({ none: "" })).toEqual({ auditRead: "none", justification: "" });
  });

  it("is rejected by declareReadAudit, which is where the empty waiver is refused", () => {
    for (const empty of ["", "   ", "\t\n"]) {
      const mode = routeReadAuditMode({ none: empty });
      expect(mode).not.toBeNull();
      expect(() => declareReadAudit("GET /api/v1/example", mode!)).toThrow(
        ReadAuditDeclarationError,
      );
    }
    expect(getReadAuditDeclaration("GET /api/v1/example")).toBeUndefined();
  });

  it("is accepted by declareReadAudit once the waiver has a non-empty justification", () => {
    const mode = routeReadAuditMode({ none: "aggregate counts only" });

    declareReadAudit("GET /api/v1/example-counts", mode!);

    expect(getReadAuditDeclaration("GET /api/v1/example-counts")?.mode).toEqual({
      auditRead: "none",
      justification: "aggregate counts only",
    });
  });
});
