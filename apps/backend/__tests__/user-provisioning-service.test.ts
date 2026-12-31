import type { NewAuditEvent } from "@chartwarden/audit";
import { describe, expect, it, vi } from "vitest";
import {
  type CredentialLifecycleStore,
  createUserProvisioningService,
} from "../src/modules/02-identity/credential-lifecycle";
import type { MembershipRecord } from "../src/modules/02-identity/identity-ports";
import {
  createInMemoryMembershipRepository,
  createInMemorySessionWriter,
} from "../src/modules/02-identity/identity-ports";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const ACTOR = "33333333-3333-4333-8333-333333333333";
const auditContext = { organizationId: ORG, userId: ACTOR, correlationId: "test" } as const;

function fixture(
  overrides: Partial<CredentialLifecycleStore> = {},
  membershipSeed: MembershipRecord[] = [],
) {
  const memberships = createInMemoryMembershipRepository(membershipSeed);
  const sessions = createInMemorySessionWriter();
  const auditRows: NewAuditEvent[] = [];
  const lifecycle: CredentialLifecycleStore = {
    organizationName: vi.fn(async () => "Hospice"),
    validateLocations: vi.fn(async () => true),
    state: vi.fn(async () => ({
      state: "password_change_required" as const,
      reason: "admin_reset",
      version: 4,
      emailVerified: false,
    })),
    requirePasswordChange: vi.fn(async () => 4),
    restoreCredentialState: vi.fn(async () => undefined),
    completePasswordChange: vi.fn(async () => true),
    tenantResetEligibility: vi.fn(async () => "eligible" as const),
    ...overrides,
  };
  const credentials = {
    provision: vi.fn(async () => ({ userId: USER })),
    replacePassword: vi.fn(async () => undefined),
    deleteProvisionedIdentity: vi.fn(async () => undefined),
    changeOwnPassword: vi.fn(async () => undefined),
  };
  const roleGuard = { assertProposable: vi.fn(async () => undefined) };
  const roleAttacher = {
    attach: vi.fn(async () => ({ attached: ["clinical_rn"], unresolved: [] as string[] })),
  };
  const service = createUserProvisioningService({
    credentials,
    lifecycle,
    memberships: memberships.repo,
    sessions: sessions.writer,
    roles: { resolveKeys: vi.fn(async () => ["clinical_rn"]) },
    roleGuard,
    roleAttacher,
    audit: {
      insert: () => ({
        values: async (row: NewAuditEvent) => {
          auditRows.push(row);
        },
      }),
    },
  });
  return {
    service,
    credentials,
    lifecycle,
    roleGuard,
    roleAttacher,
    memberships,
    sessions,
    auditRows,
  };
}

describe("direct user provisioning and credential lifecycle", () => {
  it("creates one global credential, tenant membership and ceiling-checked role set with null email", async () => {
    const f = fixture();
    const result = await f.service.provision({
      organizationId: ORG,
      actorUserId: ACTOR,
      name: "Jane Smith",
      username: "jsmith",
      email: null,
      temporaryPassword: "Temporary-Password-123!",
      roleIds: ["role-1"],
      defaultLocationIds: [],
      auditContext,
    });
    expect(result).toMatchObject({
      userId: USER,
      email: null,
      credentialState: "password_change_required",
    });
    expect(f.credentials.provision).toHaveBeenCalledWith(expect.objectContaining({ email: null }));
    expect(f.roleGuard.assertProposable).toHaveBeenCalledBefore(f.roleAttacher.attach);
    expect(f.memberships.all()).toHaveLength(1);
    expect(f.auditRows.at(-1)?.eventType).toBe("m2.user.provisioned");
  });

  it("compensates the membership and identity when role attachment is incomplete", async () => {
    const f = fixture();
    f.roleAttacher.attach.mockResolvedValueOnce({ attached: [], unresolved: ["clinical_rn"] });
    await expect(
      f.service.provision({
        organizationId: ORG,
        actorUserId: ACTOR,
        name: "Jane Smith",
        username: "jsmith",
        email: null,
        temporaryPassword: "Temporary-Password-123!",
        roleIds: ["role-1"],
        defaultLocationIds: [],
        auditContext,
      }),
    ).rejects.toMatchObject({ code: "ROLE_ASSIGNMENT_FAILED" });
    expect(f.memberships.all()).toHaveLength(0);
    expect(f.credentials.deleteProvisionedIdentity).toHaveBeenCalledWith(USER);
  });

  it("rejects a tenant reset for a shared global identity without mutating its password", async () => {
    const f = fixture({ tenantResetEligibility: vi.fn(async () => "shared_identity" as const) });
    await expect(
      f.service.resetPassword({
        organizationId: ORG,
        actorUserId: ACTOR,
        targetUserId: USER,
        temporaryPassword: "Temporary-Password-123!",
        auditContext,
      }),
    ).rejects.toMatchObject({ code: "SHARED_IDENTITY_RESET_RESTRICTED", statusCode: 403 });
    expect(f.credentials.replacePassword).not.toHaveBeenCalled();
  });

  describe.each(["resetPassword", "resetPasswordGlobally"] as const)("%s", (path) => {
    const input = {
      organizationId: ORG,
      actorUserId: ACTOR,
      targetUserId: USER,
      temporaryPassword: "Temporary-Password-123!",
      auditContext,
    };
    type Credential = NonNullable<Awaited<ReturnType<CredentialLifecycleStore["state"]>>>;
    const active: Credential = { state: "active", reason: null, version: 2, emailVerified: true };

    function stateful(initial: Credential = active) {
      let credential = initial;
      const f = fixture({
        state: vi.fn(async () => credential),
        requirePasswordChange: vi.fn(async (_userId: string, reason: string) => {
          credential = {
            state: "password_change_required",
            reason,
            version: credential.version + 1,
            emailVerified: false,
          };
          return credential.version;
        }),
        restoreCredentialState: vi.fn(
          async (_userId: string, previous: Credential, flaggedVersion: number) => {
            if (credential.version === flaggedVersion) credential = previous;
          },
        ),
      });
      return { ...f, credential: () => credential };
    }

    const breachCheckDown = Object.assign(
      new Error("Failed to check password. Please try again."),
      {
        body: { message: "Failed to check password. Please try again." },
      },
    );

    it.each([
      ["a compromised password", { body: { code: "PASSWORD_COMPROMISED" } }],
      ["a too-short password", { body: { code: "PASSWORD_TOO_SHORT" } }],
      ["an unreachable breach check", breachCheckDown],
      ["a missing password account", { body: { code: "CREDENTIAL_ACCOUNT_NOT_FOUND" } }],
    ])("restores the credential state after %s", async (_name, error) => {
      const f = stateful();
      f.credentials.replacePassword.mockRejectedValueOnce(error);
      await expect(f.service[path](input)).rejects.toBeDefined();
      expect(f.credential()).toEqual(active);
      expect(f.auditRows).toHaveLength(0);
    });

    it("keeps an earlier required change as it was", async () => {
      const earlier: Credential = {
        state: "password_change_required",
        reason: "admin_provisioned",
        version: 1,
        emailVerified: false,
      };
      const f = stateful(earlier);
      f.credentials.replacePassword.mockRejectedValueOnce(breachCheckDown);
      await expect(f.service[path](input)).rejects.toBe(breachCheckDown);
      expect(f.credential()).toEqual(earlier);
    });

    it("keeps the flag when the failure does not show that nothing was stored", async () => {
      const f = stateful();
      f.credentials.replacePassword.mockRejectedValueOnce(new Error("connection terminated"));
      await expect(f.service[path](input)).rejects.toThrow("connection terminated");
      expect(f.credential()).toMatchObject({ state: "password_change_required", version: 3 });
    });

    it("does not undo a reset that landed in between", async () => {
      const f = stateful();
      vi.mocked(f.lifecycle.state).mockResolvedValueOnce({ ...active, version: 1 });
      f.credentials.replacePassword.mockRejectedValueOnce(breachCheckDown);
      await expect(f.service[path](input)).rejects.toBe(breachCheckDown);
      expect(f.credential().state).toBe("password_change_required");
    });

    it("flags the user and audits the new credential version on success", async () => {
      const f = stateful();
      await expect(f.service[path](input)).resolves.toEqual({ sessionsRevoked: true });
      expect(f.credential()).toEqual({
        state: "password_change_required",
        reason: "admin_reset",
        version: 3,
        emailVerified: false,
      });
      expect(f.auditRows.at(-1)).toMatchObject({
        eventType: "m2.user.password_reset",
        after: { credentialVersion: 3 },
      });
    });
  });

  it("fails closed on a concurrent reset and revokes the limited session", async () => {
    const f = fixture({ completePasswordChange: vi.fn(async () => false) });
    await expect(
      f.service.completeRequiredChange({
        userId: USER,
        currentPassword: "Temporary-Password-123!",
        newPassword: "A-New-Long-Password-456!",
        requestHeaders: new Headers(),
        auditContext,
      }),
    ).rejects.toMatchObject({ code: "CREDENTIAL_STATE_CHANGED" });
    expect(f.sessions.revokedUsers()).toEqual([USER]);
  });

  it("audits a pre-organization password change in every non-revoked tenant", async () => {
    const first: MembershipRecord = {
      membershipId: "66666666-6666-4666-8666-666666666666",
      userId: USER,
      organizationId: ORG,
      organizationName: "Hospice A",
      status: "active",
      isAdmin: false,
      defaultLocationIds: [],
    };
    const second: MembershipRecord = {
      membershipId: "77777777-7777-4777-8777-777777777777",
      userId: USER,
      organizationId: "44444444-4444-4444-8444-444444444444",
      organizationName: "Hospice B",
      status: "active",
      isAdmin: false,
      defaultLocationIds: [],
    };
    const revoked: MembershipRecord = {
      membershipId: "88888888-8888-4888-8888-888888888888",
      userId: USER,
      organizationId: "55555555-5555-4555-8555-555555555555",
      organizationName: "Former Hospice",
      status: "revoked",
      isAdmin: false,
      defaultLocationIds: [],
    };
    const f = fixture({}, [first, second, revoked]);

    await expect(
      f.service.completeRequiredChange({
        userId: USER,
        currentPassword: "Temporary-Password-123!",
        newPassword: "A-New-Long-Password-456!",
        requestHeaders: new Headers(),
        auditContext: { organizationId: null, userId: USER, correlationId: "password-change" },
      }),
    ).resolves.toEqual({ signInRequired: true });

    expect(
      f.auditRows
        .filter((row) => row.eventType === "m2.user.password_change_completed")
        .map((row) => row.organizationId),
    ).toEqual([ORG, second.organizationId]);
    expect(f.sessions.revokedUsers()).toEqual([USER]);
  });

  it("does not rotate a required password when no tenant is available for its audit", async () => {
    const f = fixture();
    await expect(
      f.service.completeRequiredChange({
        userId: USER,
        currentPassword: "Temporary-Password-123!",
        newPassword: "A-New-Long-Password-456!",
        requestHeaders: new Headers(),
        auditContext: { organizationId: null, userId: USER, correlationId: "password-change" },
      }),
    ).rejects.toMatchObject({ code: "CREDENTIAL_SCOPE_UNAVAILABLE", statusCode: 409 });
    expect(f.credentials.changeOwnPassword).not.toHaveBeenCalled();
    expect(f.lifecycle.completePasswordChange).not.toHaveBeenCalled();
  });
});
