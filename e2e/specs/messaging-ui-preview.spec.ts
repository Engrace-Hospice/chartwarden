import { type Page, type TestInfo, expect, test } from "@playwright/test";

const PATIENT_CHANNEL = "36363636-3636-4363-8363-363636363636";
const EMPTY_CHANNEL = "36363636-3636-4363-8363-363636363637";

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage: false });
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const viewportWidth = document.documentElement.clientWidth;
    const main = document.querySelector<HTMLElement>(".wx-main");
    const workspace = document.querySelector<HTMLElement>(".wx-messaging-layout");
    const composer = document.querySelector<HTMLElement>(".wx-message-composer");
    const mainRect = main?.getBoundingClientRect();
    const workspaceRect = workspace?.getBoundingClientRect();
    const composerRect = composer?.getBoundingClientRect();
    return {
      viewportWidth,
      documentWidth: document.documentElement.scrollWidth,
      workspaceWidth: workspace?.scrollWidth ?? 0,
      workspaceClientWidth: workspace?.clientWidth ?? 0,
      mainLeft: mainRect?.left ?? 0,
      mainRight: mainRect?.right ?? viewportWidth,
      workspaceLeft: workspaceRect?.left ?? 0,
      workspaceRight: workspaceRect?.right ?? viewportWidth,
      composerLeft: composerRect?.left ?? 0,
      composerRight: composerRect?.right ?? viewportWidth,
    };
  });
  expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth + 1);
  expect(metrics.workspaceWidth).toBeLessThanOrEqual(metrics.workspaceClientWidth + 2);
  expect(metrics.workspaceLeft).toBeGreaterThanOrEqual(metrics.mainLeft - 1);
  expect(metrics.workspaceRight).toBeLessThanOrEqual(metrics.mainRight + 1);
  expect(metrics.composerLeft).toBeGreaterThanOrEqual(metrics.workspaceLeft - 1);
  expect(metrics.composerRight).toBeLessThanOrEqual(metrics.workspaceRight + 1);
}

async function assertOverlayFits(page: Page, overlay: ReturnType<Page["locator"]>): Promise<void> {
  const rect = await overlay.boundingBox();
  expect(rect).not.toBeNull();
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.y).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual((await page.evaluate(() => innerWidth)) + 1);
  expect(rect!.y + rect!.height).toBeLessThanOrEqual((await page.evaluate(() => innerHeight)) + 1);
}

test("Messaging workspace stays usable across overlays, shell banners, themes, and viewport widths", async ({
  page,
}, testInfo) => {
  page.on("pageerror", (error) => console.error("Messaging preview page error:", error.stack));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/modules-preview.html?m=36&dark");
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  await expect(page.getByText("A visit note is overdue.")).toBeVisible();
  await expect(page.getByText("Response requested")).toBeVisible();
  await expect(page.getByText("Urgent clinical", { exact: true })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  const actionGap = await page.locator(".wx-message-row").evaluateAll((rows) =>
    Math.max(
      ...rows.slice(0, -1).map((row) => {
        const bubble = row.querySelector(".wx-message-bubble");
        const next = row.nextElementSibling?.querySelector(".wx-message-row");
        if (!bubble || !next) return 0;
        return next.getBoundingClientRect().top - bubble.getBoundingClientRect().bottom;
      }),
    ),
  );
  expect(actionGap).toBeLessThan(60);
  await capture(page, testInfo, "01-desktop-dark-standard-and-clinical-cards.png");

  const layout = page.locator(".wx-messaging-layout");
  const initialBounds = await layout.boundingBox();
  await page.getByRole("button", { name: "Patient context" }).click();
  const patientContext = page.getByRole("complementary", { name: "Patient context" });
  await expect(patientContext).toBeVisible();
  await expect(patientContext.getByText("Jane Testpatient")).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await capture(page, testInfo, "02-desktop-dark-patient-context.png");
  await page.getByRole("button", { name: "Close patient context" }).click();

  await page.getByRole("button", { name: "More message actions" }).click();
  const actionMenu = page.getByRole("dialog", { name: "More message actions" });
  await expect(actionMenu).toBeVisible();
  await assertOverlayFits(page, actionMenu);
  await assertNoHorizontalOverflow(page);
  const openBounds = await layout.boundingBox();
  expect(openBounds?.x).toBe(initialBounds?.x);
  expect(openBounds?.width).toBe(initialBounds?.width);
  await capture(page, testInfo, "03-desktop-dark-composer-actions.png");
  await actionMenu.getByRole("button", { name: "Saved replies" }).click();
  const savedReplies = page.getByRole("dialog", { name: "Saved replies" });
  await expect(savedReplies).toBeVisible();
  await expect(savedReplies.getByRole("combobox", { name: "Search saved replies" })).toBeFocused();
  await assertOverlayFits(page, savedReplies);
  await page.keyboard.press("Escape");
  await expect(savedReplies).toBeHidden();
  await expect(actionMenu).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 800 });
  await assertOverlayFits(page, actionMenu);
  await assertNoHorizontalOverflow(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "More message actions" })).toBeFocused();

  await page.getByRole("button", { name: "Search all conversations" }).click();
  const globalSearch = page.getByRole("dialog", { name: "Search all conversations" });
  await expect(globalSearch).toBeVisible();
  await assertOverlayFits(page, globalSearch);
  await capture(page, testInfo, "04-desktop-dark-global-search.png");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Search messages" }).click();
  const threadSearch = page.getByRole("dialog", { name: "Search this conversation" });
  await expect(threadSearch).toBeVisible();
  await assertOverlayFits(page, threadSearch);
  await capture(page, testInfo, "05-desktop-dark-conversation-search.png");
  await page.keyboard.press("Escape");

  await page.locator(`[data-channel-id="${EMPTY_CHANNEL}"]`).click();
  await expect(page.getByText("No messages yet")).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await capture(page, testInfo, "06-desktop-dark-empty-conversation.png");

  await page.locator(`[data-channel-id="${PATIENT_CHANNEL}"]`).click();
  await expect(page.getByText("Response requested")).toBeVisible();
  await page.goto(
    `/modules-preview.html?m=36&at=${encodeURIComponent(`/messaging?channelId=${PATIENT_CHANNEL}`)}`,
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await capture(page, testInfo, "07-desktop-light-standard.png");
  await page.getByRole("button", { name: "More message actions" }).click();
  const lightActions = page.getByRole("dialog", { name: "More message actions" });
  await expect(lightActions).toBeVisible();
  await assertOverlayFits(page, lightActions);
  await capture(page, testInfo, "08-desktop-light-composer-actions.png");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Search all conversations" }).click();
  const lightGlobalSearch = page.getByRole("dialog", { name: "Search all conversations" });
  await expect(lightGlobalSearch).toBeVisible();
  await assertOverlayFits(page, lightGlobalSearch);
  await capture(page, testInfo, "08b-desktop-light-global-search.png");
  await page.keyboard.press("Escape");

  for (const [width, height] of [
    [1536, 864],
    [1366, 768],
    [1280, 800],
    [1024, 768],
    [768, 1024],
    [375, 812],
    [390, 844],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    await assertNoHorizontalOverflow(page);
  }

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole("button", { name: "Patient context" }).click();
  await expect(page.getByRole("complementary", { name: "Patient context" })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await capture(page, testInfo, "09-narrow-desktop-context-drawer.png");
  await page.getByRole("button", { name: "Close patient context" }).click();

  await page.setViewportSize({ width: 768, height: 1024 });
  const openNavigation = page.getByRole("button", { name: "Open navigation" });
  await expect(openNavigation).toBeVisible();
  await openNavigation.click();
  await expect(page.locator(".wx-sidebar")).toHaveClass(/wx-nav-open/);
  await assertNoHorizontalOverflow(page);
  await page.locator(".wx-nav-backdrop").click({ position: { x: 500, y: 400 } });
  await expect(page.locator(".wx-sidebar")).not.toHaveClass(/wx-nav-open/);
  await capture(page, testInfo, "10-tablet-workspace.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow(page);
  await capture(page, testInfo, "11-mobile-conversation-detail.png");
  await page.getByRole("button", { name: "More message actions" }).click();
  const mobileActions = page.getByRole("dialog", { name: "More message actions" });
  await expect(mobileActions).toBeVisible();
  await assertOverlayFits(page, mobileActions);
  await capture(page, testInfo, "12-mobile-composer-actions.png");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Back to conversations" }).click();
  await expect(page.getByRole("complementary", { name: "Conversations" })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await capture(page, testInfo, "13-mobile-conversation-list.png");
});
