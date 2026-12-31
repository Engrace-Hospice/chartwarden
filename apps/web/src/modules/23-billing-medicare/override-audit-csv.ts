// apps/web/src/modules/23-billing-medicare/override-audit-csv.ts — the CSV export of the override audit.
//
// The override reason is free text a billing user typed (40-2000 characters), so a cell that starts with =, +, -,
// @, tab or CR would run as a formula when an auditor opens the file in a spreadsheet. Every cell is quoted and a
// formula-leading one is neutralised with a leading apostrophe (same rule as the HOPE submission log's `csvCell`).

// One flattened audit row — a single applied override, keyed back to its claim. No PHI.
export interface OverrideRow {
  claimId: string;
  claimControlNumber: string;
  ruleKey: string;
  severity: string;
  overrideRoleApplied: string;
  overrideMembershipId: string;
  reason: string;
  appliedAt: string;
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

const HEADER = [
  "Claim control #",
  "Rule key",
  "Severity",
  "Override role",
  "Actor membership",
  "Reason",
  "Applied at",
];

function esc(value: string): string {
  const safe = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function toCsv(rows: OverrideRow[]): string {
  const lines = rows.map((r) =>
    [
      r.claimControlNumber,
      r.ruleKey,
      r.severity,
      r.overrideRoleApplied,
      r.overrideMembershipId,
      r.reason,
      r.appliedAt,
    ]
      .map((c) => esc(String(c)))
      .join(","),
  );
  return [HEADER.map(esc).join(","), ...lines].join("\r\n");
}
