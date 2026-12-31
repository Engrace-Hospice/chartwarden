// apps/backend/src/modules/31-portal/telehealth/vendor-authorization.ts - may a media vendor be used here?
// DENY BY DEFAULT. Every environment is treated as able to hold PHI unless it declares itself synthetic-only, and
// then only a `development` or `test` run is believed. Elsewhere two keys are needed: the deployment switch, and
// every named row of the bundled agreement register signed and in force. The register changes only by a reviewed
// commit; no configuration value stands in for a row. Managed LiveKit endpoints are refused everywhere.
import { readFileSync } from "node:fs";
import { CORE_SCHEMA, load } from "js-yaml";

export type VendorDenialCode =
  | "ENDPOINT_PROHIBITED"
  | "ENDPOINT_NOT_AUTHORIZED"
  | "DEPLOYMENT_SWITCH_OFF"
  | "AGREEMENT_UNREADABLE"
  | "AGREEMENT_NOT_IN_FORCE";

export interface MediaVendorUse {
  /** Register rows that must ALL be in force (a vendor, or every host of a self-operated media service). */
  readonly agreementIds: readonly string[];
  readonly endpoint: string;
  /** The hosts PHI may be sent to: these domains and their subdomains. */
  readonly authorizedDomains: readonly string[];
}

type EnvLike = Readonly<Record<string, string | undefined>>;

const MANAGED_MEDIA_DOMAINS = ["livekit.cloud", "livekit.io"];
const PARSEABLE_PROTOCOLS = ["https:", "wss:", "http:", "ws:"];
const ENCRYPTED_PROTOCOLS = ["https:", "wss:"];
const SYNTHETIC_RUN_MODES = ["development", "test"];
const REGISTER_URL = new URL(
  "../../../../../../compliance/vendor-agreements.yaml",
  import.meta.url,
);

export const readBundledRegister = (): string => readFileSync(REGISTER_URL, "utf8");

const inDomain = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

function parseEndpoint(endpoint: string): { protocol: string; host: string } | null {
  if (!URL.canParse(endpoint)) return null;
  const { protocol, hostname } = new URL(endpoint);
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  return host && PARSEABLE_PROTOCOLS.includes(protocol) ? { protocol, host } : null;
}

const isSyntheticOnlyRun = (env: EnvLike): boolean =>
  env.TELEHEALTH_SYNTHETIC_ONLY === "true" && SYNTHETIC_RUN_MODES.includes(env.NODE_ENV ?? "");

interface RegisterRow {
  readonly id?: unknown;
  readonly requires?: readonly unknown[];
  readonly agreement?: Readonly<Record<string, unknown>>;
}

function registerRows(readRegister: () => string): readonly RegisterRow[] | null {
  try {
    // CORE_SCHEMA keeps dates as written, so `calendarDay` sees an impossible one instead of a rolled-over Date.
    const document = load(readRegister(), { schema: CORE_SCHEMA });
    const vendors = (document as { vendors?: unknown } | undefined)?.vendors;
    return Array.isArray(vendors) ? (vendors as RegisterRow[]) : null;
  } catch {
    return null;
  }
}

/** `YYYY-MM-DD` for a real calendar date, else null. */
function calendarDay(text: unknown): string | null {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(text) ? text : null;
}

const hasText = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0;

function inForce(row: RegisterRow, today: string): boolean {
  const a = row.agreement;
  if (a?.kind !== "baa" || a.status !== "signed") return false;
  if (!hasText(a.documentRef) || !hasText(a.confirmedBy)) return false;
  const started = [a.signedOn, a.confirmedOn, a.effectiveOn].every((value) => {
    const day = calendarDay(value);
    return day !== null && day <= today;
  });
  const end = a.expiresOn === undefined ? today : calendarDay(a.expiresOn);
  const covers = Array.isArray(a.covers) ? a.covers : [];
  const covered = ["phi", ...(row.requires ?? [])].every((need) => covers.includes(need));
  return started && end !== null && end >= today && covered;
}

/** Why NOTHING may be sent to this endpoint, ending and stopping included, or null. */
export function endpointDenial(
  use: MediaVendorUse,
  env: EnvLike,
): "ENDPOINT_PROHIBITED" | "ENDPOINT_NOT_AUTHORIZED" | null {
  const target = parseEndpoint(use.endpoint);
  if (!target || MANAGED_MEDIA_DOMAINS.some((d) => inDomain(target.host, d)))
    return "ENDPOINT_PROHIBITED";
  if (isSyntheticOnlyRun(env)) return null;
  const authorized =
    ENCRYPTED_PROTOCOLS.includes(target.protocol) &&
    use.authorizedDomains.some((d) => inDomain(target.host, d));
  return authorized ? null : "ENDPOINT_NOT_AUTHORIZED";
}

/** Why this vendor use may not open media, or null when it is authorized. Evaluated afresh on every call. */
export function vendorDenial(
  use: MediaVendorUse,
  env: EnvLike,
  readRegister: () => string,
  now: Date,
): VendorDenialCode | null {
  const refusedEndpoint = endpointDenial(use, env);
  if (refusedEndpoint) return refusedEndpoint;
  if (isSyntheticOnlyRun(env)) return null;
  if (env.TELEHEALTH_PRODUCTION_PHI_ENABLED !== "true") return "DEPLOYMENT_SWITCH_OFF";
  const rows = registerRows(readRegister);
  if (!rows) return "AGREEMENT_UNREADABLE";
  const today = now.toISOString().slice(0, 10);
  const authorized =
    use.agreementIds.length > 0 &&
    use.agreementIds.every((id) => {
      const matches = rows.filter((row) => row?.id === id);
      return matches.length === 1 && inForce(matches[0] as RegisterRow, today);
    });
  return authorized ? null : "AGREEMENT_NOT_IN_FORCE";
}
