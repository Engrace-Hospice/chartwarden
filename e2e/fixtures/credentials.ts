// e2e/fixtures/credentials.ts — reads the gitignored, locally-generated demo accounts
// (WX-PR-018). `bun run db:seed` regenerates a RANDOM password every run (scripts/db/seed.ts) and
// writes it to CREDENTIALS.local.md — so specs must read that file at run time rather than hardcode
// a password that would go stale the moment someone reseeds.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface DemoAccount {
  readonly roleName: string;
  readonly email: string;
  readonly password: string;
}

const CREDENTIALS_PATH =
  process.env.CHARTWARDEN_E2E_CREDENTIALS_FILE?.trim() ||
  join(import.meta.dirname, "..", "..", "CREDENTIALS.local.md");

// | Administrator | `admin@chartwarden.local` | `Wx-...` | full catalog |
const ROW_RE = /\|\s*([^|]+?)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/g;

let cache: readonly DemoAccount[] | null = null;

function parse(): readonly DemoAccount[] {
  if (cache) return cache;
  if (!existsSync(CREDENTIALS_PATH)) {
    throw new Error(
      `e2e fixtures: ${CREDENTIALS_PATH} not found. Run \`bun run db:reset\` (or \`bun run db:seed\`) against the local dev stack before running the E2E suite — see docs/DEVELOPMENT.md.`,
    );
  }
  const text = readFileSync(CREDENTIALS_PATH, "utf8");
  const accounts: DemoAccount[] = [];
  for (const m of text.matchAll(ROW_RE)) {
    accounts.push({ roleName: m[1] as string, email: m[2] as string, password: m[3] as string });
  }
  cache = accounts;
  return accounts;
}

function byEmailPrefix(prefix: string): DemoAccount {
  const account = parse().find((a) => a.email.startsWith(prefix));
  if (!account) {
    throw new Error(
      `e2e fixtures: no seeded account with email starting "${prefix}" in CREDENTIALS.local.md`,
    );
  }
  return account;
}

export const DEMO_ORG_NAME = process.env.CHARTWARDEN_E2E_ORG_NAME?.trim() || "Engrace Hospice";

/** Full permissions — used for admin-console / permission-boundary specs. */
export const ADMIN_ACCOUNT = (): DemoAccount => byEmailPrefix("admin@");
/** Isolated Billing UAT persona with billing-category permissions and no clinical role. */
export const BILLING_UAT_ACCOUNT = (): DemoAccount => {
  const exactEmail = process.env.CHARTWARDEN_E2E_BILLING_UAT_EMAIL?.trim();
  return exactEmail
    ? (parse().find((account) => account.email === exactEmail) ??
        (() => {
          throw new Error(
            "e2e fixtures: the task-local Billing UAT account is absent from its private credentials file",
          );
        })())
    : byEmailPrefix("billing.uat@");
};
/** Scoped fictional M6 intake actor provisioned only by the isolated Billing UAT domain fixture. */
export const BILLING_UAT_INTAKE_ACCOUNT = (): DemoAccount =>
  parse().find((account) => account.email === "intake.uat@chartwarden.local") ??
  (() => {
    throw new Error(
      "e2e fixtures: task-local UAT intake actor is absent from the private credentials file",
    );
  })();
/** Fictional hospice physician actor; distinct from the billing and intake accounts. */
export const BILLING_UAT_PHYSICIAN_ACCOUNT = (): DemoAccount =>
  parse().find((account) => account.email === "physician.uat@chartwarden.local") ??
  (() => {
    throw new Error(
      "e2e fixtures: task-local UAT physician is absent from the private credentials file",
    );
  })();
/** Provider-scoped fictional RN actor for owner-module level-of-care operations. */
export const BILLING_UAT_RN_ACCOUNT = (): DemoAccount =>
  parse().find((account) => account.email === "nurse.uat@chartwarden.local") ??
  (() => {
    throw new Error("e2e fixtures: task-local UAT RN is absent from the private credentials file");
  })();
/** Fictional org-wide nursing supervisor used only to assign the RN through the M5 route. */
export const BILLING_UAT_DON_ACCOUNT = (): DemoAccount =>
  parse().find((account) => account.email === "don.uat@chartwarden.local") ??
  (() => {
    throw new Error("e2e fixtures: task-local UAT DON is absent from the private credentials file");
  })();
/** Platform console persona: full catalog plus the platform_ops role. */
export const PLATFORM_OPS_ACCOUNT = (): DemoAccount => byEmailPrefix("orgadmin@");
/** Synthetic patient-self account created by db:seed:portal. */
export const PORTAL_ACCOUNT = (): DemoAccount => byEmailPrefix("patient@");
/** Clinical-only permissions (no `member.manage`) — used for permission-denied paths. */
export const CLINICIAN_ACCOUNT = (): DemoAccount => byEmailPrefix("casey@");
/** Clinical-category permissions only; no discipline role is added by the staff-persona seed. */
export const CLINICAL_ONLY_ACCOUNT = (): DemoAccount => byEmailPrefix("qa-clinician@");
/** Compliance-only permissions — used for permission-denied paths. */
export const AUDITOR_ACCOUNT = (): DemoAccount => byEmailPrefix("avery@");
/**
 * The RN persona from `db:seed:staff` — the only seeded account that can actually administer a
 * medication. F-031: `administration.record` is gated by BOTH a permission key and M13's
 * `administering_clinician_eligible` ABAC predicate, and that predicate reads the caller's clinical
 * DISCIPLINE from their session role grants (`rn` / `lpn` / `md` / `np` / `pa`). `admin@` holds all
 * the full permission catalog and none of those role keys, so it passes RBAC and is refused by ABAC —
 * exactly the split the eMAR spec has to sign in around.
 */
export const RN_ACCOUNT = (): DemoAccount => byEmailPrefix("rita@");
/**
 * The hospice medical director from `db:seed:staff` (`md` / `hospice_physician` / `medical_director`)
 * — the seeded account that can PRESCRIBE. M12 gates `POST /medication-orders` and the §2.2 lifecycle
 * on a prescribing discipline resolved from role grants, so the RN who administers a dose (M13) and
 * the physician who orders it are deliberately two different logins, exactly as they are on a ward.
 * Holding two of M12's four prescriber roles is why the action modal's discipline select offers a
 * choice here rather than preselecting one.
 */
export const PRESCRIBER_ACCOUNT = (): DemoAccount => byEmailPrefix("drharris@");
/**
 * The clinical supervisor from `db:seed:staff` (`clinical_supervisor` / `compliance_officer`) — the
 * account that can act on someone ELSE's work. M18 device approval is the clear case: `/me/evv/devices`
 * is a clinician looking at their own handsets and offers no approve control at all, because approving
 * a device is a supervisory act, not a self-service one.
 */
export const SUPERVISOR_ACCOUNT = (): DemoAccount => byEmailPrefix("supervisor@");
