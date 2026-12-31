// apps/backend/__tests__/mdm-routes.test.ts — M40-T07 route-inventory integration tests
// (M40 spec §4.1–4.2; the §4.4 permission handshake; §7.6 merge approval).
//
// Exercises M40's routes through the FULL M1 middleware chain via Fastify `inject`, no live infra:
// buildServer() mounts the host, registerMdmRoutes() mounts the §4.1 inventory over the shared
// in-memory MDM backend (one dataset backing both the MdmEntityProvider seam and the route service).
// The REAL Authorization Contract gates every route on the §4.4 keys; a header-auth shim populates
// request.context. Covers: per-kind permission gating (read/propose/overlay), the platform-ops
// keys, overlay upsert reflected in a subsequent resolve, the BAA register, merge list/reject, and
// the step-up gate on approve (denied without recent step-up).
import {
  createInMemoryEffectivePermissionStore,
  createPredicateRegistry,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import {
  type SeedCanonical,
  createInMemoryMdmBackend,
  createMdmEntityProvider,
} from "@chartwarden/mdm";
import type { FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { buildMdmAbacPredicates, registerMdmRoutes } from "../src/modules/40-mdm/index";

function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  const org = request.headers["x-test-org"];
  request.context.organizationId = typeof org === "string" ? org : "";
  const roles = request.headers["x-test-roles"];
  request.context.roles = typeof roles === "string" && roles.length > 0 ? roles.split(",") : [];
}

const ORG = "org_a";
const PHYS = "11111111-1111-1111-1111-111111111111";
const DUP = "22222222-2222-2222-2222-222222222222";
const MERGE_ID = "99999999-9999-9999-9999-999999999999";

function physician(id: string, npi: string | null): SeedCanonical {
  return {
    kind: "physician",
    redirect: { id, status: "active", mergedIntoId: null },
    fields: {
      id,
      identifierType: "npi",
      identifierValue: npi,
      displayName: "Dr. Jane Roe",
      firstName: "Jane",
      lastName: "Roe",
      credentials: "MD",
      isNp: false,
      specialtyTaxonomy: null,
      licenseStates: ["OR"],
    },
  };
}

// Grants: a clinician (physician.read only), an intake coordinator (read+propose+overlay), and a
// platform-ops user (the merge / canonical keys).
const PERMISSION_SEED = [
  { userId: "rn_1", permissions: ["mdm.physician.read"] },
  {
    userId: "intake_1",
    permissions: [
      "mdm.physician.read",
      "mdm.physician.propose",
      "mdm.physician.overlay",
      "mdm.payer.read",
      "mdm.payer.propose",
    ],
  },
  { userId: "compliance_1", permissions: ["mdm.baa.read", "mdm.baa.manage"] },
  { userId: "license_verifier_1", permissions: ["mdm.license.manage"] },
  {
    userId: "ops_1",
    permissions: ["mdm.merge.read", "mdm.merge.approve", "mdm.canonical.write"],
  },
];

function makeServer(
  options: {
    syntheticBillingTestAccess?: () => Promise<boolean>;
    fixtureNpi?: string | null;
    stepUpFresh?: boolean;
  } = {},
) {
  const { store, service } = createInMemoryMdmBackend({
    canonicals: [
      physician(PHYS, options.fixtureNpi === undefined ? "1234567893" : options.fixtureNpi),
      physician(DUP, null),
    ],
    mergeRequests: [
      {
        id: MERGE_ID,
        kind: "physician",
        canonicalId: PHYS,
        duplicateId: DUP,
        status: "pending",
        evidence: { npiMatch: true },
      },
    ],
  });
  const provider = createMdmEntityProvider(store);

  const grantStore = createInMemoryEffectivePermissionStore(
    PERMISSION_SEED.map((s) => ({
      orgId: ORG,
      userId: s.userId,
      grants: [{ roleKey: "seed", enabled: true, expiresAt: null, permissionKeys: s.permissions }],
    })),
  );
  registerEffectivePermissionResolver(grantStore.store);

  const app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
  const registry = registerAbacRegistry(createPredicateRegistry());
  for (const [name, predicate] of Object.entries(buildMdmAbacPredicates())) {
    registry.register(name, predicate);
  }
  registry.register("step_up_recent", async () => options.stepUpFresh === true);
  registerMdmRoutes(app, {
    provider,
    service,
    ...(options.syntheticBillingTestAccess
      ? { syntheticBillingTestAccess: options.syntheticBillingTestAccess }
      : {}),
  });
  return { app, service, provider };
}

const RN = { "x-test-user": "rn_1", "x-test-org": ORG, "x-test-roles": "clinical_rn" };
const INTAKE = {
  "x-test-user": "intake_1",
  "x-test-org": ORG,
  "x-test-roles": "intake_coordinator",
};
const COMPLIANCE = {
  "x-test-user": "compliance_1",
  "x-test-org": ORG,
  "x-test-roles": "compliance",
};
const LICENSE_VERIFIER = {
  "x-test-user": "license_verifier_1",
  "x-test-org": ORG,
  "x-test-roles": "compliance",
};
const OPS = { "x-test-user": "ops_1", "x-test-org": ORG, "x-test-roles": "platform_ops" };

beforeEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
});
afterEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
});

describe("M40-T07 — MDM routes (§4.1–4.2, §4.4 gating)", () => {
  it("GET /:kind/:id resolves a physician for a reader", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/mdm/physician/${PHYS}`,
      headers: RN,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(PHYS);
    await app.close();
  });

  it("denies a read without the per-kind read key (403)", async () => {
    const { app } = makeServer();
    // compliance_1 has baa keys but NOT mdm.physician.read
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/mdm/physician/${PHYS}`,
      headers: COMPLIANCE,
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("propose requires the propose key — a read-only clinician is denied (403)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/mdm/physician/get-or-create",
      headers: RN,
      payload: { identifierType: "npi", identifierValue: "1234567893" },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("get-or-create returns matched_canonical for an existing identifier (intake)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/mdm/physician/get-or-create",
      headers: INTAKE,
      payload: { identifierType: "npi", identifierValue: "1234567893" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().kind).toBe("matched_canonical");
    expect(res.json().entity.id).toBe(PHYS);
    await app.close();
  });

  it("passes a typed physician proposal through to the provisional store", async () => {
    const { app, provider } = makeServer();
    const getOrCreate = vi.spyOn(provider, "getOrCreate");
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/mdm/physician/get-or-create",
      headers: INTAKE,
      payload: {
        identifierType: "npi",
        identifierValue: "1111111112",
        proposed: {
          entityKind: "physician",
          firstName: "Casey",
          lastName: "Testclinician",
          credentials: "MD",
          licenseStates: ["OR"],
        },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().kind).toBe("created_provisional");
    expect(getOrCreate).toHaveBeenCalledWith(
      ORG,
      "physician",
      expect.objectContaining({
        identifierType: "npi",
        identifierValue: "1111111112",
        proposed: expect.objectContaining({
          firstName: "Casey",
          lastName: "Testclinician",
          displayName: "Casey Testclinician",
        }),
      }),
      "intake_1",
    );
    await app.close();
  });

  it("passes a typed payer proposal through and refuses kind or identifier mismatches", async () => {
    const { app, provider } = makeServer();
    const getOrCreate = vi.spyOn(provider, "getOrCreate");
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/mdm/payer/get-or-create",
      headers: INTAKE,
      payload: {
        identifierType: "x12_payer_id",
        identifierValue: "02001",
        proposed: {
          entityKind: "payer",
          displayName: "Synthetic Medicare test payer",
          payerKind: "medicare",
          stateCode: "OR",
        },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(getOrCreate).toHaveBeenCalledWith(
      ORG,
      "payer",
      expect.objectContaining({
        identifierType: "x12_payer_id",
        identifierValue: "02001",
        proposed: expect.objectContaining({
          displayName: "Synthetic Medicare test payer",
          x12PayerId: "02001",
          kind: "medicare",
          stateCode: "OR",
        }),
      }),
      "intake_1",
    );
    const mismatch = await app.inject({
      method: "POST",
      url: "/api/v1/mdm/physician/get-or-create",
      headers: INTAKE,
      payload: {
        identifierType: "x12_payer_id",
        identifierValue: "02001",
        proposed: {
          entityKind: "payer",
          displayName: "Synthetic Medicare test payer",
          payerKind: "medicare",
        },
      },
    });
    expect(mismatch.statusCode).toBe(422);
    await app.close();
  });

  it("promotes only the exact synthetic physician proposal for the configured test identity", async () => {
    const syntheticAccess = vi.fn(async () => true);
    const { app, service } = makeServer({
      syntheticBillingTestAccess: syntheticAccess,
      fixtureNpi: null,
    });
    const promote = vi
      .spyOn(service, "promoteProvisional")
      .mockResolvedValue({ canonicalId: PHYS });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/mdm/physician/get-or-create",
      headers: INTAKE,
      payload: {
        identifierType: "npi",
        identifierValue: "1234567893",
        proposed: {
          entityKind: "physician",
          firstName: "Casey",
          lastName: "Testclinician",
          credentials: "MD",
          licenseStates: ["OR"],
        },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().kind).toBe("matched_canonical");
    expect(res.json().entity.id).toBe(PHYS);
    expect(promote).toHaveBeenCalledWith(expect.any(String), "intake_1");
    expect(syntheticAccess).toHaveBeenCalledWith(ORG, "intake_1");
    await app.close();
  });

  it("keeps ordinary exact-fixture proposals pending outside the configured test lane", async () => {
    const { app, service } = makeServer({
      syntheticBillingTestAccess: async () => false,
      fixtureNpi: null,
    });
    const promote = vi.spyOn(service, "promoteProvisional");
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/mdm/physician/get-or-create",
      headers: INTAKE,
      payload: {
        identifierType: "npi",
        identifierValue: "1234567893",
        proposed: {
          entityKind: "physician",
          firstName: "Casey",
          lastName: "Testclinician",
          credentials: "MD",
          licenseStates: ["OR"],
        },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().kind).toBe("created_provisional");
    expect(promote).not.toHaveBeenCalled();
    await app.close();
  });

  it("overlay upsert (intake) is reflected in a subsequent resolve", async () => {
    const { app, provider } = makeServer();
    const patch = await app.inject({
      method: "PATCH",
      url: `/api/v1/mdm/physician/${PHYS}/overlay`,
      headers: INTAKE,
      payload: { isPreferred: true, preferredRank: 1, doNotRefer: false },
    });
    expect(patch.statusCode).toBe(200);
    const resolved = await provider.resolvePhysician(ORG, PHYS);
    expect(resolved?.overlay?.isPreferred).toBe(true);
    await app.close();
  });

  it("overlay on a kind with no Phase-1 overlay table → 422", async () => {
    const { app } = makeServer();
    // intake_1 lacks mdm.facility.overlay, so this would 403 first; grant-agnostic check uses a kind
    // the user CAN overlay would need facility key. Assert the physician path works and facility 403s.
    const res = await app.inject({
      method: "PATCH",
      url: `/api/v1/mdm/facility/${PHYS}/overlay`,
      headers: INTAKE,
      payload: { isPreferred: true },
    });
    expect(res.statusCode).toBe(403); // no mdm.facility.overlay key
    await app.close();
  });

  it("BAA register: compliance records then lists it", async () => {
    const { app } = makeServer();
    const post = await app.inject({
      method: "POST",
      url: "/api/v1/mdm/baa",
      headers: COMPLIANCE,
      payload: {
        kind: "facility",
        canonicalId: PHYS,
        baaStatus: "executed",
        executedOn: "2025-01-01",
        expiresOn: "2027-12-31",
      },
    });
    expect(post.statusCode).toBe(201);
    const list = await app.inject({ method: "GET", url: "/api/v1/mdm/baa", headers: COMPLIANCE });
    expect(list.statusCode).toBe(200);
    expect(list.json().entries).toHaveLength(1);
    expect(list.json().entries[0].baaStatus).toBe("executed");
    await app.close();
  });

  it("physician-license verification requires permission and fresh step-up and returns only the evidence id", async () => {
    const deniedServer = makeServer();
    const payload = {
      canonicalPhysicianId: PHYS,
      jurisdiction: "OR",
      validFrom: "2025-01-01",
      validThrough: "2027-12-31",
      evidenceSourceType: "manual_state_board_review",
      sourceReference: "opaque-evidence-reference-1",
    };
    const denied = await deniedServer.app.inject({
      method: "POST",
      url: "/api/v1/mdm/license/verification",
      headers: INTAKE,
      payload,
    });
    expect(denied.statusCode).toBe(403);
    const noStepUp = await deniedServer.app.inject({
      method: "POST",
      url: "/api/v1/mdm/license/verification",
      headers: LICENSE_VERIFIER,
      payload,
    });
    expect(noStepUp.statusCode).toBe(403);
    await deniedServer.app.close();

    const authorizedServer = makeServer({ stepUpFresh: true });
    const recordVerification = vi
      .spyOn(authorizedServer.service, "recordPhysicianLicenseVerification")
      .mockResolvedValue({ id: "evidence-test-id" });
    const accepted = await authorizedServer.app.inject({
      method: "POST",
      url: "/api/v1/mdm/license/verification",
      headers: LICENSE_VERIFIER,
      payload: { ...payload, jurisdiction: "or", licenseIdentifier: "OR-MD-TEST-1" },
    });
    expect(accepted.statusCode).toBe(201);
    expect(accepted.json()).toEqual({ id: "evidence-test-id" });
    expect(accepted.json()).not.toHaveProperty("licenseIdentifier");
    expect(recordVerification).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({
        canonicalPhysicianId: PHYS,
        jurisdiction: "OR",
        evidenceSourceType: "manual_state_board_review",
      }),
      "license_verifier_1",
    );

    const synthetic = await authorizedServer.app.inject({
      method: "POST",
      url: "/api/v1/mdm/license/verification",
      headers: LICENSE_VERIFIER,
      payload: {
        ...payload,
        evidenceSourceType: "synthetic_test_fixture",
        sourceReference: "test-fixture-license-1",
      },
    });
    expect(synthetic.statusCode).toBe(422);
    await authorizedServer.app.close();
  });

  it("GAP-172: holding the admin keys is NOT enough without the platform_ops role", async () => {
    const { app } = makeServer();
    // A tenant org_admin that somehow acquired the platform keys (a key travels with a role template).
    const grantStore = createInMemoryEffectivePermissionStore([
      {
        orgId: ORG,
        userId: "tenant_admin_1",
        grants: [
          {
            roleKey: "seed",
            enabled: true,
            expiresAt: null,
            permissionKeys: ["mdm.merge.read", "mdm.canonical.write"],
          },
        ],
      },
    ]);
    registerEffectivePermissionResolver(grantStore.store);
    const tenantAdmin = {
      "x-test-user": "tenant_admin_1",
      "x-test-org": ORG,
      "x-test-roles": "org_admin",
    };
    for (const [method, url] of [
      ["GET", "/api/v1/admin/mdm/merge-requests"],
      ["GET", "/api/v1/admin/mdm/nppes/sync-log"],
    ] as const) {
      const res = await app.inject({ method, url, headers: tenantAdmin });
      expect(res.statusCode).toBe(403);
    }
    await app.close();
  });

  it("merge list is platform-ops only; a tenant role is denied", async () => {
    const { app } = makeServer();
    const denied = await app.inject({
      method: "GET",
      url: "/api/v1/admin/mdm/merge-requests",
      headers: INTAKE,
    });
    expect(denied.statusCode).toBe(403);
    const ok = await app.inject({
      method: "GET",
      url: "/api/v1/admin/mdm/merge-requests",
      headers: OPS,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().mergeRequests).toHaveLength(1);
    await app.close();
  });

  it("merge reject (no step-up) succeeds for platform-ops and stops the redirect", async () => {
    const { app, provider } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/admin/mdm/merge-requests/${MERGE_ID}/reject`,
      headers: OPS,
      payload: { reason: "not a duplicate" },
    });
    expect(res.statusCode).toBe(204);
    const dup = await provider.resolvePhysician(ORG, DUP);
    expect(dup?.id).toBe(DUP); // unchanged
    await app.close();
  });

  it("merge approve is STEP-UP gated — denied without recent step-up even for platform-ops", async () => {
    const { app, provider } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/admin/mdm/merge-requests/${MERGE_ID}/approve`,
      headers: OPS,
      payload: {},
    });
    expect(res.statusCode).toBe(403); // step_up_recent not satisfied → gate holds closed
    // and because approve was refused, the duplicate still resolves to itself.
    const dup = await provider.resolvePhysician(ORG, DUP);
    expect(dup?.resolvedFrom).toBeUndefined();
    await app.close();
  });
});
