// ADR-0117 — the M23 secret-backfill audit events are in the action catalog under the D9 `m23.*` namespace.
//
// Accept: both events are present, owned by `m23`, carry no denylisted category (ids and counts only, never a secret or its
// ciphertext), are not Part 2 eligible, and the consolidated catalog still validates.
import { describe, expect, it } from "vitest";
import {
  ACTION_CATALOG,
  M23_ACTION_CATALOG,
  isRegisteredAction,
  validateActionCatalog,
} from "../src/actions";

describe("M23 secret backfill action catalog", () => {
  it("declares the batch and run events under m23", () => {
    expect(M23_ACTION_CATALOG.map((e) => e.action)).toEqual([
      "m23.secret_backfill.batch",
      "m23.secret_backfill.run",
    ]);
  });

  it("every m23 event is owned by m23, carries no denylisted data, and is not Part 2 eligible", () => {
    for (const e of M23_ACTION_CATALOG) {
      expect(e.moduleOwner).toBe("m23");
      expect(e.denylistCategories).toEqual([]);
      expect(e.isPartTwoEligible).toBe(false);
    }
  });

  it("keeps the completion row in the compliance retention class and the per-batch row operational", () => {
    const byAction = new Map(M23_ACTION_CATALOG.map((e) => [e.action, e.defaultRetentionClass]));
    expect(byAction.get("m23.secret_backfill.run")).toBe("compliance");
    expect(byAction.get("m23.secret_backfill.batch")).toBe("operational");
  });

  it("keeps the consolidated catalog valid after M23 is merged in", () => {
    expect(validateActionCatalog()).toEqual([]);
    for (const e of M23_ACTION_CATALOG) expect(ACTION_CATALOG).toContainEqual(e);
    expect(isRegisteredAction("m23.secret_backfill.run")).toBe(true);
  });
});
