// apps/backend/__tests__/authz-membership-org-scope.test.ts — a role is assigned only to a membership of the
// caller's own organisation. A membership id of another tenant and an id that does not exist both answer the
// same 404 and store nothing, so the route is no existence check on other tenants' ids. The in-memory store
// carries no RLS, so its membership registry stands in for "which memberships belong to which organisation".
import {
  createInMemoryEffectivePermissionStore,
  registerEffectivePermissionResolver,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import type { FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { createInMemoryAuditExecutor } from "../src/modules/02-identity/index";
import {
  type AuthzRouteDeps,
  createFixedPermissionResolver,
  createInMemoryAuditorSessionMinter,
  createInMemoryBreakGlassStore,
  createInMemoryComplianceNotifier,
  createInMemoryEngagementStore,
  createInMemoryMembershipRoleStore,
  createInMemoryRoleStore,
  registerAuthorizationRoutes,
} from "../src/modules/03-authorization/index";

const OWN_MEMBERSHIP = "33333333-3333-4333-8333-333333333333";
const FOREIGN_MEMBERSHIP = "44444444-4444-4444-8444-444444444444";
const MISSING_MEMBERSHIP = "55555555-5555-4555-8555-555555555555";
const ADMIN = { "x-test-user": "admin_1", "x-test-org": "org_a", "x-test-roles": "org_admin" };
const ADMIN_PERMISSIONS = ["role.read", "role.manage", "role.assign"];

function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  const org = request.headers["x-test-org"];
  request.context.organizationId = typeof org === "string" ? org : "";
  const roles = request.headers["x-test-roles"];
  request.context.roles = typeof roles === "string" && roles.length > 0 ? roles.split(",") : [];
}

function makeServer() {
  const roles = createInMemoryRoleStore();
  const membershipRoles = createInMemoryMembershipRoleStore({
    memberships: [
      { organizationId: "org_a", membershipId: OWN_MEMBERSHIP },
      { organizationId: "org_b", membershipId: FOREIGN_MEMBERSHIP },
    ],
  });
  const perms = createFixedPermissionResolver([
    { organizationId: "org_a", userId: "admin_1", permissions: ADMIN_PERMISSIONS },
  ]);
  registerEffectivePermissionResolver(
    createInMemoryEffectivePermissionStore([
      {
        orgId: "org_a",
        userId: "admin_1",
        grants: [
          { roleKey: "seed", enabled: true, expiresAt: null, permissionKeys: ADMIN_PERMISSIONS },
        ],
      },
    ]).store,
  );
  const app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
  const deps: AuthzRouteDeps = {
    roles: roles.store,
    membershipRoles: membershipRoles.store,
    breakGlass: createInMemoryBreakGlassStore().store,
    engagements: createInMemoryEngagementStore().store,
    auditorSessions: createInMemoryAuditorSessionMinter().minter,
    notifier: createInMemoryComplianceNotifier().notifier,
    effectivePermissions: perms.resolver,
    audit: createInMemoryAuditExecutor().executor,
    cosignPolicy: async () => false,
    patientExists: async () => true,
  };
  registerAuthorizationRoutes(app, deps);
  return { app, membershipRoles };
}

type Harness = ReturnType<typeof makeServer>;

async function createRole(app: Harness["app"]): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/roles",
    headers: ADMIN,
    payload: {
      key: "synthetic_reader",
      name: "Synthetic reader",
      category: "operations",
      scopeLevel: "organization",
      permissionKeys: ["role.read"],
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json().roleId as string;
}

const assign = (app: Harness["app"], membershipId: string, roleId: string) =>
  app.inject({
    method: "POST",
    url: `/api/v1/memberships/${membershipId}/roles`,
    headers: ADMIN,
    payload: { roleId },
  });

beforeEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
});
afterEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
});

describe("POST /memberships/:id/roles — the membership must belong to the caller's organisation", () => {
  it("assigns the role to a membership of the caller's organisation", async () => {
    const { app, membershipRoles } = makeServer();
    const roleId = await createRole(app);
    const res = await assign(app, OWN_MEMBERSHIP, roleId);
    expect(res.statusCode).toBe(201);
    expect(membershipRoles.grantsFor(OWN_MEMBERSHIP)).toHaveLength(1);
    await app.close();
  });

  it("refuses another organisation's membership as not found and stores nothing", async () => {
    const { app, membershipRoles } = makeServer();
    const roleId = await createRole(app);
    const res = await assign(app, FOREIGN_MEMBERSHIP, roleId);
    expect(res.statusCode).toBe(404);
    expect(membershipRoles.grantsFor(FOREIGN_MEMBERSHIP)).toEqual([]);
    await app.close();
  });

  it("answers a foreign membership id exactly like one that does not exist", async () => {
    const { app } = makeServer();
    const roleId = await createRole(app);
    const foreign = await assign(app, FOREIGN_MEMBERSHIP, roleId);
    const missing = await assign(app, MISSING_MEMBERSHIP, roleId);
    expect(foreign.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(foreign.json().error.code).toBe(missing.json().error.code);
    expect(foreign.json().error.message).toBe(missing.json().error.message);
    await app.close();
  });

  it("does not let a request for another tenant's membership reach the role lookup", async () => {
    const { app } = makeServer();
    // An unknown role id with a foreign membership must not reveal which of the two did not match.
    const foreign = await assign(app, FOREIGN_MEMBERSHIP, "77777777-7777-4777-8777-777777777777");
    const missing = await assign(app, MISSING_MEMBERSHIP, "77777777-7777-4777-8777-777777777777");
    expect(foreign.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(foreign.json().error.code).toBe(missing.json().error.code);
    expect(foreign.json().error.message).toBe(missing.json().error.message);
    // The membership check answers before the role is looked up: the refusal names the membership, not the role.
    expect(foreign.json().error.message).toMatch(/membership/i);
    expect(foreign.json().error.message).not.toMatch(/role/i);
    await app.close();
  });
});
