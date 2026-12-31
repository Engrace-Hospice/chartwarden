// A synthetic agreement register for the vendor-gate tests. It states nothing about any real agreement.

/** An agreement that is in force on 2026-10-08. */
export const signedAgreement = () => ({
  kind: "baa",
  status: "signed",
  signedOn: "2026-01-02",
  effectiveOn: "2026-01-02",
  documentRef: "test:synthetic-fixture",
  confirmedBy: "privacy-officer",
  confirmedOn: "2026-01-03",
  covers: ["phi"],
});

/** Register text (JSON is valid YAML), one row per `rows` entry. */
export const syntheticRegister = (
  rows: Readonly<Record<string, object>>,
  requires?: readonly string[],
): string =>
  JSON.stringify({
    vendors: Object.entries(rows).map(([id, agreement]) => ({ id, requires, agreement })),
  });
