// apps/backend/src/modules/29-external-interfaces/outbound/destination-policy.ts — where the outbound MLLP
// worker may dial, and over what protocol (F-181, #248).
//
// The `external_feed.host` an outbound ORM is sent to is ADMIN-SUPPLIED, and the process holds PHI and cloud
// credentials, so a hostile or mistyped feed must not be able to aim it at the instance-metadata service or
// at the host itself. The address classification (link-local / metadata always refused, loopback and the
// unspecified address in production only) now lives in `@chartwarden/shared/net` so M28's JWKS fetch enforces
// the same rules (#1254). What stays here is M29's own half:
//
//   · `mllp_plain` is cleartext PHI on the wire. It is refused for a real send unless the deployment is NOT
//     production AND explicitly opted in with `M29_ALLOW_MLLP_PLAIN=true` — fail closed, never a silent
//     downgrade. (Env validation separately refuses to BOOT a production deployment that sets the opt-in.)
//   · RFC1918 / ULA private ranges are deliberately ALLOWED: a hospital's lab receiver is usually reached
//     over a private VPN address, so denying them would break the feature's real use. The wrappers below
//     pin `allowPrivate: true` so no M29 caller has to know the shared policy has that switch.
import {
  type DestinationRefusal as AddressRefusal,
  classifyAddress as classifySharedAddress,
  classifyHostname as classifySharedHostname,
} from "@chartwarden/shared/net";

export interface OutboundDestinationPolicy {
  /** `mllp_plain` may be dialled. Only ever true outside production with the explicit opt-in. */
  readonly allowPlain: boolean;
  /** Loopback / unspecified destinations may be dialled. False in production. */
  readonly allowLoopback: boolean;
}

type Env = Readonly<Record<string, string | undefined>>;

/** The single production-mode decision the M29 outbound path uses (mirrors `bootstrap/env.ts`, which
 *  treats only `NODE_ENV === "production"` as production). */
export function isProductionEnv(env: Env): boolean {
  return env.NODE_ENV === "production";
}

export function resolveDestinationPolicy(env: Env): OutboundDestinationPolicy {
  const production = isProductionEnv(env);
  return {
    allowPlain: !production && env.M29_ALLOW_MLLP_PLAIN === "true",
    allowLoopback: !production,
  };
}

/** Short, PHI-free, fixed refusal labels (safe for logs / `detail`). */
export type DestinationRefusal = AddressRefusal | "plain_protocol_refused";

/** null = the protocol is permitted. */
export function checkProtocol(
  protocol: "mllp_tls" | "mllp_plain",
  policy: OutboundDestinationPolicy,
): DestinationRefusal | null {
  return protocol === "mllp_plain" && !policy.allowPlain ? "plain_protocol_refused" : null;
}

/** Classify ONE resolved IP literal. null = acceptable under `policy`. */
export function classifyAddress(
  ip: string,
  policy: OutboundDestinationPolicy,
): DestinationRefusal | null {
  return classifySharedAddress(ip, { allowLoopback: policy.allowLoopback, allowPrivate: true });
}

/** Classify a configured HOSTNAME before resolution (well-known metadata names, `localhost`). */
export function classifyHostname(
  host: string,
  policy: OutboundDestinationPolicy,
): DestinationRefusal | null {
  return classifySharedHostname(host, { allowLoopback: policy.allowLoopback, allowPrivate: true });
}
