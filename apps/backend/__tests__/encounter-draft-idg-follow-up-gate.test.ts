// ADR-0114 S5b (VN-D64 to VN-D67) — the IDG follow-up's permission gate and link rules, unit-tested at the helper level (the
// `encounter-draft-idg-*` suites drive the same module end to end through `createDraftService`; this one pins each helper's own contract).
//
//   • THE KEY — `idg.act` is the one permission the draft asks, and only an exact, present `idg.act` opens it: an absent set, an empty set,
//     other keys and look-alikes are all "no" (fail closed), and `assertMayActOnIdgItems` refuses 403 naming the key.
//   • THE LINK REFUSALS — `linkRefusalOf` names exactly two audited refusals (an item the viewer is not offered, the per-visit link limit) and
//     answers `null` for every other failure, including the encounter's own plain 404.
//   • THE REF — `isIdgActionItemRef` decides on `kind` alone.
//   • FAIL-CLOSED PART 2 — `linkedItemNeedsPart2` clears an item only on the literal `sudRelated: false` handed back for the SAME id.
//   • THE SEAM IS NOT ASKED WITHOUT THE KEY — a viewer without `idg.act` gets nothing and M14 is never called.
// Fakes only; synthetic ids only.
import type { DraftSourceRef } from "@chartwarden/hearthnote";
import { type IdgFollowUpItem, NotFoundError } from "@chartwarden/types";
import { describe, expect, it, vi } from "vitest";
import {
  IDG_ACT_KEY,
  IdgActionItemNotOffered,
  assertMayActOnIdgItems,
  isIdgActionItemRef,
  linkRefusalOf,
  linkedItemNeedsPart2,
  mayActOnIdgItems,
  readIdgFollowUp,
  readIdgFollowUpCandidates,
} from "../src/modules/08-encounters/drafting/idg-follow-up";
import type { DraftEncounter, DraftViewer } from "../src/modules/08-encounters/drafting/ports";
import { EncounterStateError } from "../src/modules/08-encounters/lifecycle/errors";

const ITEM = "00000000-0000-4000-8000-0000000000e1";
const OTHER_ITEM = "00000000-0000-4000-8000-0000000000e2";
const ENCOUNTER: DraftEncounter = {
  id: "00000000-0000-4000-8000-000000000004",
  organizationId: "00000000-0000-4000-8000-000000000001",
  patientId: "00000000-0000-4000-8000-000000000003",
  admissionId: "00000000-0000-4000-8000-000000000002",
  encounterType: "idg_followup",
  discipline: "rn",
  serviceDate: "2026-11-02",
};
const viewerWith = (permissions: ReadonlySet<string> | undefined): DraftViewer => ({
  roles: ["rn"],
  membershipId: "00000000-0000-4000-8000-0000000000aa",
  permissions,
});
const WITH_KEY = viewerWith(new Set([IDG_ACT_KEY]));
const NEW_YORK = "America/New_York";

const item = (over: Partial<IdgFollowUpItem> = {}): IdgFollowUpItem => ({
  actionItemId: ITEM as IdgFollowUpItem["actionItemId"],
  meetingAt: "2026-11-02T15:00:00.000Z" as IdgFollowUpItem["meetingAt"],
  decisionKind: "referral",
  dueAt: null,
  status: "open",
  sudRelated: false,
  ...over,
});

describe("mayActOnIdgItems — the permission matrix", () => {
  it("is the exact key `idg.act`", () => {
    expect(IDG_ACT_KEY).toBe("idg.act");
  });

  it.each<[string, ReadonlySet<string> | undefined, boolean]>([
    ["absent permissions", undefined, false],
    ["an empty set", new Set<string>(), false],
    ["only other keys", new Set(["care_plan.read", "prescribing.read"]), false],
    ["a longer look-alike key", new Set(["idg.act.all"]), false],
    ["a differently cased key", new Set(["IDG.ACT"]), false],
    ["a bare prefix", new Set(["idg"]), false],
    ["the key alone", new Set([IDG_ACT_KEY]), true],
    ["the key among others", new Set(["care_plan.read", IDG_ACT_KEY]), true],
  ])("answers %s → %s", (_label, permissions, expected) => {
    expect(mayActOnIdgItems(permissions)).toBe(expected);
  });
});

describe("assertMayActOnIdgItems", () => {
  it("does not throw for a caller holding the key", () => {
    expect(() => assertMayActOnIdgItems(new Set([IDG_ACT_KEY, "care_plan.read"]))).not.toThrow();
  });

  it.each<[string, ReadonlySet<string>]>([
    ["an empty set", new Set<string>()],
    ["other keys only", new Set(["care_plan.read", "assessment.read_trend"])],
    ["a look-alike key", new Set(["idg.act.all"])],
  ])("refuses 403 IDG_ACTION_PERMISSION_REQUIRED naming the key for %s", (_label, permissions) => {
    let thrown: unknown;
    try {
      assertMayActOnIdgItems(permissions);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(EncounterStateError);
    expect(thrown).toMatchObject({
      code: "IDG_ACTION_PERMISSION_REQUIRED",
      statusCode: 403,
      message: "requires permission 'idg.act'",
    });
  });
});

describe("isIdgActionItemRef", () => {
  it("accepts a source ref of kind idg_action_item", () => {
    expect(isIdgActionItemRef({ kind: "idg_action_item", id: ITEM })).toBe(true);
  });

  it.each([
    "care_plan_goal",
    "vitals",
    "scale_reading",
    "medication_change",
    "IDG_ACTION_ITEM",
    "idg_action_items",
    " idg_action_item",
    "",
  ])("rejects a ref of kind %j", (kind) => {
    expect(isIdgActionItemRef({ kind, id: ITEM } as unknown as DraftSourceRef)).toBe(false);
  });

  it("rejects a malformed ref with no kind", () => {
    expect(isIdgActionItemRef({ id: ITEM } as unknown as DraftSourceRef)).toBe(false);
    expect(isIdgActionItemRef({} as unknown as DraftSourceRef)).toBe(false);
  });

  it("decides on the kind alone: the id is not inspected", () => {
    expect(isIdgActionItemRef({ kind: "idg_action_item", id: "" })).toBe(true);
    expect(isIdgActionItemRef({ kind: "vitals", id: ITEM })).toBe(false);
  });
});

describe("IdgActionItemNotOffered and linkRefusalOf", () => {
  it("is a NotFoundError for 'action item' (the same answer as an absent id) with its own name", () => {
    const error = new IdgActionItemNotOffered();

    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.name).toBe("IdgActionItemNotOffered");
    expect(error.code).toBe("NOT_FOUND");
    expect(error.message).toBe("action item not found");
  });

  it("names a refused link of an item the viewer is not offered", () => {
    expect(linkRefusalOf(new IdgActionItemNotOffered())).toBe("not_offered");
  });

  it("names a refused link past the per-visit limit", () => {
    expect(
      linkRefusalOf(
        new EncounterStateError("IDG_ACTION_ITEM_LINK_LIMIT", "a visit links one item"),
      ),
    ).toBe("link_limit");
  });

  it.each<[string, unknown]>([
    ["the encounter's own plain 404", new NotFoundError("encounter")],
    ["another encounter state error", new EncounterStateError("DRAFT_UNAVAILABLE", "M14 is down")],
    [
      "the permission refusal",
      new EncounterStateError("IDG_ACTION_PERMISSION_REQUIRED", "requires permission"),
    ],
    ["a plain Error", new Error("boom")],
    ["a thrown string", "IDG_ACTION_ITEM_LINK_LIMIT"],
    ["undefined", undefined],
    ["null", null],
  ])("answers null for %s", (_label, error) => {
    expect(linkRefusalOf(error)).toBeNull();
  });
});

describe("linkedItemNeedsPart2 — fail closed", () => {
  const readsBack = (answer: unknown) => ({
    linkedIdgFollowUpItem: vi.fn(async () => answer as IdgFollowUpItem | null),
  });

  it("is false only for the same item handed back with the literal sudRelated false", async () => {
    const ports = readsBack(item({ sudRelated: false }));

    expect(await linkedItemNeedsPart2(ports, ENCOUNTER, WITH_KEY, ITEM)).toBe(false);
    expect(ports.linkedIdgFollowUpItem).toHaveBeenCalledWith(
      ENCOUNTER.organizationId,
      ENCOUNTER.patientId,
      ITEM,
      WITH_KEY,
    );
  });

  it("is true when M14 flags the item as Part 2", async () => {
    const ports = readsBack(item({ sudRelated: true }));

    expect(await linkedItemNeedsPart2(ports, ENCOUNTER, WITH_KEY, ITEM)).toBe(true);
  });

  it("is true when M14 no longer hands the viewer the item", async () => {
    expect(await linkedItemNeedsPart2(readsBack(null), ENCOUNTER, WITH_KEY, ITEM)).toBe(true);
  });

  it("is true when M14 answers for a different id than the linked one", async () => {
    const other = item({
      actionItemId: OTHER_ITEM as IdgFollowUpItem["actionItemId"],
      sudRelated: false,
    });

    expect(await linkedItemNeedsPart2(readsBack(other), ENCOUNTER, WITH_KEY, ITEM)).toBe(true);
  });

  it.each([null, undefined, "false", 0])(
    "is true when sudRelated is %j rather than the literal false",
    async (flag) => {
      const ports = readsBack(item({ sudRelated: flag as never }));

      expect(await linkedItemNeedsPart2(ports, ENCOUNTER, WITH_KEY, ITEM)).toBe(true);
    },
  );

  it("surfaces a failing M14 read as 503 DRAFT_UNAVAILABLE, never as a clearance", async () => {
    const ports = {
      linkedIdgFollowUpItem: vi.fn(async () => {
        throw new Error("m14 down");
      }),
    };

    await expect(linkedItemNeedsPart2(ports, ENCOUNTER, WITH_KEY, ITEM)).rejects.toMatchObject({
      code: "DRAFT_UNAVAILABLE",
      statusCode: 503,
    });
  });
});

describe("a viewer without idg.act is never handed M14's action items", () => {
  const ports = () => ({
    idgFollowUpItems: vi.fn(async () => [item()]),
    linkedIdgFollowUpItem: vi.fn(async () => item()),
    linkedIdgActionItemId: vi.fn(async () => ITEM),
  });

  it.each<[string, DraftViewer]>([
    ["absent permissions", viewerWith(undefined)],
    ["an empty set", viewerWith(new Set<string>())],
    ["other keys only", viewerWith(new Set(["care_plan.read"]))],
  ])("returns no candidates and reads nothing for %s", async (_label, viewer) => {
    const p = ports();

    expect(await readIdgFollowUpCandidates(p, ENCOUNTER, viewer, NEW_YORK)).toEqual([]);

    expect(p.idgFollowUpItems).not.toHaveBeenCalled();
    expect(p.linkedIdgFollowUpItem).not.toHaveBeenCalled();
  });

  it("drafts no section and reads nothing for a viewer without the key", async () => {
    const p = ports();

    expect(await readIdgFollowUp(p, ENCOUNTER, viewerWith(new Set()), NEW_YORK)).toBeNull();

    expect(p.linkedIdgActionItemId).not.toHaveBeenCalled();
    expect(p.linkedIdgFollowUpItem).not.toHaveBeenCalled();
  });

  it("hands the same viewer their candidates once they hold the key (the gate, not the data, was the difference)", async () => {
    const p = ports();

    const candidates = await readIdgFollowUpCandidates(p, ENCOUNTER, WITH_KEY, NEW_YORK);

    expect(candidates.map((c) => c.actionItemId)).toEqual([ITEM]);
    expect(p.idgFollowUpItems).toHaveBeenCalledTimes(1);
  });
});
