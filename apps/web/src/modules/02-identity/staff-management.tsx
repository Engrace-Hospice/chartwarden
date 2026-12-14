import {
  Button,
  ConfirmDialog,
  EmptyState,
  Glyph,
  LoadingSpinner,
  Modal,
  OffsetPagination,
  RightDetailPanel,
  StatusPill,
  type StatusTone,
  useApiClient,
  useToast,
} from "@chartwarden/ui";
import type { FormEvent, JSX } from "react";
// apps/web/src/modules/02-identity — Staff Management (M2, Track A).
// Modernized UI/UX refactor for ChartWarden Healthcare / Compliance Administration Portal.
// Preserves all existing business logic, auth checks, server-authoritative API calls, and permission rules.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useSession } from "../../shell/session";
import { findStepUpDraftResourceId, stepUpDraftKey } from "../../shell/step-up-redirect";
import { useStepUpOwner, useStepUpReturn } from "../../shell/use-step-up-return";
import { CreateUserDialog } from "./create-user-dialog";
import { MemberRoleEditor } from "./member-role-editor";
import { ResetUserPasswordDialog } from "./reset-user-password-dialog";
import type { LocationOption, MemberView, RoleOption } from "./user-management-api";

type Member = MemberView;

interface Invitation {
  invitationId: string;
  email: string;
  status: "pending" | "accepted" | "expired" | "revoked";
  expiresAt: string;
  createdAt: string;
}

const INVITE_STATUS_TONE: Record<Invitation["status"], StatusTone> = {
  pending: "progress",
  accepted: "success",
  expired: "neutral",
  revoked: "neutral",
};

const STATUS_TONE: Record<Member["status"], StatusTone> = {
  active: "success",
  suspended: "warning",
  revoked: "neutral",
};

const STAFF_PAGE_SIZES = [5, 10, 15, 20, 30, 50] as const;
const CREATE_USER_STEP_UP_ACTION = "identity.create-user";
const CREATE_USER_STEP_UP_ACTIONS = [CREATE_USER_STEP_UP_ACTION] as const;

function isExactProviderRoleScope(scope: unknown, providerEntityId: string): boolean {
  if (typeof scope !== "object" || scope === null || Array.isArray(scope)) return false;
  const value = scope as Record<string, unknown>;
  return (
    Object.keys(value).every((key) => key === "providerEntityIds" || key === "locationIds") &&
    value.locationIds === undefined &&
    Array.isArray(value.providerEntityIds) &&
    value.providerEntityIds.length === 1 &&
    value.providerEntityIds[0] === providerEntityId
  );
}

export function StaffManagement(): JSX.Element {
  const session = useSession();
  if (session?.organizationStage === "onboarding" && session.syntheticBillingPreparation) {
    return <SyntheticClinicianSetup />;
  }
  return <StandardStaffManagement />;
}

function SyntheticClinicianSetup(): JSX.Element {
  const client = useApiClient();
  const session = useSession();
  const toast = useToast();
  const organizationId = session?.organizationId ?? "";
  const permissions = session?.permissions ?? [];
  const [roleCatalog, setRoleCatalog] = useState<RoleOption[]>([]);
  const [rolesLoading, setRolesLoading] = useState(true);
  const [roleError, setRoleError] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [syntheticClinicians, setSyntheticClinicians] = useState<Member[]>([]);
  const [syntheticProviderId, setSyntheticProviderId] = useState("");
  const [selectedClinicianId, setSelectedClinicianId] = useState("");
  const [locSetupBusy, setLocSetupBusy] = useState(false);
  const [locSetupMessage, setLocSetupMessage] = useState("");
  const [carePlanSetupBusy, setCarePlanSetupBusy] = useState(false);
  const [carePlanSetupMessage, setCarePlanSetupMessage] = useState("");

  useEffect(() => {
    let active = true;
    void client
      .GET("/api/v1/roles")
      .then(({ data, error }) => {
        if (!active) return;
        setRoleError(Boolean(error));
        setRoleCatalog((data?.roles ?? []) as RoleOption[]);
        setRolesLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setRoleError(true);
        setRolesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(() => {
    if (!organizationId) return;
    let active = true;
    void Promise.all([
      client.GET("/api/v1/orgs/{id}/members", {
        params: { path: { id: organizationId }, query: {} },
      }),
      client.GET("/api/v1/provider-entities", { params: { query: { limit: 100 } } }),
    ]).then(([members, providers]) => {
      if (!active || members.error || providers.error) return;
      setSyntheticClinicians(
        ((members.data?.members ?? []) as Member[]).filter(
          (member) =>
            member.status === "active" &&
            !member.isAdmin &&
            member.email?.toLowerCase().endsWith("@claimmd-test.example.test"),
        ),
      );
      const sample = providers.data?.items.find(
        (provider) => provider.npi === "1111111112" && provider.status === "active",
      );
      setSyntheticProviderId(sample?.id ?? "");
    });
    return () => {
      active = false;
    };
  }, [client, organizationId]);

  async function assignSyntheticLocRole(): Promise<void> {
    if (!selectedClinicianId || !syntheticProviderId || locSetupBusy) return;
    setLocSetupBusy(true);
    setLocSetupMessage("");
    try {
      const fixedPermissions = ["patient.read", "admission.read", "loc.read", "loc.change"];
      let role = roleCatalog.find((candidate) => candidate.key === "clinical_manager");
      if (role) {
        if (
          role.category !== "clinical_leadership" ||
          role.scopeLevel !== "provider_entity" ||
          role.permissionKeys.length !== fixedPermissions.length ||
          role.organizationId !== organizationId ||
          !fixedPermissions.every((key) => role?.permissionKeys.includes(key))
        ) {
          setLocSetupMessage(
            "The existing clinical manager role does not match the isolated test policy.",
          );
          return;
        }
      } else {
        const created = await client.POST("/api/v1/roles", {
          body: {
            key: "clinical_manager",
            name: "Synthetic Clinical Manager",
            category: "clinical_leadership",
            scopeLevel: "provider_entity",
            permissionKeys: fixedPermissions,
          },
        });
        if (created.error || !created.data) {
          setLocSetupMessage("The bounded clinical manager role could not be created.");
          return;
        }
        role = created.data as RoleOption;
        setRoleCatalog((current) => [...current, role!]);
      }
      const currentGrants = await client.GET("/api/v1/memberships/{id}/roles", {
        params: { path: { id: selectedClinicianId } },
      });
      if (currentGrants.error || !currentGrants.data) {
        setLocSetupMessage(
          "The clinician’s existing roles could not be verified; no change was made.",
        );
        return;
      }
      const existingGrant = currentGrants.data.roles.find((grant) => grant.roleId === role.roleId);
      if (existingGrant) {
        setLocSetupMessage(
          isExactProviderRoleScope(existingGrant.scope, syntheticProviderId)
            ? "The bounded clinical manager role is already assigned within Sample Practice."
            : "A clinical manager role already exists with a different scope; no change was made.",
        );
        return;
      }
      const grant = await client.POST("/api/v1/memberships/{id}/roles", {
        params: { path: { id: selectedClinicianId } },
        body: {
          roleId: role.roleId,
          scope: { providerEntityIds: [syntheticProviderId] },
        },
      });
      if (grant.error) {
        const failure = grant.error as { error?: { message?: unknown } };
        setLocSetupMessage(
          typeof failure.error?.message === "string"
            ? failure.error.message
            : "The clinical role could not be assigned; check the normal role and scope rules.",
        );
      } else {
        setLocSetupMessage(
          "Clinical manager role assigned within Sample Practice. The clinician must sign in normally and use MFA.",
        );
      }
    } finally {
      setLocSetupBusy(false);
    }
  }

  async function assignSyntheticCarePlanAuthorRole(): Promise<void> {
    if (!selectedClinicianId || !syntheticProviderId || carePlanSetupBusy) return;
    setCarePlanSetupBusy(true);
    setCarePlanSetupMessage("");
    try {
      const fixedPermissions = [
        "patient.read",
        "care_plan.read",
        "care_plan.read_summary",
        "care_plan.author",
        "terminology.read",
      ];
      const previousPermissions = fixedPermissions.filter((key) => key !== "terminology.read");
      let role = roleCatalog.find((candidate) => candidate.key === "synthetic_care_plan_author");
      if (role) {
        const roleMatchesCurrentPolicy =
          role.permissionKeys.length === fixedPermissions.length &&
          fixedPermissions.every((key) => role?.permissionKeys.includes(key));
        const roleMatchesPreviousPolicy =
          role.permissionKeys.length === previousPermissions.length &&
          previousPermissions.every((key) => role?.permissionKeys.includes(key));
        if (
          role.name !== "Synthetic Care Plan Author" ||
          role.category !== "clinical_leadership" ||
          role.scopeLevel !== "provider_entity" ||
          role.organizationId !== organizationId ||
          (!roleMatchesCurrentPolicy && !roleMatchesPreviousPolicy)
        ) {
          setCarePlanSetupMessage(
            "The existing care-plan author role does not match the isolated test policy.",
          );
          return;
        }
        if (roleMatchesPreviousPolicy) {
          const upgraded = await client.PATCH("/api/v1/roles/{id}", {
            params: { path: { id: role.roleId } },
            body: { permissionKeys: fixedPermissions },
          });
          if (upgraded.error || !upgraded.data) {
            setCarePlanSetupMessage(
              "The bounded care-plan role could not be updated for read-only code lookup.",
            );
            return;
          }
          role = upgraded.data as RoleOption;
          setRoleCatalog((current) =>
            current.map((candidate) => (candidate.roleId === role?.roleId ? role! : candidate)),
          );
        }
      } else {
        const created = await client.POST("/api/v1/roles", {
          body: {
            key: "synthetic_care_plan_author",
            name: "Synthetic Care Plan Author",
            category: "clinical_leadership",
            scopeLevel: "provider_entity",
            permissionKeys: fixedPermissions,
          },
        });
        if (created.error || !created.data) {
          setCarePlanSetupMessage("The bounded care-plan author role could not be created.");
          return;
        }
        role = created.data as RoleOption;
        setRoleCatalog((current) => [...current, role!]);
      }

      const currentGrants = await client.GET("/api/v1/memberships/{id}/roles", {
        params: { path: { id: selectedClinicianId } },
      });
      if (currentGrants.error || !currentGrants.data) {
        setCarePlanSetupMessage(
          "The clinician’s existing roles could not be verified; no change was made.",
        );
        return;
      }
      const existingGrant = currentGrants.data.roles.find((grant) => grant.roleId === role.roleId);
      if (existingGrant) {
        setCarePlanSetupMessage(
          isExactProviderRoleScope(existingGrant.scope, syntheticProviderId)
            ? "The bounded care-plan author role is already assigned within Sample Practice."
            : "A care-plan author role already exists with a different scope; no change was made.",
        );
        return;
      }
      const grant = await client.POST("/api/v1/memberships/{id}/roles", {
        params: { path: { id: selectedClinicianId } },
        body: {
          roleId: role.roleId,
          scope: { providerEntityIds: [syntheticProviderId] },
        },
      });
      if (grant.error) {
        const failure = grant.error as { error?: { message?: unknown } };
        setCarePlanSetupMessage(
          typeof failure.error?.message === "string"
            ? failure.error.message
            : "The care-plan author role could not be assigned; check the normal role and scope rules.",
        );
      } else {
        setCarePlanSetupMessage(
          "Care-plan author role assigned within Sample Practice. Jane must sign in normally and use MFA.",
        );
      }
    } finally {
      setCarePlanSetupBusy(false);
    }
  }

  const canCreateUser = permissions.includes("user.create") && permissions.includes("role.assign");
  const assignableMedicalDirector = roleCatalog.filter(
    (role) =>
      role.key === "medical_director" &&
      role.enabled &&
      role.permissionKeys.every((key) => permissions.includes(key)),
  );

  return (
    <main style={{ maxWidth: "58rem", margin: "2rem auto", padding: "0 1.5rem" }}>
      <header style={{ marginBottom: "1.25rem" }}>
        <p style={{ color: "var(--color-primary)", fontWeight: 600, margin: 0 }}>
          Isolated synthetic testing
        </p>
        <h1 style={{ margin: "0.35rem 0", fontSize: "1.875rem" }}>Clinical test user</h1>
        <p style={{ color: "var(--color-on-surface-variant)", maxWidth: "48rem" }}>
          This local-only setup creates one separate synthetic clinical account for signing test
          documentation. It does not complete onboarding, verify agreements or enrollment, or enable
          claim transmission. The billing administrator keeps a separate identity.
        </p>
      </header>
      <section
        aria-label="Synthetic clinician provisioning"
        style={{
          padding: "1.25rem",
          border: "1px solid var(--color-outline-variant)",
          borderRadius: "var(--radius-lg)",
          background: "var(--color-surface-container)",
        }}
      >
        <h2 style={{ marginTop: 0 }}>Medical Director account</h2>
        <p style={{ color: "var(--color-on-surface-variant)" }}>
          Use a reserved <code>@claimmd-test.example.test</code> address. The account receives only
          the normal Medical Director role when your existing role-assignment ceiling permits it. No
          invitation email is sent; ChartWarden shows a server-generated temporary password once.
        </p>
        {roleError ? (
          <p role="alert">
            Could not verify the available role assignments. Try again after refreshing.
          </p>
        ) : null}
        {!canCreateUser ? (
          <p role="alert">
            This account lacks the normal user creation and role assignment permissions.
          </p>
        ) : null}
        {!rolesLoading && !roleError && assignableMedicalDirector.length === 0 ? (
          <p role="alert">
            The Medical Director role is outside this account’s current assignment ceiling. No role
            escalation is available through synthetic test setup.
          </p>
        ) : null}
        <Button
          tone="primary"
          disabled={
            !organizationId ||
            !canCreateUser ||
            rolesLoading ||
            assignableMedicalDirector.length !== 1
          }
          onClick={() => setCreateOpen(true)}
        >
          Create synthetic clinician
        </Button>
      </section>
      <section aria-label="Synthetic level of care clinician" style={{ marginTop: "1.25rem" }}>
        <h2>Routine Home Care clinician</h2>
        <p>
          Assign the fixed, provider-scoped clinical manager role to a separate existing synthetic
          clinician. The normal admission permission, MFA, tenant scope and audit still apply.
        </p>
        <select
          aria-label="Synthetic clinician"
          value={selectedClinicianId}
          onChange={(event) => setSelectedClinicianId(event.target.value)}
        >
          <option value="">Select an existing synthetic clinician</option>
          {syntheticClinicians.map((member) => (
            <option key={member.membershipId} value={member.membershipId}>
              {member.displayName ?? member.username}
            </option>
          ))}
        </select>
        <Button
          tone="primary"
          disabled={!selectedClinicianId || !syntheticProviderId || locSetupBusy}
          onClick={() => void assignSyntheticLocRole()}
        >
          Assign bounded clinical role
        </Button>
        {!syntheticProviderId ? (
          <p role="alert">The active Sample Practice test provider is unavailable.</p>
        ) : null}
        {locSetupMessage ? <output>{locSetupMessage}</output> : null}
      </section>
      <section aria-label="Synthetic care-plan author" style={{ marginTop: "1.25rem" }}>
        <h2>Synthetic care-plan author</h2>
        <p>
          Assigns only the fixed provider-scoped care-plan reading, authoring, and read-only ICD
          dictionary permissions to the configured synthetic clinician. This does not grant signing,
          admission, billing, or transmission authority.
        </p>
        <Button
          tone="primary"
          disabled={!selectedClinicianId || !syntheticProviderId || carePlanSetupBusy}
          onClick={() => void assignSyntheticCarePlanAuthorRole()}
        >
          Assign bounded care-plan author role
        </Button>
        {carePlanSetupMessage ? <output>{carePlanSetupMessage}</output> : null}
      </section>
      <CreateUserDialog
        open={createOpen}
        organizationId={organizationId}
        roles={assignableMedicalDirector}
        locations={[]}
        syntheticOnly
        onClose={() => setCreateOpen(false)}
        onCreated={() => toast.show("Synthetic clinical account created.", { tone: "success" })}
      />
    </main>
  );
}

function StandardStaffManagement(): JSX.Element {
  const client = useApiClient();
  const toast = useToast();
  const session = useSession();
  const stepUpOwner = useStepUpOwner();
  const createUserDraftKey = stepUpDraftKey(stepUpOwner, CREATE_USER_STEP_UP_ACTION, "new-user");
  const returningFromStepUp = useStepUpReturn(stepUpOwner, CREATE_USER_STEP_UP_ACTIONS);
  const orgId = session?.organizationId ?? null;
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [pendingInvites, setPendingInvites] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  // Form & Invite States
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [resetMember, setResetMember] = useState<Member | null>(null);
  const [roleCatalog, setRoleCatalog] = useState<RoleOption[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const loadVersion = useRef(0);

  useEffect(() => {
    if (
      returningFromStepUp &&
      findStepUpDraftResourceId(stepUpOwner, CREATE_USER_STEP_UP_ACTION) !== null
    ) {
      setCreateModalOpen(true);
    }
  }, [returningFromStepUp, stepUpOwner]);

  // Table Filters & Search
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | "admin" | "member">("all");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "active" | "suspended" | "password_change_required"
  >("all");
  const [activeTab, setActiveTab] = useState<"roster" | "invitations">("roster");
  const [memberPage, setMemberPage] = useState(1);
  const [memberPageSize, setMemberPageSize] = useState(10);
  const [invitationPage, setInvitationPage] = useState(1);
  const [invitationPageSize, setInvitationPageSize] = useState(10);

  // Selection & Side Drawer
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);

  // Each member's granted role names (M3). Best-effort: without role.read the column falls back to
  // Org Admin / Member.
  const [memberRoles, setMemberRoles] = useState<Map<string, readonly string[]>>(new Map());

  // Destructive Confirmation Dialogs
  const [confirmRescind, setConfirmRescind] = useState<Invitation | null>(null);
  const [rescindBusy, setRescindBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState<Member | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);

  const load = useCallback(
    async (org: string, query = searchQuery) => {
      const version = ++loadVersion.current;
      const [membersRes, invitationsRes] = await Promise.all([
        client.GET("/api/v1/orgs/{id}/members", {
          params: {
            path: { id: org },
            query: query.trim() ? { q: query.trim() } : {},
          },
        }),
        client.GET("/api/v1/orgs/{id}/invitations", { params: { path: { id: org } } }),
      ]);
      if (version !== loadVersion.current) return;
      if (membersRes.error) {
        setError("Could not load staff. You may not have permission to manage members.");
        setLoadFailed(true);
        setMembers([]);
        return;
      }
      setLoadFailed(false);
      setMembers((membersRes.data?.members ?? []) as Member[]);
      setPendingInvites(membersRes.data?.pendingInvitations ?? 0);
      if (!invitationsRes.error) {
        setInvitations((invitationsRes.data?.invitations ?? []) as Invitation[]);
      }
    },
    [client, searchQuery],
  );

  useEffect(() => {
    setSelectedMemberId(null);
    setCreateModalOpen(false);
    setInviteModalOpen(false);
    setResetMember(null);
    setInviteLink(null);
    setMemberRoles(new Map());
    if (!orgId) {
      setError("No active organization is bound to your session.");
      setLoadFailed(true);
      setMembers([]);
      return;
    }
    const timer = window.setTimeout(() => void load(orgId, searchQuery), 250);
    return () => window.clearTimeout(timer);
  }, [orgId, searchQuery, load]);

  useEffect(() => {
    if (!orgId) return;
    let active = true;
    void Promise.all([
      client.GET("/api/v1/roles").catch(() => ({ data: undefined, error: true })),
      client
        .GET("/api/v1/locations", { params: { query: { status: "active", limit: 100 } } })
        .catch(() => ({ data: undefined, error: true })),
    ]).then(([rolesResult, locationsResult]) => {
      if (!active) return;
      setRoleCatalog(rolesResult.error ? [] : (rolesResult.data?.roles ?? []));
      setLocations(locationsResult.error ? [] : (locationsResult.data?.items ?? []));
    });
    return () => {
      active = false;
    };
  }, [client, orgId]);

  useEffect(() => {
    if (!members || members.length === 0) return;
    let active = true;
    void (async () => {
      const catalog = await client
        .GET("/api/v1/roles")
        .catch(() => ({ data: undefined, error: true }));
      if (!active || catalog.error) return;
      const names = new Map(
        ((catalog.data as { roles?: { roleId: string; name: string }[] })?.roles ?? []).map(
          (r) => [r.roleId, r.name] as const,
        ),
      );
      const rows = await Promise.all(
        members.slice(0, 100).map((m) =>
          client
            .GET("/api/v1/memberships/{id}/roles", { params: { path: { id: m.membershipId } } })
            .then((r) =>
              r.error
                ? null
                : ([
                    m.membershipId,
                    [
                      ...new Set(
                        ((r.data?.roles ?? []) as { roleId: string; roleKey: string }[]).map(
                          (g) => names.get(g.roleId) ?? g.roleKey,
                        ),
                      ),
                    ],
                  ] as const),
            )
            .catch(() => null),
        ),
      );
      if (active) setMemberRoles(new Map(rows.filter((r) => r !== null)));
    })();
    return () => {
      active = false;
    };
  }, [client, members]);

  async function invite(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!orgId) return;
    setBusy(true);
    setError(null);
    setInviteLink(null);
    const { data, error: err } = await client.POST("/api/v1/orgs/{id}/invitations", {
      params: { path: { id: orgId } },
      body: { email: inviteEmail.trim() },
    });
    setBusy(false);
    if (err) {
      setError(
        "Could not record the invitation. A pending invite may already exist for that email.",
      );
      return;
    }
    if (data?.inviteUrl) {
      setInviteLink(data.inviteUrl);
      toast.show(`Invitation recorded for ${inviteEmail.trim()}. Share the link below with them.`, {
        tone: "success",
      });
    } else {
      toast.show(
        `Invitation recorded for ${inviteEmail.trim()} — but no link could be built (the server has no web app origin configured).`,
        { tone: "success" },
      );
    }
    setInviteEmail("");
    setInviteModalOpen(false);
    void load(orgId);
  }

  async function resendInvite(inv: Invitation): Promise<void> {
    if (!orgId) return;
    setError(null);
    setInviteLink(null);
    const { data, error: err } = await client.POST("/api/v1/orgs/{id}/invitations/{invId}/resend", {
      params: { path: { id: orgId, invId: inv.invitationId } },
    });
    if (err) {
      setError("Could not resend that invitation (it may no longer be pending).");
      return;
    }
    if (data?.inviteUrl) {
      setInviteLink(data.inviteUrl);
      toast.show(
        `Re-sent invitation for ${inv.email}. The old link no longer works — share this one.`,
        { tone: "success" },
      );
    }
    void load(orgId);
  }

  async function performRescind(): Promise<void> {
    if (!orgId || !confirmRescind) return;
    setRescindBusy(true);
    setError(null);
    const { error: err } = await client.DELETE("/api/v1/orgs/{id}/invitations/{invId}", {
      params: { path: { id: orgId, invId: confirmRescind.invitationId } },
    });
    setRescindBusy(false);
    if (err) {
      setError("Could not rescind that invitation.");
      setConfirmRescind(null);
      return;
    }
    toast.show(`Rescinded the invitation for ${confirmRescind.email}.`, { tone: "success" });
    setConfirmRescind(null);
    void load(orgId);
  }

  async function setStatus(m: Member, status: "active" | "suspended"): Promise<void> {
    if (!orgId) return;
    setError(null);
    const { error: err } = await client.PATCH("/api/v1/orgs/{id}/members/{mId}", {
      params: { path: { id: orgId, mId: m.membershipId } },
      body: { status },
    });
    if (err) {
      setError("Could not update that member (the last active admin can't be suspended).");
      return;
    }
    toast.show(`Member status updated to ${status}.`, { tone: "success" });
    void load(orgId);
  }

  async function performRevoke(): Promise<void> {
    if (!orgId || !confirmRevoke) return;
    setRevokeBusy(true);
    setError(null);
    const { error: err } = await client.DELETE("/api/v1/orgs/{id}/members/{mId}", {
      params: { path: { id: orgId, mId: confirmRevoke.membershipId } },
    });
    setRevokeBusy(false);
    if (err) {
      setError("Could not remove that member (the last active admin can't be removed).");
      setConfirmRevoke(null);
      return;
    }
    toast.show(
      `Removed ${confirmRevoke.displayName ?? confirmRevoke.email ?? "member"} from the organization.`,
      { tone: "success" },
    );
    if (selectedMemberId === confirmRevoke.membershipId) {
      setSelectedMemberId(null);
    }
    setConfirmRevoke(null);
    void load(orgId);
  }

  // Calculated Metrics for KPIs
  const activeCount = loadFailed
    ? null
    : (members?.filter((m) => m.status === "active").length ?? 0);
  const suspendedCount = loadFailed
    ? null
    : (members?.filter((m) => m.status === "suspended").length ?? 0);
  const adminCount = loadFailed
    ? null
    : (members?.filter((m) => m.isAdmin && m.status === "active").length ?? 0);
  const lockedCount = loadFailed
    ? null
    : (members?.filter((m) => m.accountStatus === "suspended" || m.accountStatus === "deactivated")
        .length ?? 0);

  // Filtered members list
  const filteredMembers = (members ?? []).filter((m) => {
    const nameStr = (m.displayName ?? "").toLowerCase();
    const emailStr = (m.email ?? "").toLowerCase();
    const usernameStr = (m.username ?? "").toLowerCase();
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q || nameStr.includes(q) || usernameStr.includes(q) || emailStr.includes(q);

    const matchesRole =
      roleFilter === "all" ||
      (roleFilter === "admin" && m.isAdmin) ||
      (roleFilter === "member" && !m.isAdmin);

    const matchesStatus =
      statusFilter === "all" ||
      (statusFilter === "password_change_required"
        ? m.credentialState === "password_change_required"
        : m.status === statusFilter);

    return matchesSearch && matchesRole && matchesStatus;
  });

  const selectedMember = (members ?? []).find((m) => m.membershipId === selectedMemberId) ?? null;
  const pendingInvitationsList = invitations.filter(
    (i) => i.status === "pending" || i.status === "expired",
  );

  const permissions = session?.permissions ?? [];
  const canCreateUser = permissions.includes("user.create") && permissions.includes("role.assign");
  const canInviteUser = permissions.includes("member.invite");
  const canResetPassword = permissions.includes("user.password.reset");
  const canManageRoles = permissions.includes("role.assign");
  const canManageMembership = permissions.includes("member.manage");
  const assignableRoles = roleCatalog.filter(
    (role) => role.enabled && role.permissionKeys.every((key) => permissions.includes(key)),
  );

  const hasActiveFilters = searchQuery !== "" || roleFilter !== "all" || statusFilter !== "all";
  const memberPageCount = Math.max(1, Math.ceil(filteredMembers.length / memberPageSize));
  const activeMemberPage = Math.min(memberPage, memberPageCount);
  const pagedMembers = filteredMembers.slice(
    (activeMemberPage - 1) * memberPageSize,
    activeMemberPage * memberPageSize,
  );
  const invitationPageCount = Math.max(
    1,
    Math.ceil(pendingInvitationsList.length / invitationPageSize),
  );
  const activeInvitationPage = Math.min(invitationPage, invitationPageCount);
  const pagedInvitations = pendingInvitationsList.slice(
    (activeInvitationPage - 1) * invitationPageSize,
    activeInvitationPage * invitationPageSize,
  );

  return (
    <>
      <div className={`wx-staff${selectedMember ? " has-drawer" : ""}`}>
        <div className="wx-staff-main">
          <header className="wx-page-head">
            <div>
              <h1 style={{ fontSize: "1.875rem" }}>Users</h1>
              <p>Manage staff accounts, roles, and organization access.</p>
            </div>
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              {canInviteUser ? (
                <button
                  type="button"
                  className="wx-btn-secondary"
                  onClick={() => setInviteModalOpen(true)}
                  disabled={!orgId}
                >
                  Invite User
                </button>
              ) : null}
              {canCreateUser ? (
                <button
                  type="button"
                  className="wx-btn-primary"
                  onClick={() => setCreateModalOpen(true)}
                  disabled={!orgId || assignableRoles.length === 0}
                >
                  <Glyph name="plus" size={16} /> Create User
                </button>
              ) : null}
            </div>
          </header>

          <nav className="wx-subtabs" aria-label="Administration">
            <Link to="/admin/staff" aria-current="page" className="is-current">
              Users
            </Link>
            <Link to="/roles">Roles</Link>
            <Link to="/admin/account">Organization</Link>
            <Link to="/medicaid/billing/trading-partner-credentials">Integrations</Link>
            <Link to="/audit">Audit Log</Link>
          </nav>

          {/* Error Banner */}
          {error ? (
            <div
              role="alert"
              style={{
                padding: "0.625rem 1rem",
                borderRadius: "var(--radius-md)",
                background: "color-mix(in srgb, var(--color-error) 12%, transparent)",
                border: "1px solid color-mix(in srgb, var(--color-error) 30%, transparent)",
                color: "var(--color-error)",
                fontSize: "0.85rem",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <Glyph name="alert" size={16} />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                style={{
                  border: "none",
                  background: "none",
                  color: "inherit",
                  cursor: "pointer",
                  fontWeight: 600,
                }}
              >
                ✕
              </button>
            </div>
          ) : null}

          {/* Generated Invite URL Banner */}
          {inviteLink ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.75rem",
                padding: "0.625rem 1rem",
                borderRadius: "var(--radius-md)",
                background: "var(--color-primary-tint)",
                border: "1px solid color-mix(in srgb, var(--color-primary) 25%, transparent)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                  flex: 1,
                  minWidth: 0,
                }}
              >
                <Glyph name="sparkle" size={16} />
                <span style={{ fontSize: "0.85rem", color: "var(--color-on-surface)" }}>
                  Invitation link:
                </span>
                <code className="wx-data-md" style={inviteLinkStyle}>
                  {inviteLink}
                </code>
              </div>
              <Button
                size="sm"
                tone="secondary"
                onClick={() => {
                  void navigator.clipboard.writeText(inviteLink);
                  toast.show("Invite link copied to clipboard", { tone: "success" });
                }}
              >
                Copy Link
              </Button>
            </div>
          ) : null}

          {/* biome-ignore lint/a11y/useSemanticElements: a named group of stat tiles, not a form's field set; <fieldset> would announce a form group and its default min-width stops the grid shrinking (same reason as the kit's StatGrid). */}
          <div
            style={statsGridStyle}
            role="group"
            aria-label="User summary for loaded organization roster"
          >
            <StatCard
              label={searchQuery ? "Active (matching)" : "Active Users"}
              value={activeCount}
            />
            <StatCard
              label="Pending Setup"
              value={
                loadFailed
                  ? null
                  : (members?.filter((m) => m.credentialState === "password_change_required")
                      .length ?? 0)
              }
            />
            <StatCard label="Suspended Users" value={suspendedCount} />
            <StatCard label="Pending Invitations" value={loadFailed ? null : pendingInvites} />
          </div>

          <div className="wx-staff-toolbar">
            <fieldset className="wx-seg">
              <legend className="wx-sr-only">Roster view</legend>
              <button
                type="button"
                aria-pressed={activeTab === "roster"}
                className={activeTab === "roster" ? "is-selected" : undefined}
                onClick={() => setActiveTab("roster")}
              >
                Users
                <span className="wx-seg-count wx-nums">{members?.length ?? 0}</span>
              </button>
              <button
                type="button"
                aria-pressed={activeTab === "invitations"}
                className={activeTab === "invitations" ? "is-selected" : undefined}
                onClick={() => setActiveTab("invitations")}
              >
                Pending Invites
                <span className="wx-seg-count wx-nums">{pendingInvitationsList.length}</span>
              </button>
            </fieldset>
            <span className="wx-row-sub wx-nums">
              {activeCount ?? "—"} active · {adminCount ?? "—"} admins
              {(suspendedCount ?? 0) > 0 ? ` · ${suspendedCount} suspended` : ""}
              {(lockedCount ?? 0) > 0 ? ` · ${lockedCount} locked` : ""}
            </span>
          </div>

          {activeTab === "roster" ? (
            <div className="wx-filter-panel">
              <label className="wx-search-field">
                <Glyph name="search" size={16} />
                <input
                  type="search"
                  placeholder="Search by name, username or email…"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setMemberPage(1);
                  }}
                  aria-label="Search staff"
                />
              </label>
              <label className="wx-filter-field">
                <span>Access</span>
                <select
                  className="wx-select"
                  value={roleFilter}
                  onChange={(e) => {
                    setRoleFilter(e.target.value as typeof roleFilter);
                    setMemberPage(1);
                  }}
                  aria-label="Filter by role"
                >
                  <option value="all">All users</option>
                  <option value="admin">Org Admin</option>
                  <option value="member">Member</option>
                </select>
              </label>
              <label className="wx-filter-field">
                <span>Status</span>
                <select
                  className="wx-select"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as typeof statusFilter);
                    setMemberPage(1);
                  }}
                  aria-label="Filter by status"
                >
                  <option value="all">All statuses</option>
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                  <option value="password_change_required">Password change required</option>
                </select>
              </label>
              {hasActiveFilters ? (
                <button
                  type="button"
                  className="wx-btn-secondary"
                  onClick={() => {
                    setSearchQuery("");
                    setRoleFilter("all");
                    setStatusFilter("all");
                    setMemberPage(1);
                  }}
                >
                  Reset
                </button>
              ) : null}
            </div>
          ) : null}

          {members === null ? (
            <div className="wx-list-state">
              <LoadingSpinner />
            </div>
          ) : activeTab === "invitations" ? (
            <div className="wx-list-table-wrap">
              <PendingInvitationsTable
                invitations={pagedInvitations}
                onResend={resendInvite}
                onRescind={setConfirmRescind}
              />
              <OffsetPagination
                page={activeInvitationPage}
                pageSize={invitationPageSize}
                totalItems={pendingInvitationsList.length}
                onPageChange={setInvitationPage}
                onPageSizeChange={(pageSize) => {
                  setInvitationPageSize(pageSize);
                  setInvitationPage(1);
                }}
                pageSizeOptions={STAFF_PAGE_SIZES}
                noun="invitations"
              />
            </div>
          ) : filteredMembers.length === 0 ? (
            <div className="wx-list-state">
              <EmptyState
                title={hasActiveFilters ? "No matching staff found" : "No staff members yet"}
                description={
                  hasActiveFilters
                    ? "Try adjusting your search criteria or clearing active filters."
                    : "Invite team members to your organization to get started."
                }
              />
            </div>
          ) : (
            <div className="wx-list-table-wrap">
              <table className="wx-list-table wx-list-table-static">
                <caption className="wx-sr-only">Organization users</caption>
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Username</th>
                    <th>Email</th>
                    <th>Roles</th>
                    <th>Status</th>
                    <th>Last Login</th>
                    <th>
                      <span className="wx-sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pagedMembers.map((m) => {
                    const roles = memberRoles.get(m.membershipId);
                    return (
                      <tr key={m.membershipId} aria-selected={selectedMemberId === m.membershipId}>
                        <td>
                          <button
                            type="button"
                            className="wx-staff-name"
                            onClick={() => setSelectedMemberId(m.membershipId)}
                          >
                            <MemberAvatarCell member={m} />
                          </button>
                        </td>
                        <td className="wx-data-md">{m.username ?? "Legacy account"}</td>
                        <td>{m.email ?? "Not provided"}</td>
                        <td>
                          {roles && roles.length > 0
                            ? roles.join(", ")
                            : m.isAdmin
                              ? "Org Admin"
                              : roles
                                ? "No role assigned"
                                : "Member"}
                          {m.isAdmin && roles && roles.length > 0 ? (
                            <div className="wx-row-sub">Org Admin</div>
                          ) : null}
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap" }}>
                            <StatusPill label={cap(m.status)} tone={STATUS_TONE[m.status]} />
                            {m.credentialState === "password_change_required" ? (
                              <StatusPill label="Password Change Required" tone="progress" />
                            ) : null}
                            {m.accountStatus === "deactivated" ? (
                              <StatusPill label="Deactivated" tone="neutral" />
                            ) : null}
                            {m.accountStatus === "suspended" ? (
                              <StatusPill label="Account Suspended" tone="error" />
                            ) : null}
                          </div>
                        </td>
                        <td className="wx-nums">{formatLogin(m.lastLoginAt)}</td>
                        <td style={{ textAlign: "right" }}>
                          <StaffActionDropdown
                            member={m}
                            onViewDetails={() => setSelectedMemberId(m.membershipId)}
                            onToggleStatus={(status) => setStatus(m, status)}
                            onRemove={() => setConfirmRevoke(m)}
                            onResetPassword={() => setResetMember(m)}
                            canResetPassword={canResetPassword}
                            canManageRoles={canManageRoles}
                            canManageMembership={canManageMembership}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <OffsetPagination
                page={activeMemberPage}
                pageSize={memberPageSize}
                totalItems={filteredMembers.length}
                onPageChange={setMemberPage}
                onPageSizeChange={(pageSize) => {
                  setMemberPageSize(pageSize);
                  setMemberPage(1);
                }}
                pageSizeOptions={STAFF_PAGE_SIZES}
                noun="staff members"
              />
            </div>
          )}
        </div>
        {selectedMember ? (
          <RightDetailPanel
            open={selectedMember !== null}
            title="User Details"
            onClose={() => setSelectedMemberId(null)}
            hideScrollbar
          >
            <StaffDrawerContent
              member={selectedMember}
              onStatusChange={(status) => setStatus(selectedMember, status)}
              onRemove={() => setConfirmRevoke(selectedMember)}
              onResetPassword={() => setResetMember(selectedMember)}
              canResetPassword={canResetPassword}
              canManageRoles={canManageRoles}
              canManageMembership={canManageMembership}
              roles={memberRoles.get(selectedMember.membershipId) ?? []}
            />
          </RightDetailPanel>
        ) : null}
      </div>

      {orgId ? (
        <CreateUserDialog
          open={createModalOpen}
          organizationId={orgId}
          roles={assignableRoles}
          locations={locations}
          draftKey={createUserDraftKey}
          restoreDraft={returningFromStepUp}
          onClose={() => setCreateModalOpen(false)}
          onCreated={() => void load(orgId, searchQuery)}
        />
      ) : null}

      {orgId ? (
        <ResetUserPasswordDialog
          open={resetMember !== null}
          organizationId={orgId}
          member={resetMember}
          onClose={() => setResetMember(null)}
          onReset={() => void load(orgId, searchQuery)}
        />
      ) : null}

      {/* Invite Staff Modal */}
      <Modal
        open={inviteModalOpen}
        onClose={() => setInviteModalOpen(false)}
        ariaLabel="Invite Staff Member"
      >
        <form
          onSubmit={invite}
          style={{ display: "flex", flexDirection: "column", gap: "1.25rem", padding: "1.5rem" }}
        >
          <h3
            style={{
              margin: 0,
              fontSize: "1.125rem",
              fontWeight: 600,
              color: "var(--color-on-surface)",
            }}
          >
            Invite Staff Member
          </h3>
          <p style={{ margin: 0, fontSize: "0.875rem", color: "var(--color-on-surface-variant)" }}>
            Send an invitation email to add a new team member to your organization roster.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
            <label
              htmlFor="invite-email-input"
              style={{ fontSize: "0.85rem", fontWeight: 600, color: "var(--color-on-surface)" }}
            >
              Email Address
            </label>
            <input
              id="invite-email-input"
              type="email"
              required
              placeholder="e.g. clinician@chartwarden.local"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              style={{ width: "100%", padding: "0.5rem 0.75rem" }}
            />
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: "0.5rem",
              paddingTop: "0.5rem",
              borderTop:
                "1px solid color-mix(in srgb, var(--color-outline-variant) 40%, transparent)",
            }}
          >
            <Button type="button" tone="tertiary" onClick={() => setInviteModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" tone="primary" disabled={busy || !inviteEmail.trim() || !orgId}>
              {busy ? "Sending..." : "Send Invitation"}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Confirm Revoke Dialog */}
      <ConfirmDialog
        open={confirmRevoke !== null}
        title="Remove Member?"
        description={`This will immediately revoke access for ${
          confirmRevoke?.displayName ?? confirmRevoke?.email ?? "this member"
        }. They will no longer be able to log in or access organization data.`}
        tone="danger"
        confirmLabel="Remove Member"
        pending={revokeBusy}
        onConfirm={() => void performRevoke()}
        onCancel={() => setConfirmRevoke(null)}
      />

      {/* Confirm Rescind Invitation Dialog */}
      <ConfirmDialog
        open={confirmRescind !== null}
        title="Rescind Invitation?"
        description={`The invite link sent to ${
          confirmRescind?.email ?? "this address"
        } will be invalidated immediately.`}
        tone="danger"
        confirmLabel="Rescind Invite"
        pending={rescindBusy}
        onConfirm={() => void performRescind()}
        onCancel={() => setConfirmRescind(null)}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Sub-components: Action Dropdown, Avatars, Drawer & Pending Table
// ---------------------------------------------------------------------------

function StaffActionDropdown({
  member,
  onViewDetails,
  onToggleStatus,
  onRemove,
  onResetPassword,
  canResetPassword,
  canManageRoles,
  canManageMembership,
}: {
  member: Member;
  onViewDetails: () => void;
  onToggleStatus: (status: "active" | "suspended") => void;
  onRemove: () => void;
  onResetPassword: () => void;
  canResetPassword: boolean;
  canManageRoles: boolean;
  canManageMembership: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent): void {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleKeyDown(e: KeyboardEvent): void {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} style={{ position: "relative", display: "inline-block" }}>
      <button
        type="button"
        className="wx-icon-link"
        aria-label="Actions menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Glyph name="more-horizontal" size={18} />
      </button>

      {open ? (
        <div
          style={{
            position: "absolute",
            right: 0,
            top: "calc(100% + 0.25rem)",
            width: "11rem",
            background: "var(--color-surface-lowest)",
            border: "1px solid color-mix(in srgb, var(--color-outline-variant) 50%, transparent)",
            borderRadius: "var(--radius-md)",
            boxShadow: "var(--shadow-float)",
            zIndex: 30,
            padding: "0.375rem",
            display: "flex",
            flexDirection: "column",
            gap: "0.125rem",
          }}
        >
          <button
            type="button"
            style={dropdownItemStyle(false)}
            onClick={() => {
              setOpen(false);
              onViewDetails();
            }}
          >
            <Glyph name="eye" size={14} />
            <span>View details</span>
          </button>

          {canManageRoles ? (
            <button
              type="button"
              style={dropdownItemStyle(false)}
              onClick={() => {
                setOpen(false);
                onViewDetails();
              }}
            >
              <Glyph name="users" size={14} />
              <span>Edit roles</span>
            </button>
          ) : null}

          {canResetPassword && member.accountStatus !== "deactivated" ? (
            <button
              type="button"
              style={dropdownItemStyle(false)}
              onClick={() => {
                setOpen(false);
                onResetPassword();
              }}
            >
              <Glyph name="lock" size={14} />
              <span>Reset password</span>
            </button>
          ) : null}

          {canManageMembership && member.status === "active" ? (
            <button
              type="button"
              style={dropdownItemStyle(false)}
              onClick={() => {
                setOpen(false);
                onToggleStatus("suspended");
              }}
            >
              <Glyph name="block" size={14} />
              <span>Suspend</span>
            </button>
          ) : canManageMembership && member.status === "suspended" ? (
            <button
              type="button"
              style={dropdownItemStyle(false)}
              onClick={() => {
                setOpen(false);
                onToggleStatus("active");
              }}
            >
              <Glyph name="check" size={14} />
              <span>Reactivate</span>
            </button>
          ) : null}

          {canManageMembership && member.status !== "revoked" ? (
            <button
              type="button"
              style={dropdownItemStyle(true)}
              onClick={() => {
                setOpen(false);
                onRemove();
              }}
            >
              <Glyph name="close" size={14} />
              <span>Remove member</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MemberAvatarCell({ member }: { member: Member }): JSX.Element {
  const name =
    member.displayName ?? member.username ?? member.email ?? member.membershipId.slice(0, 8);
  const initials = getInitials(name);
  const isLocked = member.accountStatus === "suspended" || member.accountStatus === "deactivated";

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
      <div
        aria-hidden
        style={{
          width: "2.25rem",
          height: "2.25rem",
          borderRadius: "9999px",
          background: "var(--color-primary-tint)",
          color: "var(--color-primary)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontWeight: 600,
          fontSize: "0.85rem",
          flexShrink: 0,
        }}
      >
        {initials}
      </div>
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.375rem" }}>
          <span style={{ fontWeight: 600, color: "var(--color-on-surface)" }}>{name}</span>
          {isLocked ? <StatusPill label="Locked" tone="error" glyph="lock" /> : null}
        </div>
        <span style={{ fontSize: "0.75rem", color: "var(--color-on-surface-variant)" }}>
          {member.username ? `@${member.username}` : "Legacy email account"}
        </span>
      </div>
    </div>
  );
}

function StaffDrawerContent({
  member,
  onStatusChange,
  onRemove,
  onResetPassword,
  canResetPassword,
  canManageRoles,
  canManageMembership,
  roles,
}: {
  member: Member;
  onStatusChange: (status: "active" | "suspended") => void;
  onRemove: () => void;
  onResetPassword: () => void;
  canResetPassword: boolean;
  canManageRoles: boolean;
  canManageMembership: boolean;
  roles: readonly string[];
}): JSX.Element {
  const isLocked = member.accountStatus === "suspended" || member.accountStatus === "deactivated";
  const name =
    member.displayName ?? member.username ?? member.email ?? member.membershipId.slice(0, 8);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem", paddingTop: "0.5rem" }}>
      {/* Header Profile Summary */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.875rem",
          paddingBottom: "1rem",
          borderBottom:
            "1px solid color-mix(in srgb, var(--color-outline-variant) 40%, transparent)",
        }}
      >
        <div
          style={{
            width: "3rem",
            height: "3rem",
            borderRadius: "9999px",
            background: "var(--color-primary-tint)",
            color: "var(--color-primary)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontWeight: 600,
            fontSize: "1.1rem",
            flexShrink: 0,
          }}
        >
          {getInitials(name)}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.15rem" }}>
          <div style={{ fontWeight: 600, fontSize: "1.1rem", color: "var(--color-on-surface)" }}>
            {name}
          </div>
          <div style={{ fontSize: "0.8rem", color: "var(--color-on-surface-variant)" }}>
            {member.username ? `@${member.username}` : "Legacy email account"}
          </div>
          <div style={{ display: "flex", gap: "0.375rem", marginTop: "0.25rem" }}>
            <StatusPill label={cap(member.status)} tone={STATUS_TONE[member.status]} />
            {member.isAdmin ? <StatusPill label="Org Admin" tone="progress" /> : null}
          </div>
        </div>
      </div>

      {/* Profile */}
      <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        <h4
          style={{
            margin: 0,
            fontSize: "0.8rem",
            color: "var(--color-on-surface-variant)",
          }}
        >
          Profile
        </h4>
        <div style={detailGridStyle}>
          <DetailRow label="Membership ID" value={member.membershipId} isCode />
          <DetailRow label="User ID" value={member.userId} isCode />
          <DetailRow label="Username" value={member.username ?? "Legacy account"} />
          <DetailRow label="Email" value={member.email ?? "Not provided"} />
          <DetailRow label="Last Login" value={formatDate(member.lastLoginAt)} />
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        <h4 style={{ margin: 0, fontSize: "0.8rem", color: "var(--color-on-surface-variant)" }}>
          Organization Access
        </h4>
        <div style={detailGridStyle}>
          <DetailRow label="Membership Status" value={cap(member.status)} />
          <DetailRow
            label="Assigned Roles"
            value={roles.length > 0 ? roles.join(", ") : "No role assigned"}
          />
          <DetailRow
            label="Assigned Locations"
            value={`${member.defaultLocationIds.length} location(s)`}
          />
        </div>
      </div>

      {/* Security Status */}
      <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
        <h4
          style={{
            margin: 0,
            fontSize: "0.8rem",
            color: "var(--color-on-surface-variant)",
          }}
        >
          Security & Access State
        </h4>
        <div
          style={{
            padding: "0.75rem",
            borderRadius: "var(--radius-md)",
            background: isLocked
              ? "color-mix(in srgb, var(--color-error) 10%, transparent)"
              : "var(--color-surface-low)",
            border: `1px solid color-mix(in srgb, ${isLocked ? "var(--color-error)" : "var(--color-outline-variant)"} 40%, transparent)`,
            fontSize: "0.85rem",
            color: "var(--color-on-surface)",
          }}
        >
          {isLocked ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                color: "var(--color-error)",
              }}
            >
              <Glyph name="lock" size={16} />
              <span>User account is locked or deactivated.</span>
            </div>
          ) : (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                color: "var(--color-success)",
              }}
            >
              <Glyph name="check-circle" size={16} />
              <span>
                {member.credentialState === "password_change_required"
                  ? "Password change is required before workspace access."
                  : "Account credentials are active."}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Embedded Role Editor */}
      {canManageRoles ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "0.5rem",
            paddingTop: "0.5rem",
            borderTop:
              "1px solid color-mix(in srgb, var(--color-outline-variant) 40%, transparent)",
          }}
        >
          <h4
            style={{
              margin: 0,
              fontSize: "0.8rem",
              color: "var(--color-on-surface-variant)",
            }}
          >
            Assigned Roles
          </h4>
          <MemberRoleEditor membershipId={member.membershipId} memberLabel={name} />
        </div>
      ) : null}

      {/* Lifecycle Actions */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "0.5rem",
          paddingTop: "1rem",
          borderTop: "1px solid color-mix(in srgb, var(--color-outline-variant) 40%, transparent)",
        }}
      >
        <h4
          style={{
            margin: 0,
            fontSize: "0.8rem",
            color: "var(--color-on-surface-variant)",
          }}
        >
          Lifecycle Actions
        </h4>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {canResetPassword && member.accountStatus !== "deactivated" ? (
            <Button tone="secondary" size="sm" onClick={onResetPassword}>
              Reset Password
            </Button>
          ) : null}
          {canManageMembership && member.status === "active" ? (
            <Button tone="secondary" size="sm" onClick={() => onStatusChange("suspended")}>
              Suspend Member
            </Button>
          ) : canManageMembership && member.status === "suspended" ? (
            <Button tone="primary" size="sm" onClick={() => onStatusChange("active")}>
              Reactivate Member
            </Button>
          ) : null}

          {canManageMembership && member.status !== "revoked" ? (
            <Button tone="danger" size="sm" onClick={onRemove}>
              Remove Member
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function DetailRow({
  label,
  value,
  isCode = false,
}: {
  label: string;
  value: string;
  isCode?: boolean;
}): JSX.Element {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        fontSize: "0.85rem",
      }}
    >
      <span style={{ color: "var(--color-on-surface-variant)" }}>{label}</span>
      {isCode ? (
        <code
          className="wx-data-md"
          style={{
            fontSize: "0.75rem",
            background: "var(--color-surface-container)",
            padding: "0.1rem 0.3rem",
            borderRadius: "var(--radius-sm)",
          }}
        >
          {value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-6)}` : value}
        </code>
      ) : (
        <span style={{ fontWeight: 500, color: "var(--color-on-surface)" }}>{value}</span>
      )}
    </div>
  );
}

function PendingInvitationsTable({
  invitations,
  onResend,
  onRescind,
}: {
  invitations: Invitation[];
  onResend: (inv: Invitation) => void;
  onRescind: (inv: Invitation) => void;
}): JSX.Element {
  if (invitations.length === 0) {
    return (
      <div style={{ padding: "2rem 1.5rem" }}>
        <EmptyState
          title="No pending invitations"
          description="All invitations have been accepted or processed."
        />
      </div>
    );
  }

  return (
    <div style={{ width: "100%", overflowX: "auto", padding: "0 1.5rem 1.5rem 1.5rem" }}>
      <table
        style={{
          display: "table",
          width: "100%",
          borderCollapse: "collapse",
          fontSize: "0.875rem",
        }}
      >
        <thead>
          <tr
            style={{
              textAlign: "left",
              color: "var(--color-on-surface-variant)",
              borderBottom:
                "1px solid color-mix(in srgb, var(--color-outline-variant) 40%, transparent)",
              background: "var(--color-surface-low)",
            }}
          >
            <th style={{ ...thStyle, width: "45%" }}>Email</th>
            <th style={{ ...thStyle, width: "20%" }}>Status</th>
            <th style={{ ...thStyle, width: "20%" }}>Expires</th>
            <th style={{ ...thStyle, width: "15%", textAlign: "right" }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {invitations.map((inv) => (
            <tr
              key={inv.invitationId}
              style={{
                borderBottom:
                  "1px solid color-mix(in srgb, var(--color-outline-variant) 30%, transparent)",
              }}
            >
              <td style={tdStyle}>
                <span style={{ fontWeight: 500, color: "var(--color-on-surface)" }}>
                  {inv.email}
                </span>
              </td>
              <td style={tdStyle}>
                <StatusPill label={cap(inv.status)} tone={INVITE_STATUS_TONE[inv.status]} />
              </td>
              <td style={{ ...tdStyle, fontVariantNumeric: "tabular-nums" }}>
                {formatDate(inv.expiresAt)}
              </td>
              <td style={{ ...tdStyle, textAlign: "right" }}>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.375rem" }}>
                  <Button size="sm" tone="secondary" onClick={() => onResend(inv)}>
                    Resend
                  </Button>
                  <Button size="sm" tone="danger" onClick={() => onRescind(inv)}>
                    Rescind
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: number | null }): JSX.Element {
  return (
    <div style={statCardStyle}>
      <span style={{ color: "var(--color-on-surface-variant)", fontSize: "0.76rem" }}>{label}</span>
      <strong className="wx-nums" style={{ fontSize: "1.35rem" }}>
        {value ?? "—"}
      </strong>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers & Utility Styles
// ---------------------------------------------------------------------------

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatLogin(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} ${d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/[\s,._@-]+/)
    .filter(Boolean);
  if (parts.length === 0) return "U";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
}

const cap = (s: string): string => s.replace(/\b\w/g, (c) => c.toUpperCase());

const thStyle = {
  padding: "0.625rem 1rem",
  fontWeight: 600,
  fontSize: "0.75rem",
};

const tdStyle = {
  padding: "0.75rem 1rem",
  verticalAlign: "middle" as const,
};

const inviteLinkStyle = {
  padding: "0.2rem 0.5rem",
  background: "var(--color-surface-lowest)",
  border: "1px solid color-mix(in srgb, var(--color-primary) 30%, transparent)",
  borderRadius: "var(--radius-sm)",
  fontSize: "0.8rem",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap" as const,
  maxWidth: "20rem",
};

const dropdownItemStyle = (isDanger: boolean) => ({
  display: "flex",
  alignItems: "center",
  gap: "0.5rem",
  width: "100%",
  padding: "0.4rem 0.5rem",
  border: "none",
  background: "transparent",
  color: isDanger ? "var(--color-error)" : "var(--color-on-surface)",
  fontSize: "0.825rem",
  borderRadius: "var(--radius-sm)",
  cursor: "pointer",
  textAlign: "left" as const,
});

const detailGridStyle = {
  display: "flex",
  flexDirection: "column" as const,
  gap: "0.5rem",
  padding: "0.75rem",
  borderRadius: "var(--radius-md)",
  background: "var(--color-surface-low)",
};

const statsGridStyle = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(9rem, 1fr))",
  gap: "0.75rem",
};

const statCardStyle = {
  display: "flex",
  flexDirection: "column" as const,
  gap: "0.25rem",
  padding: "0.85rem 1rem",
  border: "1px solid var(--color-outline-variant)",
  borderRadius: "var(--radius-lg)",
  background: "var(--color-surface-lowest)",
};
