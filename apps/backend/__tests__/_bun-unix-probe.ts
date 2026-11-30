// apps/backend/__tests__/_bun-unix-probe.ts — run by `bun` (never by vitest) from m02-rust-bridge-on.live.test.ts.
//
// The live suite runs on vitest's Node runtime, where Bun's `fetch(url, { unix })` does not exist, so it hands the bridge a
// node:http transport. This probe runs the PRODUCTION client (`createRustClient` with its default Bun fetch) and the production
// signer against the same socket under the real runtime, and prints the client's result as one JSON line. Test-only.
//
//   env: RUST_SOCKET, RUST_TIMEOUT_MS, CW_ACTOR_SIGNING_KEY_FILE, PROBE_USER, PROBE_ORG
import { createRustClient } from "../src/bootstrap/rust-bridge/client";
import { parseRustBridgeConfig } from "../src/bootstrap/rust-bridge/config";
import { createAssertionSigner } from "../src/bootstrap/rust-bridge/signer";

const path = "/api/v1/me/permissions";
const config = parseRustBridgeConfig({
  RUST_ROUTES: "me-permissions",
  RUST_ROUTE_MODE: "serve",
  RUST_SOCKET: process.env.RUST_SOCKET,
  RUST_TIMEOUT_MS: process.env.RUST_TIMEOUT_MS,
  CW_ACTOR_SIGNING_KEY_FILE: process.env.CW_ACTOR_SIGNING_KEY_FILE,
});
if (!config.signingKey) throw new Error("no signing key");
const assertion = createAssertionSigner(config.signingKey).sign({
  userId: process.env.PROBE_USER as string,
  organizationId: process.env.PROBE_ORG as string,
  sessionId: "probe-session",
  sessionClass: "staff",
  requestId: "probe-request",
  method: "GET",
  path,
});
const result = await createRustClient(config.socketPath, config.timeoutMs).get(path, assertion);
console.log(JSON.stringify(result));
