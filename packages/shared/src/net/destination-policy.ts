// packages/shared/src/net/destination-policy.ts — where an outbound connection to an ADMIN- or PARTNER-supplied
// host may go. Lifted out of M29's `outbound/destination-policy.ts` (F-181, #248) so a second module (M28's
// SMART JWKS fetch, #1254) enforces the SAME classification instead of a copy: modules may not import each
// other's internals under `architecture/.dependency-cruiser.cjs`, and `packages/shared` is a leaf every module
// may use.
//
// The process holds PHI and cloud credentials, so a hostile or mistyped host must not be able to aim it at the
// instance-metadata service, the host itself or (for a public partner endpoint) the internal network.
//
//   · Link-local / metadata addresses (169.254.0.0/16, fe80::/10, the well-known cloud metadata names and
//     addresses) and multicast are refused ALWAYS.
//   · Loopback and the unspecified address are refused unless `allowLoopback` (production sets it false; the
//     live suites and local development dial loopback receivers).
//   · RFC1918 / CGNAT / ULA private ranges are refused unless `allowPrivate`. M29 allows them (a hospital's
//     lab receiver is usually reached over a private VPN address); M28's JWKS host is a PUBLIC partner
//     endpoint, so it does not.
//
// `classify*` are PURE. `resolveDestination` adds the resolve-then-check step: the name is resolved ONCE and
// EVERY answer is checked. A caller must then dial one of the returned addresses ITSELF (`tls.connect` /
// `net.connect` to the address, never the name), so a DNS answer cannot change between the check and the connect.
// Do not rely on a `lookup` hook of an HTTP client for that: production's Bun 1.3.5 mishandles it (see M28's
// `jwks-destination.ts`).
//
// Not an exhaustive IANA special-purpose-registry list: it covers the ranges that reach a cloud metadata
// service, the host or the internal network. Documentation / benchmarking ranges are not routable anyway.
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface DestinationPolicy {
  /** Loopback / unspecified destinations may be dialled. False in production. */
  readonly allowLoopback: boolean;
  /** RFC1918 / CGNAT / ULA destinations may be dialled. False for a public partner endpoint. */
  readonly allowPrivate: boolean;
}

/** Short, PHI-free, fixed refusal labels (safe for logs / `detail`). */
export type DestinationRefusal =
  | "destination_link_local"
  | "destination_metadata_host"
  | "destination_loopback"
  | "destination_unspecified"
  | "destination_multicast"
  | "destination_private";

const METADATA_HOSTNAMES = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);

/** Well-known metadata addresses that sit OUTSIDE 169.254/16: Alibaba, Azure WireServer, legacy Oracle Cloud. */
const METADATA_IPV4 = new Set(["100.100.100.200", "168.63.129.16", "192.0.0.192"]);
/** The IPv6 ones are ULA, so a policy that allows private ranges (M29) would otherwise reach them: AWS, GCP. */
const METADATA_IPV6_GROUPS = [
  [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254],
  [0xfd20, 0x00ce, 0, 0, 0, 0, 0, 0x0254],
];

/** Expand an IPv6 literal (compressed, zoned or with a dotted-IPv4 tail) to its eight 16-bit groups. */
function ipv6Groups(addr: string): number[] | null {
  let text = addr.toLowerCase();
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);
  const tail = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (tail) {
    const [a = 0, b = 0, c = 0, d = 0] = tail.slice(1).map(Number);
    text = `${text.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array<string>(fill).fill("0"), ...rest].map((g) =>
    Number.parseInt(g, 16),
  );
  return groups.length === 8 && groups.every(Number.isInteger) ? groups : null;
}

function classifyIpv4(addr: string, policy: DestinationPolicy): DestinationRefusal | null {
  if (METADATA_IPV4.has(addr)) return "destination_metadata_host";
  const [a = 0, b = 0, c = 0] = addr.split(".").map(Number);
  if (a === 169 && b === 254) return "destination_link_local";
  if (a >= 224) return "destination_multicast";
  if (a === 0) return policy.allowLoopback ? null : "destination_unspecified";
  if (a === 127) return policy.allowLoopback ? null : "destination_loopback";
  const isPrivate =
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 IETF protocol assignments
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking, reused inside some networks
    (a === 100 && b >= 64 && b <= 127);
  if (isPrivate) return policy.allowPrivate ? null : "destination_private";
  return null;
}

function classifyIpv6(addr: string, policy: DestinationPolicy): DestinationRefusal | null {
  const g = ipv6Groups(addr);
  // isIP() said v6 but the expansion failed: fail closed rather than let an odd literal through.
  if (!g) return "destination_unspecified";
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const tailV4 = `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`;
  if (METADATA_IPV6_GROUPS.some((m) => g.every((x, i) => x === m[i]))) {
    return "destination_metadata_host";
  }
  if (g.every((x) => x === 0)) return policy.allowLoopback ? null : "destination_unspecified";
  if (g.slice(0, 7).every((x) => x === 0) && g7 === 1) {
    return policy.allowLoopback ? null : "destination_loopback";
  }
  const zeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  // Forms that CARRY an IPv4 address are judged as that IPv4 address: IPv4-mapped (::ffff:a.b.c.d),
  // IPv4-compatible (::a.b.c.d), NAT64 (64:ff9b::a.b.c.d) and 6to4 (2002:aabb:ccdd::/48).
  if (zeroPrefix && (g5 === 0xffff || g5 === 0)) return classifyIpv4(tailV4, policy);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return classifyIpv4(tailV4, policy);
  }
  if (g0 === 0x2002) return classifyIpv4(`${g1 >> 8}.${g1 & 255}.${g2 >> 8}.${g2 & 255}`, policy);
  // SIIT (::ffff:0:a.b.c.d) is the translated twin of the mapped form.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return classifyIpv4(tailV4, policy);
  }
  // 64:ff9b:1::/48 is the LOCAL-use translation prefix: the IPv4 sits at a prefix-dependent offset, and it is
  // an operator's own gateway, never a public partner endpoint. Treated as private rather than decoded.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) {
    return policy.allowPrivate ? null : "destination_private";
  }
  if ((g0 & 0xffc0) === 0xfe80) return "destination_link_local"; // fe80::/10
  if ((g0 & 0xff00) === 0xff00) return "destination_multicast"; // ff00::/8
  // fc00::/7 (ULA) and the deprecated fec0::/10 (site-local).
  if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfec0) {
    return policy.allowPrivate ? null : "destination_private";
  }
  return null;
}

/** Classify ONE resolved IP literal. null = acceptable under `policy`. */
export function classifyAddress(ip: string, policy: DestinationPolicy): DestinationRefusal | null {
  const addr = ip.trim().toLowerCase();
  const family = isIP(addr);
  if (family === 4) return classifyIpv4(addr, policy);
  if (family === 6) return classifyIpv6(addr, policy);
  return null;
}

/** The host a URL names, as `isIP`/`classifyHostname` expect it (no IPv6 brackets). */
export function hostOfUrl(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "");
}

/** Classify a configured HOSTNAME before resolution (well-known metadata names, `localhost`, IP literals). */
export function classifyHostname(
  host: string,
  policy: DestinationPolicy,
): DestinationRefusal | null {
  const h = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (METADATA_HOSTNAMES.has(h)) return "destination_metadata_host";
  if (isIP(h) !== 0) return classifyAddress(h, policy);
  if (h === "localhost" || h.endsWith(".localhost")) {
    return policy.allowLoopback ? null : "destination_loopback";
  }
  return null;
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

/** DNS seam: the default is `dns.lookup(host, { all: true, verbatim: true })`; tests inject their own. */
export type HostResolver = (host: string) => Promise<readonly ResolvedAddress[]>;

const systemResolver: HostResolver = (host) => dnsLookup(host, { all: true, verbatim: true });

export type ResolvedDestination =
  | { readonly addresses: readonly ResolvedAddress[]; readonly address: string }
  | { readonly refused: DestinationRefusal }
  | { readonly error: Error };

/** Resolve `host` ONCE and enforce the policy on EVERY address it resolves to (a name with one public and one
 *  link-local answer is refused, not "mostly fine"). `address` is the first answer; `addresses` are all of
 *  them, every one checked. A resolver failure is returned as `error`, never thrown. */
export async function resolveDestination(
  host: string,
  policy: DestinationPolicy,
  resolver: HostResolver = systemResolver,
): Promise<ResolvedDestination> {
  const byName = classifyHostname(host, policy);
  if (byName) return { refused: byName };
  const literal = host.trim().replace(/^\[|\]$/g, "");
  const family = isIP(literal);
  if (family !== 0) return { address: literal, addresses: [{ address: literal, family }] };
  try {
    const answers = await resolver(host);
    if (answers.length === 0) {
      return { error: Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }) };
    }
    for (const a of answers) {
      const refusal = classifyAddress(a.address, policy);
      if (refusal) return { refused: refusal };
    }
    return { address: answers[0]!.address, addresses: answers };
  } catch (err) {
    return { error: err instanceof Error ? err : new Error(String(err)) };
  }
}
