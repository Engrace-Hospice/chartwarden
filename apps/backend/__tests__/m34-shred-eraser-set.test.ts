// The tenant shred refuses to start unless every erase class is proven. A class may be listed as proven only
// when the eraser production binds for it reaches the database: a deny stub and an in-memory store do not.
// Synthetic ids only.
import type { DbClient } from "@chartwarden/db";
import type { DataClass } from "@chartwarden/types";
import { afterEach, describe, expect, it } from "vitest";
import {
  __resetErasersForTest,
  getEraser,
  registerEraser,
} from "../src/bootstrap/erasers/registry";
import { wireErasers, wireModuleErasers } from "../src/index";
import {
  type M34WorkerDeps,
  buildM34ShredJobPorts,
} from "../src/modules/34-saas-tenant-platform/jobs/saas-jobs";
import {
  ShredEraserSetNotReady,
  TENANT_SHRED_ERASER_SUBJECT,
  TENANT_SHRED_PROVEN_ERASER_CLASSES,
  assertTenantShredEraserSetReady,
} from "../src/modules/34-saas-tenant-platform/shred-eraser-adapter";

const ALL_CLASSES = Object.keys(TENANT_SHRED_ERASER_SUBJECT) as DataClass[];

let databaseReached = false;
/** A database that notes it was reached, then fails. */
const database = new Proxy(
  {},
  {
    get() {
      databaseReached = true;
      throw new Error("synthetic database");
    },
  },
) as unknown as DbClient;

async function reachesDatabase(dataClass: DataClass): Promise<boolean> {
  databaseReached = false;
  try {
    await getEraser(dataClass).erase({ orgId: "org_synthetic" }, "subject_synthetic");
  } catch {
    // A deny stub and the synthetic database both throw; only whether the database was reached matters.
  }
  return databaseReached;
}

function wireAsProduction(): void {
  wireErasers();
  wireModuleErasers({ db: database, platformDb: database, destructionDb: database });
}

describe("M34 tenant shred eraser-set readiness", () => {
  afterEach(() => __resetErasersForTest());

  it("refuses with a typed 409 that lists class names only", () => {
    const rest = ALL_CLASSES.filter((dataClass) => dataClass !== "consent");

    expect(() => assertTenantShredEraserSetReady(rest)).toThrow(ShredEraserSetNotReady);
    expect(() => assertTenantShredEraserSetReady(rest)).toThrow(
      expect.objectContaining({
        code: "SHRED_ERASER_SET_NOT_READY",
        statusCode: 409,
        message:
          "Shred refused before any erasure: the eraser set is not ready (classes: consent). Nothing was deleted by this run.",
      }),
    );
  });

  it("is what the production shred worker asks before it erases", async () => {
    const deps = { connection: {}, db: database, platformDb: database };
    const ports = buildM34ShredJobPorts(deps as unknown as M34WorkerDeps, database);

    await expect(ports.assertEraserSetReady("org_synthetic")).rejects.toBeInstanceOf(
      ShredEraserSetNotReady,
    );
  });

  it("passes only when every class in the shred list is proven", () => {
    expect(() => assertTenantShredEraserSetReady(ALL_CLASSES)).not.toThrow();
    expect(() => assertTenantShredEraserSetReady([])).toThrow(ShredEraserSetNotReady);
  });

  it("has a real registered eraser behind every class listed as proven", async () => {
    wireAsProduction();

    for (const dataClass of TENANT_SHRED_PROVEN_ERASER_CLASSES) {
      expect(await reachesDatabase(dataClass), dataClass).toBe(true);
    }
  });

  it("tells a real eraser from a deny stub and from an in-memory one", async () => {
    wireErasers();
    expect(await reachesDatabase("clinical_record")).toBe(false);

    wireModuleErasers();
    expect(await reachesDatabase("clinical_record")).toBe(false);

    wireAsProduction();
    expect(await reachesDatabase("clinical_record")).toBe(true);

    registerEraser("clinical_record", { erase: async () => ({ erased: 0 }) });
    expect(await reachesDatabase("clinical_record")).toBe(false);
  });
});
