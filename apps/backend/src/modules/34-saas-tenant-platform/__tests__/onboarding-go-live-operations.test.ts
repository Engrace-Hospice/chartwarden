// M34 onboarding — `createGoLiveOperations` UNIT TESTS, driven directly (the facade suite `onboarding-wizard-service.test.ts` reaches the same
// code through `createOnboardingWizard`; this one pins each operation's own refusals and side effects over the in-memory store, no database).
//
//   • OFFICER CHANGE — reassignment is refused outside onboarding/active, for a stranger, an inactive member, a member without the role and
//     platform staff; a pending attestation made by a DIFFERENT officer is handed back as superseded, and voiding it records the EXACT
//     `OFFICER_CHANGED_REVOKE_REASON`, attributed to the actor, on a platform transaction. A reason past `OFFICER_REASON_MAX` is REFUSED
//     (not truncated) and one at the limit reaches the binder whole.
//   • ATTEST — every precondition refuses with its own code and files nothing.
//   • APPROVE — every precondition refuses with its own code and leaves the tenant onboarding with its attestation still pending.
//   • REVOKE — the one place an attestation is voided: a lost race reports false and touches nothing.
//   • ACTIVATION — a failed organisation activation is a typed 503 that names the recovery and logs the raw error.
// Synthetic ids and a fixed clock only.
import { ChartWardenError } from "@chartwarden/types";
import { type Mock, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformActor, StepTemplate, TenantActor, TenantRef } from "../onboarding/model";
import { load } from "../onboarding/wizard-core";
import {
  OFFICER_CHANGED_REVOKE_REASON,
  OFFICER_REASON_MAX,
  createGoLiveOperations,
} from "../onboarding/wizard-go-live";
import { createOnboardingWizard } from "../onboarding/wizard-service";
import {
  type MemoryGoLive,
  type MemoryWizardState,
  createMemoryOrgProfile,
  createMemoryWizardRunner,
  createMemoryWizardState,
  createMemoryWizardStore,
  memoryMember,
  memoryTask,
} from "../onboarding/wizard-store-memory";
import type { OnboardingWizardDeps } from "../onboarding/wizard-types";

const ORG = "11111111-1111-4111-8111-111111111111";
const TENANT = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-11-05T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const OPS: PlatformActor = { kind: "platform", membershipId: "ops-m", userId: "ops-u" };
const ADMIN: TenantActor = {
  kind: "tenant",
  membershipId: "admin-m",
  userId: "admin-u",
  roles: ["org_admin"],
};
const OFFICER: TenantActor = {
  kind: "tenant",
  membershipId: "co-m",
  userId: "co-u",
  roles: ["compliance_officer"],
};
const GO_LIVE_KEY = "go_live_checklist_complete";
const APPROVAL_REASON = "reviewed the evidence and the BAA";

type Binder = NonNullable<OnboardingWizardDeps["bindComplianceOfficerRole"]>;
type TaskRow = MemoryWizardState["tasks"][number];

const tpl = (key: string, sequence: number, over: Partial<StepTemplate> = {}): StepTemplate => ({
  key,
  title: key,
  description: "",
  sequence,
  owner: "platform_ops",
  completionMode: "attestation",
  optional: false,
  canonical: true,
  ...over,
});
const TEMPLATES = [tpl("organisation", 1), tpl(GO_LIVE_KEY, 2, { owner: "compliance_officer" })];

const pendingRow = (over: Partial<MemoryGoLive> = {}): MemoryGoLive => ({
  id: "attestation-1",
  organizationId: ORG,
  tenantAccountId: TENANT,
  status: "pending",
  attestedByMembershipId: "co-m",
  attestedByUserId: "co-u",
  attestedAt: new Date(NOW.getTime() - DAY_MS),
  attestationNote: null,
  approvedByMembershipId: null,
  approvedByUserId: null,
  approvedAt: null,
  approvalReason: null,
  revokedByMembershipId: null,
  revokedByUserId: null,
  revokedAt: null,
  revokeReason: null,
  ...over,
});

let state: MemoryWizardState;
let activateOrganization: Mock<OnboardingWizardDeps["activateOrganization"]>;
let warnings: { message: string; context: Record<string, unknown> }[];

const tenant = (): TenantRef => state.tenants[0] as TenantRef;
const setTenant = (over: Partial<TenantRef>): void => {
  state.tenants = [{ ...tenant(), ...over }];
};
const goLiveTask = (): TaskRow => state.tasks.find((t) => t.templateKey === GO_LIVE_KEY) as TaskRow;
const setGoLiveTask = (status: TaskRow["status"]): void => {
  state.tasks = state.tasks.map((t) => (t.templateKey === GO_LIVE_KEY ? { ...t, status } : t));
};

function deps(over: Partial<OnboardingWizardDeps> = {}): OnboardingWizardDeps {
  return {
    runner: createMemoryWizardRunner(state),
    orgProfile: createMemoryOrgProfile(state),
    activateOrganization,
    warn: (message, context) => warnings.push({ message, context }),
    now: () => NOW,
    ...over,
  };
}
const operations = (over: Partial<OnboardingWizardDeps> = {}) =>
  createGoLiveOperations(deps(over), () => NOW);
/** The loaded tenant on a platform-capable store, as the wizard's own transaction hands it to an operation. */
const loaded = () => load(createMemoryWizardStore(state, true), { organizationId: ORG });

async function refusal(promise: Promise<unknown>): Promise<ChartWardenError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ChartWardenError);
    return error as ChartWardenError;
  }
  throw new Error("expected a refusal");
}

beforeEach(() => {
  warnings = [];
  activateOrganization = vi.fn(async () => undefined);
  state = createMemoryWizardState({
    tenants: [
      {
        tenantAccountId: TENANT,
        organizationId: ORG,
        orgSlug: "acme",
        status: "onboarding",
        legalBusinessName: "Acme Hospice",
        complianceOfficerMembershipId: null,
      },
    ],
    templates: TEMPLATES,
    tasks: [memoryTask(TENANT, "organisation", "done"), memoryTask(TENANT, GO_LIVE_KEY)],
    members: new Map([
      memoryMember(ORG, "co-m", "co-u", ["compliance_officer"]),
      memoryMember(ORG, "co2-m", "co2-u", ["compliance_officer"]),
      memoryMember(ORG, "admin-m", "admin-u", ["org_admin"]),
      memoryMember(ORG, "plain-m", "plain-u", ["clinician"]),
      memoryMember(ORG, "gone-m", "gone-u", ["compliance_officer"], false),
    ]),
    baa: new Map([[TENANT, { baaStatus: "executed", expiresOn: "2028-01-01" }]]),
    profiles: new Map([[ORG, { displayName: "Acme", orgTimezone: "America/New_York" }]]),
  });
});

// ── assignOfficer ──────────────────────────────────────────────────────────────────────────────────────

describe("assignOfficer", () => {
  it.each(["onboarding", "active"])(
    "may change the officer of a tenant that is %s",
    async (status) => {
      setTenant({ status });

      const result = await operations().assignOfficer(await loaded(), "co2-m");

      expect(result.complianceOfficerMembershipId).toBe("co2-m");
      expect(tenant().complianceOfficerMembershipId).toBe("co2-m");
    },
  );

  it.each(["provisioning", "suspended", "closing", "destroyed"])(
    "refuses 409 COMPLIANCE_OFFICER_LOCKED for a tenant that is %s and changes nothing",
    async (status) => {
      setTenant({ status });

      const error = await refusal(operations().assignOfficer(await loaded(), "co2-m"));

      expect(error).toMatchObject({ code: "COMPLIANCE_OFFICER_LOCKED", statusCode: 409 });
      expect(tenant().complianceOfficerMembershipId).toBeNull();
    },
  );

  it.each([
    ["a stranger", "nobody-m"],
    ["an inactive member", "gone-m"],
  ])("refuses 422 COMPLIANCE_OFFICER_NOT_A_MEMBER for %s", async (_label, membershipId) => {
    const error = await refusal(operations().assignOfficer(await loaded(), membershipId));

    expect(error).toMatchObject({ code: "COMPLIANCE_OFFICER_NOT_A_MEMBER", statusCode: 422 });
    expect(tenant().complianceOfficerMembershipId).toBeNull();
  });

  it("refuses 422 COMPLIANCE_OFFICER_LACKS_ROLE for an active member without the role", async () => {
    const error = await refusal(operations().assignOfficer(await loaded(), "plain-m"));

    expect(error).toMatchObject({ code: "COMPLIANCE_OFFICER_LACKS_ROLE", statusCode: 422 });
    expect(tenant().complianceOfficerMembershipId).toBeNull();
  });

  it("refuses 422 for ChartWarden platform staff, and for the operator's own membership", async () => {
    state.platformStaffUserIds.add("co2-u");
    const staff = await refusal(operations().assignOfficer(await loaded(), "co2-m"));
    state.platformStaffUserIds.clear();
    const self = await refusal(
      operations().assignOfficer(await loaded(), "co-m", { ...OPS, userId: "co-u" }),
    );

    expect(staff).toMatchObject({ code: "COMPLIANCE_OFFICER_PLATFORM_STAFF", statusCode: 422 });
    expect(self).toMatchObject({ code: "COMPLIANCE_OFFICER_PLATFORM_STAFF", statusCode: 422 });
    expect(tenant().complianceOfficerMembershipId).toBeNull();
  });

  it("hands back the pending attestation of a DIFFERENT officer as superseded, and none otherwise", async () => {
    state.goLive.push(pendingRow());
    const ops = operations();

    const reassigned = await ops.assignOfficer(await loaded(), "co2-m");
    const sameOfficer = await ops.assignOfficer(await loaded(), "co-m");
    state.goLive = [];
    const nothingPending = await ops.assignOfficer(await loaded(), "co2-m");

    expect(reassigned.superseded).toMatchObject({ id: "attestation-1", status: "pending" });
    expect(sameOfficer.superseded).toBeNull();
    expect(nothingPending.superseded).toBeNull();
  });
});

describe("the officer reason limit", () => {
  it("is 500 characters", () => {
    expect(OFFICER_REASON_MAX).toBe(500);
  });

  it("refuses a longer reason and passes one at the limit whole to the binder (it is never truncated)", async () => {
    const reasonsBound: string[] = [];
    // The binder gives the member the role, as the production binder does.
    const binder: Binder = async (input) => {
      reasonsBound.push(input.reason);
      const member = state.members.get(input.membershipId);
      if (!member) throw new Error("no such member");
      state.members.set(input.membershipId, { ...member, roleKeys: ["compliance_officer"] });
    };
    const platformAssign = (reason: string) =>
      createOnboardingWizard(
        deps({ bindComplianceOfficerRole: binder }),
      ).setComplianceOfficerPlatform("acme", OPS, "plain-m", reason);

    const refused = await refusal(platformAssign("r".repeat(OFFICER_REASON_MAX + 1)));

    expect(refused.code).toBe("ONBOARDING_REASON_REQUIRED");
    expect(reasonsBound).toEqual([]);
    expect(tenant().complianceOfficerMembershipId).toBeNull();

    await platformAssign("r".repeat(OFFICER_REASON_MAX));

    expect(reasonsBound).toEqual(["r".repeat(OFFICER_REASON_MAX)]);
    expect(tenant().complianceOfficerMembershipId).toBe("plain-m");
  });
});

// ── ensureOfficerRole / undoOfficerRoleBind ────────────────────────────────────────────────────────────

describe("ensureOfficerRole", () => {
  const newBinder = () => vi.fn<Binder>(async () => undefined);

  it("binds the role to an active member who lacks it during onboarding, naming the operator and the reason", async () => {
    const binder = newBinder();

    const bound = await operations({ bindComplianceOfficerRole: binder }).ensureOfficerRole(
      await loaded(),
      OPS,
      "plain-m",
      "customer asked for this member",
    );

    expect(bound).toBe(true);
    expect(binder).toHaveBeenCalledWith({
      organizationId: ORG,
      tenantAccountId: TENANT,
      membershipId: "plain-m",
      operator: OPS,
      reason: "customer asked for this member",
    });
  });

  it.each([
    ["no binder is configured", false, "plain-m", "onboarding"],
    ["the tenant is already active", true, "plain-m", "active"],
    ["the member already holds the role", true, "co-m", "onboarding"],
    ["the member is inactive", true, "gone-m", "onboarding"],
    ["the member is a stranger", true, "nobody-m", "onboarding"],
  ])(
    "binds nothing and answers false when %s",
    async (_label, withBinder, membershipId, status) => {
      const binder = newBinder();
      setTenant({ status });

      const bound = await operations(
        withBinder ? { bindComplianceOfficerRole: binder } : {},
      ).ensureOfficerRole(await loaded(), OPS, membershipId, "customer asked for this member");

      expect(bound).toBe(false);
      expect(binder).not.toHaveBeenCalled();
    },
  );

  it("refuses platform staff, and the operator themselves, BEFORE any grant", async () => {
    const binder = newBinder();
    const ops = operations({ bindComplianceOfficerRole: binder });
    state.platformStaffUserIds.add("plain-u");
    const staff = await refusal(
      ops.ensureOfficerRole(await loaded(), OPS, "plain-m", "reason here"),
    );
    state.platformStaffUserIds.clear();
    const self = await refusal(
      ops.ensureOfficerRole(
        await loaded(),
        { ...OPS, userId: "plain-u" },
        "plain-m",
        "reason here",
      ),
    );

    expect(staff.code).toBe("COMPLIANCE_OFFICER_PLATFORM_STAFF");
    expect(self.code).toBe("COMPLIANCE_OFFICER_PLATFORM_STAFF");
    expect(binder).not.toHaveBeenCalled();
  });
});

describe("undoOfficerRoleBind", () => {
  it("does nothing when no unbinder is configured", async () => {
    await expect(
      operations().undoOfficerRoleBind(await loaded(), OPS, "plain-m", "undo"),
    ).resolves.toBeUndefined();
  });

  it("asks the unbinder to undo the grant it made", async () => {
    const unbind = vi.fn<Binder>(async () => undefined);

    await operations({ unbindComplianceOfficerRole: unbind }).undoOfficerRoleBind(
      await loaded(),
      OPS,
      "plain-m",
      "assignment failed",
    );

    expect(unbind).toHaveBeenCalledWith({
      organizationId: ORG,
      tenantAccountId: TENANT,
      membershipId: "plain-m",
      operator: OPS,
      reason: "assignment failed",
    });
  });

  it("logs a failing unbinder with the raw error and never throws", async () => {
    const boom = new Error("grant store unavailable");

    await expect(
      operations({
        unbindComplianceOfficerRole: async () => {
          throw boom;
        },
      }).undoOfficerRoleBind(await loaded(), OPS, "plain-m", "assignment failed"),
    ).resolves.toBeUndefined();

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.context).toMatchObject({
      tenantAccountId: TENANT,
      membershipId: "plain-m",
      err: boom,
    });
  });
});

// ── goLiveAttest ───────────────────────────────────────────────────────────────────────────────────────

describe("goLiveAttest", () => {
  const nothingFiled = (): void => {
    expect(state.goLive).toEqual([]);
    expect(goLiveTask().status).toBe("pending");
  };

  it("files a pending attestation with the officer's note and starts the go-live step", async () => {
    const view = await operations().goLiveAttest(await loaded(), OFFICER, "ready");

    expect(state.goLive).toHaveLength(1);
    expect(state.goLive[0]).toMatchObject({
      status: "pending",
      attestedByMembershipId: "co-m",
      attestedByUserId: "co-u",
      attestationNote: "ready",
    });
    expect(goLiveTask()).toMatchObject({ status: "in_progress", startedAt: NOW });
    expect(view.goLive.state).toBe("awaiting_approval");
  });

  it("refuses 403 GO_LIVE_NOT_COMPLIANCE_OFFICER for a caller without the role", async () => {
    const error = await refusal(operations().goLiveAttest(await loaded(), ADMIN, undefined));

    expect(error).toMatchObject({ code: "GO_LIVE_NOT_COMPLIANCE_OFFICER", statusCode: 403 });
    nothingFiled();
  });

  it("refuses 422 for an attester who is ChartWarden platform staff, even holding the role", async () => {
    state.platformStaffUserIds.add("co-u");

    const error = await refusal(operations().goLiveAttest(await loaded(), OFFICER, undefined));

    expect(error).toMatchObject({ code: "COMPLIANCE_OFFICER_PLATFORM_STAFF", statusCode: 422 });
    nothingFiled();
  });

  it("refuses 409 TENANT_NOT_ONBOARDING once the tenant is live", async () => {
    setTenant({ status: "active" });

    const error = await refusal(operations().goLiveAttest(await loaded(), OFFICER, undefined));

    expect(error).toMatchObject({ code: "TENANT_NOT_ONBOARDING", statusCode: 409 });
    nothingFiled();
  });

  it("refuses 409 ONBOARDING_STEP_OUT_OF_ORDER while an earlier step is open", async () => {
    state.tasks = state.tasks.map((t) =>
      t.templateKey === "organisation" ? { ...t, status: "pending" as const } : t,
    );

    const error = await refusal(operations().goLiveAttest(await loaded(), OFFICER, undefined));

    expect(error).toMatchObject({ code: "ONBOARDING_STEP_OUT_OF_ORDER", statusCode: 409 });
    nothingFiled();
  });

  it("refuses 403 GO_LIVE_NOT_ASSIGNED_OFFICER for an officer who is not the assigned one", async () => {
    setTenant({ complianceOfficerMembershipId: "co2-m" });

    const error = await refusal(operations().goLiveAttest(await loaded(), OFFICER, undefined));

    expect(error).toMatchObject({ code: "GO_LIVE_NOT_ASSIGNED_OFFICER", statusCode: 403 });
    nothingFiled();
  });

  it("refuses 409 GO_LIVE_ALREADY_ATTESTED while an attestation awaits approval, and files no second one", async () => {
    state.goLive.push(pendingRow());

    const error = await refusal(operations().goLiveAttest(await loaded(), OFFICER, undefined));

    expect(error).toMatchObject({ code: "GO_LIVE_ALREADY_ATTESTED", statusCode: 409 });
    expect(state.goLive).toHaveLength(1);
  });

  it("refuses 409 GO_LIVE_ATTESTATION_EXPIRED when the pending one is more than 14 days old", async () => {
    state.goLive.push(pendingRow({ attestedAt: new Date(NOW.getTime() - 15 * DAY_MS) }));

    const error = await refusal(operations().goLiveAttest(await loaded(), OFFICER, undefined));

    expect(error).toMatchObject({ code: "GO_LIVE_ATTESTATION_EXPIRED", statusCode: 409 });
  });

  it.each([
    ["no BAA on file", undefined, "baaExecuted"],
    ["a BAA that is not executed", { baaStatus: "sent", expiresOn: "2028-01-01" }, "baaExecuted"],
    [
      "an executed BAA with 90 days or fewer left",
      { baaStatus: "executed", expiresOn: "2027-01-01" },
      "baaExpiryClearsNinetyDays",
    ],
  ])("refuses 409 ACTIVATION_GUARDS_FAILED for %s", async (_label, baa, guard) => {
    if (baa === undefined) state.baa.delete(TENANT);
    else state.baa.set(TENANT, baa);

    const error = await refusal(operations().goLiveAttest(await loaded(), OFFICER, undefined));

    expect(error).toMatchObject({ code: "ACTIVATION_GUARDS_FAILED", statusCode: 409 });
    expect(error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: guard })]),
    );
    nothingFiled();
  });
});

// ── goLiveApprove ──────────────────────────────────────────────────────────────────────────────────────

describe("goLiveApprove", () => {
  /** What every refusal must leave behind: a tenant still onboarding, its attestation still pending, nothing opened. */
  const stillPending = (): void => {
    expect(tenant().status).toBe("onboarding");
    expect(state.goLive[0]?.status).toBe("pending");
    expect(state.activations).toEqual([]);
  };

  beforeEach(() => {
    state.goLive.push(pendingRow());
    setGoLiveTask("in_progress");
  });

  it("takes the tenant live, recording both parties, the approver's reason and the finished go-live step", async () => {
    const view = await operations().goLiveApprove(await loaded(), OPS, APPROVAL_REASON);

    expect(tenant().status).toBe("active");
    expect(state.goLive[0]).toMatchObject({
      status: "approved",
      attestedByUserId: "co-u",
      approvedByMembershipId: "ops-m",
      approvedByUserId: "ops-u",
      approvalReason: APPROVAL_REASON,
    });
    expect(goLiveTask()).toMatchObject({
      status: "done",
      attestedByActorKind: "platform_ops",
      evidenceNote: APPROVAL_REASON,
      evidenceRef: "attestation-1",
    });
    expect(state.activations).toEqual([
      { tenantAccountId: TENANT, actorMembershipId: "ops-m", reason: APPROVAL_REASON },
    ]);
    expect(view.goLive.state).toBe("live");
  });

  it.each([
    ["no reason", undefined],
    ["a reason that is too short", "short"],
    ["a blank reason", "          "],
  ])("refuses ONBOARDING_REASON_REQUIRED for %s", async (_label, reason) => {
    const error = await refusal(operations().goLiveApprove(await loaded(), OPS, reason as never));

    expect(error.code).toBe("ONBOARDING_REASON_REQUIRED");
    stillPending();
  });

  it("refuses 409 GO_LIVE_NOT_ATTESTED when nobody has attested", async () => {
    state.goLive = [];

    const error = await refusal(operations().goLiveApprove(await loaded(), OPS, APPROVAL_REASON));

    expect(error).toMatchObject({ code: "GO_LIVE_NOT_ATTESTED", statusCode: 409 });
    expect(tenant().status).toBe("onboarding");
  });

  it("refuses 409 TENANT_NOT_ONBOARDING for a tenant that is not onboarding and never went live through an approval", async () => {
    setTenant({ status: "suspended" });

    const error = await refusal(operations().goLiveApprove(await loaded(), OPS, APPROVAL_REASON));

    expect(error).toMatchObject({ code: "TENANT_NOT_ONBOARDING", statusCode: 409 });
  });

  it("refuses 409 GO_LIVE_SAME_PERSON for the attester's own user, and for the attester's own membership", async () => {
    const sameUser = await refusal(
      operations().goLiveApprove(await loaded(), { ...OPS, userId: "co-u" }, APPROVAL_REASON),
    );
    const sameMembership = await refusal(
      operations().goLiveApprove(await loaded(), { ...OPS, membershipId: "co-m" }, APPROVAL_REASON),
    );

    expect(sameUser).toMatchObject({ code: "GO_LIVE_SAME_PERSON", statusCode: 409 });
    expect(sameMembership).toMatchObject({ code: "GO_LIVE_SAME_PERSON", statusCode: 409 });
    stillPending();
  });

  it("refuses 409 GO_LIVE_ATTESTATION_EXPIRED once the attestation is more than 14 days old", async () => {
    state.goLive = [pendingRow({ attestedAt: new Date(NOW.getTime() - 15 * DAY_MS) })];

    const error = await refusal(operations().goLiveApprove(await loaded(), OPS, APPROVAL_REASON));

    expect(error.code).toBe("GO_LIVE_ATTESTATION_EXPIRED");
    stillPending();
  });

  it.each<[string, (s: MemoryWizardState) => void, string]>([
    [
      "attester left the organisation",
      (s) => s.members.set(...memoryMember(ORG, "co-m", "co-u", ["compliance_officer"], false)),
      "attester_not_active",
    ],
    [
      "attester lost the role",
      (s) => s.members.set(...memoryMember(ORG, "co-m", "co-u", ["clinician"])),
      "attester_not_compliance_officer",
    ],
    [
      "attester became platform staff",
      (s) => s.platformStaffUserIds.add("co-u"),
      "attester_platform_staff",
    ],
    [
      "a different officer was assigned",
      (s) => {
        s.tenants = s.tenants.map((t) => ({ ...t, complianceOfficerMembershipId: "co2-m" }));
      },
      "attester_not_assigned_officer",
    ],
  ])("refuses 409 GO_LIVE_ATTESTATION_STALE when the %s", async (_label, change, detail) => {
    change(state);

    const error = await refusal(operations().goLiveApprove(await loaded(), OPS, APPROVAL_REASON));

    expect(error).toMatchObject({ code: "GO_LIVE_ATTESTATION_STALE", statusCode: 409 });
    expect(error.details).toEqual([expect.objectContaining({ code: detail })]);
    stillPending();
  });

  it("refuses 409 GO_LIVE_APPROVER_WROTE_BAA for the operator who recorded the governing BAA", async () => {
    state.baa.set(TENANT, {
      baaStatus: "executed",
      expiresOn: "2028-01-01",
      recordedByUserId: "ops-u",
    });

    const error = await refusal(operations().goLiveApprove(await loaded(), OPS, APPROVAL_REASON));

    expect(error).toMatchObject({ code: "GO_LIVE_APPROVER_WROTE_BAA", statusCode: 409 });
    stillPending();
  });

  it("refuses 409 ACTIVATION_GUARDS_FAILED when the BAA no longer clears 90 days at approval time", async () => {
    state.baa.set(TENANT, { baaStatus: "executed", expiresOn: "2027-01-01" });

    const error = await refusal(operations().goLiveApprove(await loaded(), OPS, APPROVAL_REASON));

    expect(error.code).toBe("ACTIVATION_GUARDS_FAILED");
    expect(error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "baaExpiryClearsNinetyDays" })]),
    );
    stillPending();
  });
});

// ── revokePending / goLiveRevoke / voidSuperseded ──────────────────────────────────────────────────────

describe("revokePending", () => {
  const revoker = { userId: "ops-u", membershipId: "ops-m" };

  it("voids the attestation with the reason and the revoker, and puts an in-flight go-live step back to pending", async () => {
    state.goLive.push(pendingRow());
    setGoLiveTask("in_progress");

    const revoked = await operations().revokePending(
      await loaded(),
      pendingRow(),
      revoker,
      "data changed",
    );

    expect(revoked).toBe(true);
    expect(state.goLive[0]).toMatchObject({
      status: "revoked",
      revokedByUserId: "ops-u",
      revokedByMembershipId: "ops-m",
      revokeReason: "data changed",
    });
    expect(goLiveTask()).toMatchObject({ status: "pending", startedAt: null });
  });

  it("leaves a go-live step that is not in progress alone", async () => {
    state.goLive.push(pendingRow());
    setGoLiveTask("blocked");

    await operations().revokePending(await loaded(), pendingRow(), revoker, "data changed");

    expect(goLiveTask().status).toBe("blocked");
  });

  it("reports false and touches nothing when the attestation is no longer pending (a lost race)", async () => {
    state.goLive.push(pendingRow({ status: "approved" }));
    setGoLiveTask("in_progress");

    const revoked = await operations().revokePending(
      await loaded(),
      pendingRow(),
      revoker,
      "data changed",
    );

    expect(revoked).toBe(false);
    expect(state.goLive[0]?.status).toBe("approved");
    expect(goLiveTask().status).toBe("in_progress");
  });
});

describe("goLiveRevoke", () => {
  it("revokes the pending attestation as the operator, with the reason", async () => {
    state.goLive.push(pendingRow());

    await operations().goLiveRevoke(await loaded(), OPS, "evidence withdrawn by the customer");

    expect(state.goLive[0]).toMatchObject({
      status: "revoked",
      revokedByMembershipId: "ops-m",
      revokeReason: "evidence withdrawn by the customer",
    });
  });

  it("refuses 409 GO_LIVE_NOT_ATTESTED when there is nothing pending, and TENANT_NOT_ONBOARDING once live", async () => {
    const nothing = await refusal(
      operations().goLiveRevoke(await loaded(), OPS, "a good enough reason"),
    );
    setTenant({ status: "active" });
    const live = await refusal(
      operations().goLiveRevoke(await loaded(), OPS, "a good enough reason"),
    );

    expect(nothing.code).toBe("GO_LIVE_NOT_ATTESTED");
    expect(live.code).toBe("TENANT_NOT_ONBOARDING");
  });
});

describe("voidSuperseded (an officer change voids the previous officer's attestation)", () => {
  it("records exactly OFFICER_CHANGED_REVOKE_REASON, attributed to the actor, on a platform transaction", async () => {
    state.goLive.push(pendingRow());
    setGoLiveTask("in_progress");

    await operations().voidSuperseded(tenant(), pendingRow(), ADMIN);

    expect(OFFICER_CHANGED_REVOKE_REASON).toBe(
      "the compliance officer was reassigned, so the earlier officer's go-live attestation was voided",
    );
    expect(state.goLive[0]).toMatchObject({
      status: "revoked",
      revokeReason: OFFICER_CHANGED_REVOKE_REASON,
      revokedByUserId: "admin-u",
      revokedByMembershipId: "admin-m",
    });
    expect(state.platformTransactions).toContainEqual({
      reason: "system: void go-live attestation after compliance officer change",
      actorUserId: "admin-u",
    });
    expect(goLiveTask().status).toBe("pending");
  });

  it("logs a failing platform transaction with the raw error and never throws", async () => {
    state.goLive.push(pendingRow());
    const boom = new Error("platform database unavailable");
    const base = createMemoryWizardRunner(state);

    await expect(
      operations({
        runner: { inTenant: base.inTenant, inPlatform: () => Promise.reject(boom) },
      }).voidSuperseded(tenant(), pendingRow(), ADMIN),
    ).resolves.toBeUndefined();

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.context).toMatchObject({
      tenantAccountId: TENANT,
      attestationId: "attestation-1",
      err: boom,
    });
    expect(state.goLive[0]?.status).toBe("pending");
  });
});

// ── activateOrganizationAfterApproval ──────────────────────────────────────────────────────────────────

describe("activateOrganizationAfterApproval", () => {
  const approved = { organizationId: ORG, tenantAccountId: TENANT };

  it("opens the organisation naming the operator and the reason", async () => {
    await operations().activateOrganizationAfterApproval(approved, OPS, APPROVAL_REASON);

    expect(activateOrganization).toHaveBeenCalledWith({
      organizationId: ORG,
      operator: OPS,
      reason: APPROVAL_REASON,
    });
    expect(warnings).toEqual([]);
  });

  it("turns a failure into a typed 503 that names the recovery, logs the raw error, and leaks none of its text", async () => {
    const boom = new Error("org service exploded with secret detail");
    activateOrganization.mockRejectedValueOnce(boom);

    const error = await refusal(
      operations().activateOrganizationAfterApproval(approved, OPS, APPROVAL_REASON),
    );

    expect(error).toMatchObject({ code: "ORGANIZATION_ACTIVATION_FAILED", statusCode: 503 });
    expect(error.message).toContain("repeat the approval");
    expect(error.message).not.toContain("secret detail");
    expect(warnings[0]?.context).toMatchObject({
      tenantAccountId: TENANT,
      organizationId: ORG,
      err: boom,
    });
  });
});
