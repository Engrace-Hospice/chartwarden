import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EPISODE_ALERT_API_KEY_ENV,
  EPISODE_ALERT_BASE_URL_ENV,
  createEpisodeAlertTransportFromEnv,
} from "../clearinghouse/episode-alert-transport";
import {
  EPISODE_ALERT_DDE_API_KEY_ENV,
  EPISODE_ALERT_DDE_BASE_URL_ENV,
  createEpisodeAlertDdeProviderFromEnv,
} from "../dde/episode-alert-dde-provider";
import { SYNTHETIC_ORIGIN } from "../testing/synthetic-channel";
import { ChannelRefusal, assessBinding, assessProfile } from "./contract";
import {
  EPISODE_ALERT_DDE_CHANNEL,
  EPISODE_ALERT_ELIGIBILITY_CHANNEL,
} from "./episode-alert-channel-profiles";

const CHANNELS = [EPISODE_ALERT_ELIGIBILITY_CHANNEL, EPISODE_ALERT_DDE_CHANNEL] as const;

// TRIPWIRE (CW-TX-04). These tests state that no Episode Alert channel is qualified. A change that qualifies one must be
// reviewed by a person and, in the same change: fill the profile from the vendor's written answers, move that adapter's
// send path onto createGuardedChannel, prove the TLS floor with a live handshake suite, flip the vendor's row in
// compliance/vendor-agreements.yaml, update the CW-TX-04 row in compliance/controls.yaml and then edit this file.
describe("the Episode Alert channels are unqualified: every vendor fact is unknown", () => {
  it.each(CHANNELS)("$channelId declares nothing the vendor has not confirmed", (channel) => {
    expect(channel.approvedOrigin).toBeNull();
    expect(channel.tlsMinVersion).toBeNull();
    expect(channel.certificatePin).toBeNull();
    expect(channel.authMethod).toBeNull();
    expect(channel.credentialStorage).toBeNull();
    expect(channel.replayProtection).toBeNull();
    expect(channel.payloadFieldAllowlist).toEqual([]);
    expect(channel.nonPhiFields).toEqual([]);
    expect(channel.allowedOperations).toEqual([]);
    expect(channel.qualification).toBeNull();
  });

  // The profile only DECLARES security facts; the adapters' send paths do not yet run through createGuardedChannel (their wire is
  // unknown). So a profile qualified without that adoption would let an adapter send on plain fetch with no TLS declaration,
  // no allowlist and no audit row. This fails the moment that happens; today it passes because both profiles are unqualified.
  // The source check is a HEURISTIC, not a data-flow proof: it strips comments, then requires a createGuardedChannel call and
  // no direct fetch member left in the adapter.
  function sendsThroughGuard(source: string): boolean {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    return /createGuardedChannel\(/.test(code) && !/\b(?:fetchImpl|doFetch|fetch\()/.test(code);
  }

  it("the adoption check can fail: a comment, an import or a leftover direct fetch does not count", () => {
    expect(sendsThroughGuard("// createGuardedChannel(\nconst x = 1;")).toBe(false);
    expect(sendsThroughGuard('import { createGuardedChannel } from "x";\nthis.fetchImpl(u);')).toBe(
      false,
    );
    expect(sendsThroughGuard("createGuardedChannel(deps); await fetch(u);")).toBe(false);
    expect(sendsThroughGuard("const c = createGuardedChannel(deps); await c.send(r);")).toBe(true);
  });

  it.each([
    {
      channel: EPISODE_ALERT_ELIGIBILITY_CHANNEL,
      adapterPath: "../clearinghouse/episode-alert-transport.ts",
    },
    { channel: EPISODE_ALERT_DDE_CHANNEL, adapterPath: "../dde/episode-alert-dde-provider.ts" },
  ])(
    "$channel.channelId: a qualified profile requires its adapter to send through createGuardedChannel",
    ({ channel, adapterPath }) => {
      if (assessProfile(channel).length > 0) return; // unqualified: nothing can bind or send
      const source = readFileSync(new URL(adapterPath, import.meta.url), "utf8");
      expect(sendsThroughGuard(source)).toBe(true);
    },
  );

  it.each(CHANNELS)(
    "$channelId is refused by the contract and cannot be bound anywhere",
    (channel) => {
      expect(assessProfile(channel)).toEqual([
        ChannelRefusal.NOT_QUALIFIED,
        ChannelRefusal.ORIGIN_NOT_APPROVED,
        ChannelRefusal.TLS_FLOOR,
        ChannelRefusal.CERT_PIN_UNDECIDED,
        ChannelRefusal.AUTH_METHOD,
        ChannelRefusal.CREDENTIAL_STORAGE,
        ChannelRefusal.REPLAY_PROTECTION,
        ChannelRefusal.PAYLOAD_ALLOWLIST,
      ]);
      expect(assessBinding(channel, SYNTHETIC_ORIGIN)).toContain(ChannelRefusal.ORIGIN_MISMATCH);
    },
  );

  it("the two channels are distinct surfaces with their own ids and frozen profiles", () => {
    expect(EPISODE_ALERT_ELIGIBILITY_CHANNEL.channelId).not.toBe(
      EPISODE_ALERT_DDE_CHANNEL.channelId,
    );
    for (const channel of CHANNELS) {
      expect(Object.isFrozen(channel)).toBe(true);
      expect(Object.isFrozen(channel.payloadFieldAllowlist)).toBe(true);
      expect(Object.isFrozen(channel.nonPhiFields)).toBe(true);
      expect(Object.isFrozen(channel.allowedOperations)).toBe(true);
    }
  });

  it("the profile file names no URL, host or key (the payload mapping is unknown)", () => {
    const source = readFileSync(
      new URL("./episode-alert-channel-profiles.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/https?:\/\//i);
    expect(source).not.toMatch(/episodealert\.com/i);
  });
});

describe("the adapter factories refuse on the contract, and say why", () => {
  it("eligibility: refuses with the unmet transmission-security requirements named", () => {
    let message = "";
    try {
      createEpisodeAlertTransportFromEnv({
        [EPISODE_ALERT_API_KEY_ENV]: "synthetic-key-not-a-credential",
        [EPISODE_ALERT_BASE_URL_ENV]: SYNTHETIC_ORIGIN,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/wire and approved API destination are unverified/);
    expect(message).toContain("payload mapping verified: false");
    expect(message).toContain(ChannelRefusal.NOT_QUALIFIED);
    expect(message).toContain(ChannelRefusal.ORIGIN_NOT_APPROVED);
    expect(message).not.toContain("synthetic-key-not-a-credential");
  });

  it("DDE: refuses with the unmet transmission-security requirements named", () => {
    let message = "";
    try {
      createEpisodeAlertDdeProviderFromEnv({
        [EPISODE_ALERT_DDE_API_KEY_ENV]: "synthetic-key-not-a-credential",
        [EPISODE_ALERT_DDE_BASE_URL_ENV]: SYNTHETIC_ORIGIN,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/wire format and approved API destination are unverified/);
    expect(message).toContain("payload mapping verified: false");
    expect(message).toContain(ChannelRefusal.TLS_FLOOR);
    expect(message).not.toContain("synthetic-key-not-a-credential");
  });

  it("nothing is bound when no environment is supplied either", () => {
    expect(() => createEpisodeAlertTransportFromEnv({})).toThrow(/cannot be bound/);
    expect(() => createEpisodeAlertDdeProviderFromEnv({})).toThrow(/cannot be bound/);
  });
});
