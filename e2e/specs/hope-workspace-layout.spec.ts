// e2e/specs/hope-workspace-layout.spec.ts — #1333: the HOPE workspace's checkbox tiles and sticky jump bar
// at the two laptop viewports the clinical staff actually use.
//
// With "Show all" on, Section A's Ethnicity tiles were narrower than their three columns, so the CMS code
// badge of one tile (A1005A) sat over the checkbox of the next and a click on that checkbox landed on the
// badge, saving nothing; and the jump bar wrapped to two rows, taller than the 72px the scroll helpers
// reserve for it, so a jump landed under it. Layout is only observable in a real browser, so this
// measures it: nothing in a tile paints over a neighbouring tile's checkbox, and a jump clears the bar.
//
// Reads Whitfield's seeded SIGNED admission timepoint (a read-only workspace lays out exactly like a draft,
// and needs no writes, so it can run at any number of viewports against one database). The write path —
// really clicking those checkboxes — is `hope.spec.ts`, at the default 1280x720.
//
// Needs the full local stack with seeded demo data (see playwright.config.ts).
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { RN_ACCOUNT } from "../fixtures/credentials";
import { signInAs } from "../fixtures/helpers";
import { openPatientChartByScenario } from "../fixtures/patients";

const VIEWPORTS = [
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
] as const;

/** Whitfield: the seed records and signs her admission timepoint (`db:seed:scenario-clinical`). */
const PATIENT_SCENARIO = "flagship" as const;

/** The height the workspace's scroll helpers reserve for the sticky jump bar (use-hope-workspace-scrolling.ts). */
const JUMP_BAR_CLEARANCE_PX = 72;

/** Sub-pixel layout rounding is not an overlap. */
const TOLERANCE_PX = 0.5;

interface TileLayout {
  /** How far the tile's code badge reaches past the tile's right edge. */
  readonly badgeOverhangPx: number;
  /** True when the topmost element at the centre of the tile's checkbox is the checkbox itself. */
  readonly checkboxReceivesPointer: boolean;
}

async function openSignedAdmissionWorkspace(page: Page): Promise<void> {
  await signInAs(page, RN_ACCOUNT());
  const patientId = await openPatientChartByScenario(page, PATIENT_SCENARIO);
  await page.goto(`/patients/${patientId}/hope`);
  await expect(page.getByRole("heading", { name: "HOPE Timeline" })).toBeVisible();
  // `button`, not `row`: each `<tr>` carries `role="button"` (see hope.spec.ts).
  const signed = page
    .getByRole("table")
    .getByRole("button")
    .filter({ hasText: "Admission" })
    .filter({ hasText: "Signed" })
    .first();
  await expect(signed).toBeVisible();
  await signed.click();
  await page.waitForURL(/\/hope\/assessments\/[^/]+$/);
  await expect(page.getByRole("heading", { level: 1, name: "Completed Admission" })).toBeVisible({
    timeout: 15_000,
  });
}

async function showAllOfSectionA(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Admission sections" })
    .getByRole("button", { name: /^A\b/ })
    .click();
  const toggle = page.locator(".wx-hope-main").getByRole("switch", { name: "Show all" });
  // The native input sits under the styled track, so it is checked by force.
  if (!(await toggle.isChecked())) await toggle.check({ force: true });
  await expect(page.getByRole("navigation", { name: "Jump to section" })).toBeVisible();
  await waitForPaneToStopScrolling(page);
}

/**
 * Turning Show all on scrolls the workspace to the group it was on, a moment after the bar appears.
 * A layout measurement taken before that scroll ends is taken mid-flight, so wait it out.
 */
async function waitForPaneToStopScrolling(page: Page): Promise<void> {
  const stableSamples = 3;
  let previousTop = Number.NaN;
  let stableCount = 0;
  await expect
    .poll(
      async () => {
        const top = await page.evaluate(() => {
          // From the bar's parent, as the app's own scroll helper does: the bar itself scrolls sideways.
          let pane: HTMLElement | null =
            document.querySelector('nav[aria-label="Jump to section"]')?.parentElement ?? null;
          while (
            pane &&
            !(
              /auto|scroll/.test(getComputedStyle(pane).overflowY) &&
              pane.scrollHeight > pane.clientHeight
            )
          ) {
            pane = pane.parentElement;
          }
          if (!pane) throw new Error("the workspace has no scrolling pane");
          return pane.scrollTop;
        });
        stableCount = top === previousTop ? stableCount + 1 : 0;
        previousTop = top;
        return stableCount >= stableSamples;
      },
      { message: "the workspace has stopped scrolling", intervals: [150], timeout: 10_000 },
    )
    .toBe(true);
}

async function measureTile(tile: Locator): Promise<TileLayout> {
  // elementFromPoint is null for a point outside the viewport; centre the tile so it is clear of the
  // sticky bar at the top and of the pane's lower edge.
  return tile.evaluate((element) => {
    element.scrollIntoView({ block: "center", behavior: "instant" });
    const checkbox = element.querySelector("input");
    const badge = element.querySelector(".wx-cms-code");
    if (!checkbox || !badge) throw new Error("a tile without its checkbox or code badge");
    const tileBox = element.getBoundingClientRect();
    const badgeBox = badge.getBoundingClientRect();
    const checkboxBox = checkbox.getBoundingClientRect();
    const top = document.elementFromPoint(
      checkboxBox.left + checkboxBox.width / 2,
      checkboxBox.top + checkboxBox.height / 2,
    );
    return {
      badgeOverhangPx: Math.max(0, badgeBox.right - tileBox.right),
      checkboxReceivesPointer: top === checkbox,
    };
  });
}

for (const viewport of VIEWPORTS) {
  test.describe(`HOPE workspace layout at ${viewport.width}x${viewport.height} (#1333)`, () => {
    test.use({ viewport });
    // Sign-in, the timeline and the workspace load before any layout is measured.
    test.setTimeout(90_000);

    test("every Ethnicity checkbox is clickable and its code badge stays in its own tile", async ({
      page,
    }) => {
      await openSignedAdmissionWorkspace(page);
      await showAllOfSectionA(page);

      const tiles = page
        .locator(".wx-hope-main")
        .getByRole("group", { name: /^Ethnicity/ })
        .locator(".wx-tile");
      const count = await tiles.count();
      expect(count, "the Ethnicity group renders its tiles").toBeGreaterThan(1);

      for (let i = 0; i < count; i += 1) {
        const layout = await measureTile(tiles.nth(i));
        expect(
          layout.badgeOverhangPx,
          `tile ${i + 1}: code badge leaves its tile`,
        ).toBeLessThanOrEqual(TOLERANCE_PX);
        expect(
          layout.checkboxReceivesPointer,
          `tile ${i + 1}: something paints over its checkbox`,
        ).toBe(true);
      }
    });

    test("a jump from the sticky bar lands the section clear of the bar", async ({ page }) => {
      await openSignedAdmissionWorkspace(page);
      await showAllOfSectionA(page);

      const bar = page.getByRole("navigation", { name: "Jump to section" });
      const barBox = await bar.boundingBox();
      expect(barBox?.height, "the jump bar stays one row").toBeLessThanOrEqual(
        JUMP_BAR_CLEARANCE_PX,
      );

      const heading = page.getByRole("heading", { name: /^F\. / }).first();
      const startY = (await heading.boundingBox())?.y;
      await bar.getByRole("button", { name: /^F\b/ }).click();

      // The jump scrolls smoothly: wait until the heading has moved and then stopped, rather than for a
      // duration, and only then check where it came to rest.
      let previousY = Number.NaN;
      await expect
        .poll(
          async () => {
            const y = (await heading.boundingBox())?.y ?? Number.NaN;
            const settled = y === previousY && y !== startY;
            previousY = y;
            return settled;
          },
          { message: "the jump has finished scrolling", intervals: [100], timeout: 10_000 },
        )
        .toBe(true);
      await expect(heading).toBeInViewport();
      const [headingBox, barBoxAfterJump] = await Promise.all([
        heading.boundingBox(),
        bar.boundingBox(),
      ]);
      expect(
        headingBox?.y,
        "the section heading lands below the sticky jump bar",
      ).toBeGreaterThanOrEqual((barBoxAfterJump?.y ?? 0) + (barBoxAfterJump?.height ?? 0));

      // The bar now scrolls sideways when its pills do not fit; a scrollable region has to stay keyboard
      // reachable (axe `scrollable-region-focusable`), which its buttons provide. Scoped to the bar: the
      // rest of the workspace is the axe route walk's.
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .include('nav[aria-label="Jump to section"]')
        .analyze();
      expect(violations.map((v) => v.id)).toEqual([]);
    });
  });
}
