/**
 * A route whose response carries a one-time credential (a generated temporary password, an invitation
 * link, an API key shown once) must not have that response kept by the Idempotency-Key middleware: it keeps the claim
 * (the double-submit fence) and stores no body, so a retry is refused rather than answered with the credential.
 *
 * The registrars are run for real against a recording app, so this asserts the config the server will actually boot
 * with. A route that is renamed or removed fails here (it would otherwise drop out of the check silently), and a file
 * under a `routes/` directory that names a secret-bearing response field without being declared below fails too.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import Fastify, { type FastifyInstance, type RouteOptions } from "fastify";
import { describe, expect, it } from "vitest";
import { registerCredentialRoutes } from "../src/modules/02-identity/routes/credential-routes";
import { registerIdentityRoutes } from "../src/modules/02-identity/routes/identity-routes";
import { registerAdminClientRoutes } from "../src/modules/28-fhir/routes/admin-clients.routes";
import { registerPortalAdminRoutes } from "../src/modules/31-portal/routes/admin.routes";
import { registerAlarmIngestRoutes } from "../src/modules/36-messaging/routes/alarm-ingest-routes";
import { registerExternalShareRoutes } from "../src/modules/36-messaging/routes/external-share-routes";
import { registerFamilyRoutes } from "../src/modules/36-messaging/routes/family-routes";

/** Method + route template of every route that can answer with a credential the caller sees once. */
const ONE_TIME_SECRET_ROUTES: readonly string[] = [
  // generated temporary password
  "POST /api/v1/orgs/:orgId/users",
  "POST /api/v1/orgs/:orgId/users/:userId/password-reset",
  "POST /api/v1/platform/users/:userId/password-reset",
  // invitation link (a bearer credential)
  "POST /api/v1/orgs/:id/invitations",
  "POST /api/v1/orgs/:id/invitations/:invId/resend",
  "POST /api/v1/admin/portal-invitations",
  "POST /api/v1/admin/portal-accounts/:id/invite-bereaved",
  // FHIR client API key
  "POST /api/v1/fhir/clients",
  "POST /api/v1/fhir/clients/:id/credentials/rotate",
  // alarm-source signing secret
  "POST /api/v1/messaging/alarm-sources",
  "POST /api/v1/messaging/alarm-sources/:id/rotate-secret",
  // external-share and family invitation token with its verification code
  "POST /api/v1/messaging/external-shares",
  "POST /api/v1/messaging/external-shares/:id/reissue",
  "POST /api/v1/messaging/family/invitations",
];

/** Response fields that carry such a credential. A file naming one under a `routes/` directory must be listed below. */
const SECRET_FIELD =
  /\b(temporaryPassword|inviteUrl|plaintextSecret|inviteToken|verificationCode|AlarmSourceCredentialResponseSchema)\b/;
const FILES_NAMING_A_SECRET_FIELD: readonly string[] = [
  "modules/02-identity/routes/credential-routes.ts",
  "modules/02-identity/routes/identity-routes.ts",
  "modules/02-identity/routes/identity-typebox.ts",
  "modules/28-fhir/routes/store-drizzle.ts",
  "modules/28-fhir/routes/store.ts",
  "modules/31-portal/routes/admin.routes.ts",
  "modules/31-portal/routes/portal-typebox.ts",
  "modules/36-messaging/routes/alarm-ingest-routes.ts",
  "modules/36-messaging/routes/alarm-ingest-typebox.ts",
  "modules/36-messaging/routes/external-share-typebox.ts",
  "modules/36-messaging/routes/family-typebox.ts",
];

const SRC = join(__dirname, "..", "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

function recordRoutes(register: (app: FastifyInstance) => void): RouteOptions[] {
  const app = Fastify();
  const routes: RouteOptions[] = [];
  app.addHook("onRoute", (route) => {
    routes.push(route);
  });
  register(app);
  return routes;
}

const registered: RouteOptions[] = [
  ...recordRoutes((app) => registerCredentialRoutes(app, {} as never)),
  ...recordRoutes((app) => registerIdentityRoutes(app, {} as never)),
  ...recordRoutes((app) => registerAdminClientRoutes(app, {} as never)),
  ...recordRoutes((app) => registerPortalAdminRoutes(app, { store: {} } as never)),
  ...recordRoutes((app) =>
    registerAlarmIngestRoutes(app, { service: {}, inboundRoute: false } as never),
  ),
  ...recordRoutes((app) =>
    registerExternalShareRoutes(app, { service: {}, partnerRoutes: false } as never),
  ),
  ...recordRoutes((app) => registerFamilyRoutes(app, { service: {} } as never)),
];

const registeredKeys = new Map<string, RouteOptions>(
  registered.flatMap((route) =>
    [route.method]
      .flat()
      .map((method): [string, RouteOptions] => [`${method} ${route.url}`, route]),
  ),
);

describe("one-time secret routes opt out of idempotent response replay", () => {
  it.each(ONE_TIME_SECRET_ROUTES)("%s is registered and refuses to replay its response", (key) => {
    const route = registeredKeys.get(key);
    expect(route, `${key} is not registered; update ONE_TIME_SECRET_ROUTES`).toBeDefined();
    const config = (route?.config ?? {}) as {
      idempotencyReplayMode?: string;
      noIdempotencyCapture?: boolean;
    };
    expect(
      config.idempotencyReplayMode === "conflict" || config.noIdempotencyCapture === true,
      `${key} returns a one-time credential: set config.idempotencyReplayMode = "conflict"`,
    ).toBe(true);
  });

  it("every file under a routes/ directory that names a secret response field is declared", () => {
    const naming = sourceFiles(SRC)
      .filter((path) => path.includes("/routes/"))
      .filter((path) => SECRET_FIELD.test(readFileSync(path, "utf8")))
      .map((path) => relative(SRC, path))
      .sort();
    expect(naming).toEqual([...FILES_NAMING_A_SECRET_FIELD].sort());
  });
});
