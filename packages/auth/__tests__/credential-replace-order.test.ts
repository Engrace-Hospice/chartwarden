import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { haveIBeenPwned, username } from "better-auth/plugins";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createIdentityCredentialAdmin,
  credentialAdminPlugin,
} from "../src/identity/credential-admin";

// #1427: the caller's `beforeWrite` runs only once the new password is certain to be written.
const REPLACE = "/_chartwarden-internal/replace-identity-password";

async function fixture() {
  const db: Record<string, Record<string, unknown>[]> = {
    user: [],
    account: [],
    session: [],
    verification: [],
  };
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "test-secret-test-secret-test-secret-00",
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true, minPasswordLength: 12 },
    plugins: [credentialAdminPlugin(), username(), haveIBeenPwned({ paths: [REPLACE] })],
  });
  const credentials = createIdentityCredentialAdmin(auth as never);
  const { userId } = await credentials.provision({
    name: "Jane Smith",
    username: "jsmith",
    email: null,
    password: "Original-Password-123!",
  });
  const storedHash = () => db.account?.[0]?.password;
  return { credentials, userId, storedHash };
}

const breachService = (response: () => Promise<Response>) => vi.stubGlobal("fetch", response);

describe("replacePassword ordering", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("runs beforeWrite before the new hash is stored", async () => {
    const f = await fixture();
    const original = f.storedHash();
    breachService(async () => new Response(""));
    const beforeWrite = vi.fn(async () => {
      expect(f.storedHash()).toBe(original);
    });
    await f.credentials.replacePassword(f.userId, "Replacement-Password-456!", beforeWrite);
    expect(beforeWrite).toHaveBeenCalledOnce();
    expect(f.storedHash()).not.toBe(original);
  });

  it.each([
    ["a too-short password", "short", async () => new Response("")],
    [
      "an unreachable breach check",
      "Replacement-Password-456!",
      async (): Promise<Response> => {
        throw new TypeError("fetch failed");
      },
    ],
    [
      "a breach check error response",
      "Replacement-Password-456!",
      async () => new Response("", { status: 503 }),
    ],
  ])("skips beforeWrite and keeps the password on %s", async (_name, password, response) => {
    const f = await fixture();
    const original = f.storedHash();
    breachService(response);
    const beforeWrite = vi.fn(async () => undefined);
    await expect(f.credentials.replacePassword(f.userId, password, beforeWrite)).rejects.toThrow();
    expect(beforeWrite).not.toHaveBeenCalled();
    expect(f.storedHash()).toBe(original);
  });

  it("keeps the password when beforeWrite refuses, surfacing its error", async () => {
    const f = await fixture();
    const original = f.storedHash();
    breachService(async () => new Response(""));
    const refusal = new Error("user not found");
    await expect(
      f.credentials.replacePassword(f.userId, "Replacement-Password-456!", async () => {
        throw refusal;
      }),
    ).rejects.toBe(refusal);
    expect(f.storedHash()).toBe(original);
  });
});
