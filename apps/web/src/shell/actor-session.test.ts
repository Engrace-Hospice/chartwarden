// apps/web/src/shell — actor-session mapping + nav gating tests (FB-T15). Pure functions, so
// they run in the node test env without React/DOM. Proves the shell reflects (never invents)
// the server-resolved roles/permissions: role-scoped tiles, fail-open when the set is unknown.
import { describe, expect, it } from "vitest";
import {
  type ActorContextResponse,
  canSeeScreen,
  guardChromedRoute,
  isScreenDenied,
  needsOrgSelection,
  toSession,
} from "./actor-session";
import type { Session } from "./session";

const ORG_BOUND: ActorContextResponse = {
  userId: "u_1",
  organizationId: "org_a",
  organizationName: "Engrace",
  membershipId: "m_1",
  displayName: "Robin Nightingale",
  roles: ["clinical_rn"],
  providerEntityIds: ["pe-a"],
  locationIds: [],
  orgWidePatientScope: false,
  isAdmin: false,
  permissions: ["patient.read", "messaging.read"],
  organizationStage: "live",
  syntheticBillingPreparation: false,
  syntheticClinicalPreparation: false,
};

describe("FB-T15 toSession — maps the live actor context into the shell Session", () => {
  it("carries roles, membership, org name and the effective permission set", () => {
    const s = toSession(ORG_BOUND);
    expect(s).toMatchObject({
      userId: "u_1",
      organizationId: "org_a",
      organizationName: "Engrace",
      membershipId: "m_1",
      displayName: "Robin Nightingale",
      roles: ["clinical_rn"],
      permissions: ["patient.read", "messaging.read"],
      isAdmin: false,
    });
  });

  it("a pre-org context (no org/membership/roles) maps to an empty org id and no membership", () => {
    const s = toSession({
      userId: "u_2",
      organizationId: null,
      organizationName: null,
      membershipId: null,
      displayName: null,
      roles: [],
      providerEntityIds: [],
      locationIds: [],
      orgWidePatientScope: false,
      isAdmin: false,
      permissions: [],
      organizationStage: "live",
      syntheticBillingPreparation: false,
      syntheticClinicalPreparation: false,
    });
    expect(s.organizationId).toBe("");
    expect(s.membershipId).toBeUndefined();
    expect(s.displayName).toBeUndefined();
    expect(s.roles).toEqual([]);
  });
});

describe("toSession — organizationStage (slice 7A adds it to the auth context)", () => {
  const withStage = (stage: unknown): ActorContextResponse =>
    ({ ...ORG_BOUND, organizationStage: stage }) as ActorContextResponse;

  it("carries onboarding and live through", () => {
    expect(toSession(withStage("onboarding")).organizationStage).toBe("onboarding");
    expect(toSession(withStage("live")).organizationStage).toBe("live");
  });

  it("leaves the stage undefined when the server sends none or something unknown (fail open to the normal shell)", () => {
    expect(toSession(withStage(undefined)).organizationStage).toBeUndefined();
    expect(toSession(withStage("suspended")).organizationStage).toBeUndefined();
    expect(toSession(withStage(null)).organizationStage).toBeUndefined();
  });
});

describe("toSession — synthetic billing preparation hint", () => {
  it("carries only the server's explicit true value", () => {
    expect(
      toSession({ ...ORG_BOUND, syntheticBillingPreparation: true } as ActorContextResponse),
    ).toMatchObject({ syntheticBillingPreparation: true });
    expect(
      toSession({ ...ORG_BOUND, syntheticBillingPreparation: false } as ActorContextResponse),
    ).toMatchObject({ syntheticBillingPreparation: false });
    expect(
      toSession({
        ...ORG_BOUND,
        syntheticBillingPreparation: "true",
      } as unknown as ActorContextResponse),
    ).toMatchObject({ syntheticBillingPreparation: false });
  });
});

describe("toSession — synthetic clinical preparation hint", () => {
  it("carries only the server's explicit true value", () => {
    expect(
      toSession({ ...ORG_BOUND, syntheticClinicalPreparation: true } as ActorContextResponse),
    ).toMatchObject({ syntheticClinicalPreparation: true });
    expect(
      toSession({ ...ORG_BOUND, syntheticClinicalPreparation: false } as ActorContextResponse),
    ).toMatchObject({ syntheticClinicalPreparation: false });
    expect(
      toSession({
        ...ORG_BOUND,
        syntheticClinicalPreparation: "true",
      } as unknown as ActorContextResponse),
    ).toMatchObject({ syntheticClinicalPreparation: false });
  });
});

describe("needsOrgSelection — shell pre-org guard", () => {
  it("is true for a resolved session with no bound org (post-login, pre-select)", () => {
    const preOrg = toSession({
      userId: "u_2",
      organizationId: null,
      organizationName: null,
      membershipId: null,
      displayName: null,
      roles: [],
      providerEntityIds: [],
      locationIds: [],
      orgWidePatientScope: false,
      isAdmin: false,
      permissions: [],
      organizationStage: "live",
      syntheticBillingPreparation: false,
      syntheticClinicalPreparation: false,
    });
    expect(needsOrgSelection(preOrg)).toBe(true);
  });

  it("is false for a bound session (has an organizationId)", () => {
    expect(needsOrgSelection(toSession(ORG_BOUND))).toBe(false);
  });

  it("is false while loading or signed out (null) — no redirect, no flicker", () => {
    expect(needsOrgSelection(null)).toBe(false);
  });
});

describe("FB-T15 canSeeScreen — role-scoped nav/tile gating", () => {
  const session: Session = toSession(ORG_BOUND);

  it("an ungated screen is always visible", () => {
    expect(canSeeScreen({}, session)).toBe(true);
    expect(canSeeScreen({}, null)).toBe(true);
  });

  it("a gated screen shows only when the actor holds the key", () => {
    expect(canSeeScreen({ requiredPermission: "patient.read" }, session)).toBe(true);
    expect(canSeeScreen({ requiredPermission: "audit.read" }, session)).toBe(false);
  });

  it("a mixed-permission screen is visible when the actor holds any required key", () => {
    const noticeReader: Session = { ...session, permissions: ["billing.notr.read"] };
    const screen = { requiredAnyPermission: ["billing.noe.read", "billing.notr.read"] };
    expect(canSeeScreen(screen, noticeReader)).toBe(true);
    expect(isScreenDenied(screen, noticeReader)).toBe(false);
    expect(canSeeScreen(screen, { ...noticeReader, permissions: ["billing.claim.read"] })).toBe(
      false,
    );
    expect(isScreenDenied(screen, { ...noticeReader, permissions: ["billing.claim.read"] })).toBe(
      true,
    );
  });

  it("when the permission set is unknown (no session yet) gated screens FAIL CLOSED — hidden (audit #6)", () => {
    expect(canSeeScreen({ requiredPermission: "audit.read" }, null)).toBe(false);
    const noPerms: Session = { userId: "u", organizationId: "org_a" };
    expect(canSeeScreen({ requiredPermission: "audit.read" }, noPerms)).toBe(false);
  });
});

describe("isScreenDenied — direct-URL gating (#592 F-025)", () => {
  const session: Session = toSession(ORG_BOUND);

  it("denies a gated screen the actor is known not to hold, so a typed URL cannot open its form", () => {
    expect(isScreenDenied({ requiredPermission: "audit.read" }, session)).toBe(true);
  });

  it("allows a gated screen the actor holds, and any ungated screen", () => {
    expect(isScreenDenied({ requiredPermission: "patient.read" }, session)).toBe(false);
    expect(isScreenDenied({}, session)).toBe(false);
  });

  it("does not deny while the permission set is unknown — the server stays the enforcer", () => {
    const noPerms: Session = { userId: "u", organizationId: "org_a" };
    expect(isScreenDenied({ requiredPermission: "audit.read" }, noPerms)).toBe(false);
    expect(isScreenDenied({ requiredPermission: "audit.read" }, null)).toBe(false);
  });
});

describe("guardChromedRoute — chromed-route session guard (audit #6)", () => {
  it("shows a spinner while the session is loading (no chrome flash, no premature redirect)", () => {
    expect(guardChromedRoute("loading")).toBe("loading");
  });

  it("redirects an anonymous actor to sign-in", () => {
    expect(guardChromedRoute("anonymous")).toBe("redirect");
  });

  it("allows an authenticated actor into the app frame", () => {
    expect(guardChromedRoute("authenticated")).toBe("allow");
  });

  it("shows the offline page for an outage — never forces a sign-out (TASK-033 / FLOW-004)", () => {
    expect(guardChromedRoute("outage")).toBe("outage");
  });
});
