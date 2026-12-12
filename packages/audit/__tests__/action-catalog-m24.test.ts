// ADR-0117 — the M24 credential-backfill audit events are in the action catalog under the D9 `m24.*` namespace.
//
// Accept: both events are present, owned by `m24`, carry no denylisted category (ids and counts only, never a credential or its
// ciphertext), are not Part 2 eligible, and the consolidated catalog still validates.
import { describe, expect, it } from "vitest";
import {
  ACTION_CATALOG,
  M24_ACTION_CATALOG,
  isRegisteredAction,
  validateActionCatalog,
} from "../src/actions";

describe("M24 credential backfill action catalog", () => {
  it("declares the batch and run events under m24", () => {
    expect(M24_ACTION_CATALOG.map((e) => e.action)).toEqual([
      "m24.credential_backfill.batch",
      "m24.credential_backfill.run",
    ]);
  });

  it("every m24 event is owned by m24, carries no denylisted data, and is not Part 2 eligible", () => {
    for (const e of M24_ACTION_CATALOG) {
      expect(e.moduleOwner).toBe("m24");
      expect(e.denylistCategories).toEqual([]);
      expect(e.isPartTwoEligible).toBe(false);
    }
  });

  it("keeps the completion row in the compliance retention class and the per-batch row operational", () => {
    const byAction = new Map(M24_ACTION_CATALOG.map((e) => [e.action, e.defaultRetentionClass]));
    expect(byAction.get("m24.credential_backfill.run")).toBe("compliance");
    expect(byAction.get("m24.credential_backfill.batch")).toBe("operational");
  });

  it("keeps the consolidated catalog valid after M24 is merged in", () => {
    expect(validateActionCatalog()).toEqual([]);
    for (const e of M24_ACTION_CATALOG) expect(ACTION_CATALOG).toContainEqual(e);
    expect(isRegisteredAction("m24.credential_backfill.run")).toBe(true);
  });
});
