// packages/shared/__tests__/destination-policy.test.ts — the destination policy lifted out of M29 (#1254).
// Pure classification and the resolve-then-check step. The dial itself is proven on a real socket, on
// production's runtime, in apps/backend/__tests__/outbound-m28-jwks-wire.test.ts.
import { describe, expect, it, vi } from "vitest";

import {
  type DestinationPolicy,
  type DestinationRefusal,
  type HostResolver,
  classifyAddress,
  classifyHostname,
  hostOfUrl,
  resolveDestination,
} from "../src/net/destination-policy";

const PUBLIC_ONLY: DestinationPolicy = { allowLoopback: false, allowPrivate: false };
const LOOPBACK_OK: DestinationPolicy = { allowLoopback: true, allowPrivate: false };
const PRIVATE_OK: DestinationPolicy = { allowLoopback: false, allowPrivate: true };

describe("classifyAddress — public-only policy", () => {
  const refused: ReadonlyArray<[string, DestinationRefusal]> = [
    ["127.0.0.1", "destination_loopback"],
    ["127.1.2.3", "destination_loopback"],
    ["::1", "destination_loopback"],
    ["0:0:0:0:0:0:0:1", "destination_loopback"], // non-canonical spelling of ::1
    ["0.0.0.0", "destination_unspecified"],
    ["::", "destination_unspecified"],
    ["10.0.0.5", "destination_private"],
    ["172.16.0.1", "destination_private"],
    ["172.31.255.254", "destination_private"],
    ["192.168.1.1", "destination_private"],
    ["100.64.0.1", "destination_private"], // CGNAT
    ["100.127.255.254", "destination_private"],
    ["fc00::1", "destination_private"], // ULA
    ["fd12:3456:789a::1", "destination_private"],
    ["fec0::1", "destination_private"], // deprecated site-local
    ["169.254.169.254", "destination_link_local"],
    ["169.254.0.1", "destination_link_local"],
    ["fe80::1", "destination_link_local"],
    ["febf::1", "destination_link_local"],
    ["fe80::1%eth0", "destination_link_local"],
    ["100.100.100.200", "destination_metadata_host"], // outside 169.254/16, inside CGNAT
    ["fd00:ec2::254", "destination_metadata_host"],
    ["fd00:ec2:0:0:0:0:0:254", "destination_metadata_host"],
    ["168.63.129.16", "destination_metadata_host"], // Azure WireServer, looks public
    ["192.0.0.192", "destination_metadata_host"], // legacy Oracle Cloud metadata
    ["fd20:ce::254", "destination_metadata_host"], // GCP IPv6 metadata (ULA)
    ["192.0.0.5", "destination_private"], // 192.0.0.0/24
    ["198.18.0.1", "destination_private"], // 198.18.0.0/15
    ["198.19.255.255", "destination_private"],
    ["224.0.0.1", "destination_multicast"],
    ["255.255.255.255", "destination_multicast"],
    ["ff02::1", "destination_multicast"],
    // An embedded IPv4 address is judged as that IPv4 address.
    ["::ffff:127.0.0.1", "destination_loopback"],
    ["::ffff:7f00:1", "destination_loopback"],
    ["::ffff:10.0.0.1", "destination_private"],
    ["::ffff:169.254.169.254", "destination_link_local"],
    ["64:ff9b::a9fe:a9fe", "destination_link_local"], // NAT64 of 169.254.169.254
    ["::a9fe:a9fe", "destination_link_local"], // IPv4-compatible
    ["::7f00:2", "destination_loopback"],
    ["2002:a9fe:a9fe::1", "destination_link_local"], // 6to4 of 169.254.169.254
    ["2002:0a00:0001::1", "destination_private"], // 6to4 of 10.0.0.1
    ["::ffff:0:a00:1", "destination_private"], // SIIT of 10.0.0.1
    ["0:0:0:0:ffff:0:a9fe:a9fe", "destination_link_local"], // SIIT of 169.254.169.254
    ["64:ff9b:1::a00:1", "destination_private"], // local-use NAT64 prefix
  ];
  it.each(refused)("refuses %s as %s", (ip, expected) => {
    expect(classifyAddress(ip, PUBLIC_ONLY)).toBe(expected);
  });

  it.each([
    "8.8.8.8",
    "93.184.216.34",
    "172.15.255.255", // just below 172.16/12
    "172.32.0.1", // just above it
    "100.63.255.255", // just below 100.64/10
    "100.128.0.1", // just above it
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808", // NAT64 of 8.8.8.8
    "2002:0808:0808::1", // 6to4 of 8.8.8.8
    "::808:808", // IPv4-compatible 8.8.8.8
    "::ffff:0:808:808", // SIIT of 8.8.8.8
    "198.17.255.255", // just below 198.18/15
    "198.20.0.1", // just above it
    "192.0.1.1", // just above 192.0.0.0/24
  ])("accepts the public address %s", (ip) => {
    expect(classifyAddress(ip, PUBLIC_ONLY)).toBeNull();
  });
});

describe("classifyAddress — the policy switches", () => {
  it("allowLoopback admits loopback and unspecified but never link-local or metadata", () => {
    expect(classifyAddress("127.0.0.1", LOOPBACK_OK)).toBeNull();
    expect(classifyAddress("::1", LOOPBACK_OK)).toBeNull();
    expect(classifyAddress("0.0.0.0", LOOPBACK_OK)).toBeNull();
    expect(classifyAddress("169.254.169.254", LOOPBACK_OK)).toBe("destination_link_local");
    expect(classifyAddress("100.100.100.200", LOOPBACK_OK)).toBe("destination_metadata_host");
    expect(classifyAddress("10.0.0.5", LOOPBACK_OK)).toBe("destination_private");
  });

  it("allowPrivate admits RFC1918 / CGNAT / ULA but never link-local, metadata or loopback", () => {
    expect(classifyAddress("10.0.0.5", PRIVATE_OK)).toBeNull();
    expect(classifyAddress("192.168.1.1", PRIVATE_OK)).toBeNull();
    expect(classifyAddress("fd12::1", PRIVATE_OK)).toBeNull();
    expect(classifyAddress("169.254.169.254", PRIVATE_OK)).toBe("destination_link_local");
    expect(classifyAddress("100.100.100.200", PRIVATE_OK)).toBe("destination_metadata_host");
    expect(classifyAddress("168.63.129.16", PRIVATE_OK)).toBe("destination_metadata_host");
    expect(classifyAddress("fd20:ce::254", PRIVATE_OK)).toBe("destination_metadata_host"); // ULA, still metadata
    expect(classifyAddress("198.18.0.1", PRIVATE_OK)).toBeNull();
    expect(classifyAddress("127.0.0.1", PRIVATE_OK)).toBe("destination_loopback");
  });
});

describe("classifyHostname", () => {
  it.each([
    ["metadata.google.internal", "destination_metadata_host"],
    ["METADATA.GOOG.", "destination_metadata_host"], // case and trailing dot
    ["instance-data", "destination_metadata_host"],
    ["localhost", "destination_loopback"],
    ["api.localhost", "destination_loopback"],
    ["[::1]", "destination_loopback"], // bracketed literal
    ["169.254.169.254", "destination_link_local"], // a literal is classified as an address
    ["10.1.2.3", "destination_private"],
  ])("refuses %s as %s", (host, expected) => {
    expect(classifyHostname(host, PUBLIC_ONLY)).toBe(expected);
  });

  it("leaves an ordinary name to resolution", () => {
    expect(classifyHostname("partner.example.test", PUBLIC_ONLY)).toBeNull();
  });

  it("sees through numeric spellings once the URL parser has normalised them", () => {
    for (const raw of ["https://2130706433/", "https://0x7f.1/", "https://[::ffff:7f00:1]/"]) {
      expect(classifyHostname(hostOfUrl(new URL(raw)), PUBLIC_ONLY)).toBe("destination_loopback");
    }
  });
});

const answers = (...addrs: string[]): HostResolver =>
  vi.fn(async () => addrs.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));

describe("resolveDestination", () => {
  it("resolves once and returns every checked address, the first as `address`", async () => {
    const resolver = answers("8.8.8.8", "2606:4700:4700::1111");
    const out = await resolveDestination("partner.example.test", PUBLIC_ONLY, resolver);
    expect(out).toMatchObject({ address: "8.8.8.8" });
    expect("addresses" in out && out.addresses).toHaveLength(2);
    expect(resolver).toHaveBeenCalledTimes(1);
  });

  it("refuses a name whose answers include one non-public address (not 'mostly fine')", async () => {
    const out = await resolveDestination(
      "partner.example.test",
      PUBLIC_ONLY,
      answers("8.8.8.8", "169.254.169.254"),
    );
    expect(out).toEqual({ refused: "destination_link_local" });
  });

  it("refuses a name that resolves to a private address under a public-only policy", async () => {
    const out = await resolveDestination("p.example.test", PUBLIC_ONLY, answers("10.0.0.5"));
    expect(out).toEqual({ refused: "destination_private" });
  });

  it("refuses a well-known metadata name or a literal without resolving anything", async () => {
    const resolver = answers("8.8.8.8");
    expect(await resolveDestination("metadata.google.internal", PUBLIC_ONLY, resolver)).toEqual({
      refused: "destination_metadata_host",
    });
    expect(await resolveDestination("127.0.0.1", PUBLIC_ONLY, resolver)).toEqual({
      refused: "destination_loopback",
    });
    expect(resolver).not.toHaveBeenCalled();
  });

  it("accepts a public literal as-is without resolving", async () => {
    const resolver = answers("169.254.169.254");
    const out = await resolveDestination("8.8.8.8", PUBLIC_ONLY, resolver);
    expect(out).toMatchObject({ address: "8.8.8.8" });
    expect(resolver).not.toHaveBeenCalled();
  });

  it("returns a resolver failure or an empty answer as `error`, never thrown", async () => {
    const failing: HostResolver = async () => {
      throw Object.assign(new Error("boom"), { code: "EAI_AGAIN" });
    };
    expect(await resolveDestination("p.example.test", PUBLIC_ONLY, failing)).toMatchObject({
      error: { code: "EAI_AGAIN" },
    });
    expect(await resolveDestination("p.example.test", PUBLIC_ONLY, answers())).toMatchObject({
      error: { code: "ENOTFOUND" },
    });
  });
});
