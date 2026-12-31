// CW-AC-07 — the composition root's bridge wiring, read from `apps/backend/src/index.ts`. Bound is not computing: the live suite
// (m02-rust-bridge-on.live.test.ts) builds the bridge the way index.ts does, so this proves index.ts still does it that way and
// hands it to the real route mount, which the live suite cannot reach (importing index.ts does not run the composition root).
// Cheap and offline; it reads text, so it names the calls, not their formatting.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const INDEX = readFileSync(join(__dirname, "../src/index.ts"), "utf8");
const squash = (s: string) => s.replace(/\s+/g, " ");

describe("CW-AC-07 composition-root wiring of the Rust bridge", () => {
  it("reads its configuration from the process environment once at boot, before anything is served, and fails closed", () => {
    expect(squash(INDEX)).toContain("const rustBridgeConfig = parseRustBridgeConfig(process.env);");
    expect(INDEX).toContain("delete process.env.CW_ACTOR_SIGNING_KEY;");
    expect(squash(INDEX)).toContain(
      "const rustSigner = rustBridgeConfig.signingKey ? createAssertionSigner(rustBridgeConfig.signingKey) : undefined;",
    );
    expect(squash(INDEX)).toContain(
      "const rustClient = createRustClient(rustBridgeConfig.socketPath, rustBridgeConfig.timeoutMs);",
    );
  });

  it("hands the bridge built from that config, signer and client to the real authorization route mount, and only when the route is on", () => {
    const at = INDEX.indexOf("mountAuthorizationRoutes(\n");
    expect(at).toBeGreaterThanOrEqual(0);
    const region = squash(INDEX.slice(at, at + 4000));
    const ternary =
      'rustBridgeConfig.routes.has("me-permissions") && rustSigner ? createMePermissionsBridge({ config: rustBridgeConfig, signer: rustSigner, client: rustClient,';
    const inCall = region.indexOf(ternary);
    expect(inCall).toBeGreaterThan(0);
    // still inside the call: no line of its own closes the statement before the bridge argument, and only
    // plain `identifier ?? undefined` arguments (the synthetic-access hooks) may follow it before the call closes
    const raw = INDEX.slice(at, at + 4000);
    expect(raw.slice(0, raw.indexOf("rustBridgeConfig.routes.has"))).not.toMatch(/^\s*\);$/m);
    expect(region.slice(inCall)).toMatch(/\}\) : undefined(?:, \w+ \?\? undefined)*,? \);/);
  });

  it("runs the daily parity sweep only when RUST_PARITY_SWEEP is on, with the sweep's own job id on the audited enumerator", () => {
    const at = INDEX.indexOf("if (rustBridgeConfig.sweepEnabled && !listenerProcess");
    expect(at).toBeGreaterThanOrEqual(0);
    const head = squash(INDEX.slice(at, at + 4000));
    expect(head).toContain("jobId: RUST_PARITY_SWEEP_JOB_ID");
    expect(head).toContain("auditBypass: m34PlatformBypassAuditor");
    expect(head).toContain("runParitySweep({");
    expect(head).toContain("signer: rustSigner");
    expect(head).toContain("client: rustClient");
    expect(squash(INDEX)).toContain(
      "if (platformDbHandle && rustBridgeConfig.sweepEnabled) registerPlatformJob(RUST_PARITY_SWEEP_JOB_ID);",
    );
  });

  it("applies the assertion-header hygiene as the first hook of every server, bridge on or off", () => {
    const bootstrap = readFileSync(join(__dirname, "../src/bootstrap/index.ts"), "utf8");
    const hygiene = bootstrap.indexOf("applyAssertionHeaderHygiene(app);");
    expect(hygiene).toBeGreaterThanOrEqual(0);
    const hooksBefore = [...bootstrap.matchAll(/app\.addHook\(/g)].filter(
      (m) => (m.index ?? 0) < hygiene,
    );
    expect(hooksBefore).toEqual([]);
  });
});
