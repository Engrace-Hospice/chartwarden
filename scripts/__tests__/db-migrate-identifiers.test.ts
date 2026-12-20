import { describe, expect, it } from "vitest";
import { quotePgIdentifier } from "../db/migrate";

describe("migration role-bootstrap identifier quoting", () => {
  it("quotes hyphenated and embedded-quote database identifiers", () => {
    expect(quotePgIdentifier("cw_stedi_test_s3c2ar-20261220")).toBe(
      '"cw_stedi_test_s3c2ar-20261220"',
    );
    expect(quotePgIdentifier('tenant"test')).toBe('"tenant""test"');
  });

  it.each(["", "unsafe\0database"])("rejects invalid identifier %j", (identifier) => {
    expect(() => quotePgIdentifier(identifier)).toThrow("PostgreSQL identifier is invalid");
  });
});
