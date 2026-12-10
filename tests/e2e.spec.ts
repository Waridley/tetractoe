import { expect, test, type BrowserContext } from "@playwright/test";
import { createInitialState } from "@tetractoe/rules";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const AXE_PATH = path.resolve("node_modules/axe-core/axe.min.js");
const E2E_DB_PATH = path.resolve("apps/server/data/e2e.db");

/** Move a game's last-action time backward so the nudge window opens. */
function ageGame(gameId: string, hours: number): void {
  const database = new DatabaseSync(E2E_DB_PATH);
  const updatedAt = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  database.prepare("UPDATE games SET updated_at = ? WHERE id = ?").run(updatedAt, gameId);
  database.close();
}

async function selectAndHand(page: import("@playwright/test").Page, description: string) {
  await page.getByRole("button", { name: `Select ${description}` }).click();
  await expect(page.getByRole("button", { name: `↑Send: ${description}` })).toBeVisible();
  await page.getByRole("button", { name: `↑Send: ${description}` }).click();
}

async function forfeitGame(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Forfeit" }).click();
  const dialog = page.getByRole("dialog", { name: /^Forfeit Game with / });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Forfeit game" }).click();
}

async function centerOf(target: import("@playwright/test").Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) {
    throw new Error("Element is not visible");
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function runAxe(page: import("@playwright/test").Page) {
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    const result = await (window as unknown as { axe: { run: (context: Document, options: object) => Promise<{ violations: Array<{ id: string; impact: string | null; nodes: unknown[] }> }> } }).axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.length,
    }));
  });
}

async function expectAbove(
  upper: import("@playwright/test").Locator,
  lower: import("@playwright/test").Locator,
) {
  const upperBox = await upper.boundingBox();
  const lowerBox = await lower.boundingBox();
  expect(upperBox).not.toBeNull();
  expect(lowerBox).not.toBeNull();
  expect(upperBox!.y).toBeLessThan(lowerBox!.y);
}

async function openPage(
  page: import("@playwright/test").Page,
  url: string,
  options?: Parameters<import("@playwright/test").Page["goto"]>[1],
) {
  await page.goto(url, options);

  const onboardingHeading = page.getByRole("heading", { name: "Set Up Your Player" });
  const rulesHeading = page.getByRole("heading", { name: "Rules Overview" });
  const appHeading = page.getByRole("heading", {
    name: /^(Active Games|Join |Game with )/,
  });

  await expect(onboardingHeading.or(rulesHeading).or(appHeading)).toBeVisible();

  if (await onboardingHeading.isVisible()) {
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(rulesHeading.or(appHeading)).toBeVisible();
  }

  if (await rulesHeading.isVisible()) {
    await page.getByRole("button", { name: "Done" }).click();
  }

  await expect(appHeading).toBeVisible();
}

async function downloadPlayerBackup(page: import("@playwright/test").Page) {
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download player backup" }).click();
  const download = await downloadPromise;
  const filePath = await download.path();
  return {
    name: download.suggestedFilename(),
    buffer: fs.readFileSync(filePath),
    text: fs.readFileSync(filePath, "utf8"),
  };
}

async function openScaleDialog(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Adjust scale" }).click();
  const dialog = page.getByRole("dialog", { name: "Interface Scale" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * The dev server does not register a service worker, so stand in for an
 * installed PWA's push registration and record browser permission requests.
 */
async function installNotificationStubs(context: BrowserContext) {
  await context.addInitScript(() => {
    const state: {
      permission: NotificationPermission;
      requests: number;
      subscription: unknown;
    } = { permission: "default", requests: 0, subscription: null };

    const subscription = {
      endpoint: "https://push.example.test/subscription",
      toJSON: () => ({
        endpoint: "https://push.example.test/subscription",
        keys: { p256dh: "test-p256dh", auth: "test-auth" },
      }),
      unsubscribe: async () => true,
    };

    const registration = {
      pushManager: {
        getSubscription: async () => state.subscription,
        subscribe: async () => {
          state.subscription = subscription;
          return subscription;
        },
      },
    };

    Object.defineProperty(Navigator.prototype, "serviceWorker", {
      configurable: true,
      get: () => ({
        getRegistration: async () => registration,
        getRegistrations: async () => [registration],
        ready: Promise.resolve(registration),
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });

    class FakeNotification {
      static get permission() {
        return state.permission;
      }

      static async requestPermission() {
        state.requests += 1;
        state.permission = "granted";
        return "granted";
      }
    }

    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: FakeNotification,
    });
    Object.defineProperty(window, "__notificationTestState", {
      configurable: true,
      value: state,
    });
  });
}

test("home loads and scaling works", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await expect(page.locator("html")).toHaveAttribute("data-theme", "sanctuary");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.locator("#theme")).toHaveValue("sanctuary");
  expect(await page.locator("#theme option").allTextContents()).toEqual([
    "Sanctuary",
    "Dark",
    "Light",
    "High-contrast Dark",
    "High-contrast Light",
  ]);
  await expect(page.locator(".setting-row > span").filter({ hasText: "Interface scale: 100%" })).toBeVisible();

  await openScaleDialog(page);
  await expect(page.locator("#ui-scale")).toHaveAttribute("min", "0.25");
  await page.locator("#ui-scale").fill("3");
  await expect(page.locator('label[for="ui-scale"]')).toContainText("300%");
  const largeFontSize = await page.evaluate(() =>
    parseFloat(getComputedStyle(document.documentElement).fontSize),
  );

  await page.locator("#ui-scale").fill("0.25");
  await expect(page.locator('label[for="ui-scale"]')).toContainText("25%");
  const smallFontSize = await page.evaluate(() =>
    parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  // Browsers impose their own minimum font size, so only require a large drop.
  expect(smallFontSize).toBeLessThan(largeFontSize / 4);

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});

test("legacy contrast setting migrates to the dark high-contrast theme", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tetractoe-settings", JSON.stringify({ theme: "contrast" }));
  });

  await openPage(page, "/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "contrast-dark");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.locator("#theme")).toHaveValue("contrast-dark");
});

test("rules overview is reachable from the main menu and has no WCAG violations", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Rules" }).click();
  const rulesHeading = page.getByRole("heading", { name: "Rules Overview" });
  await expect(rulesHeading).toBeVisible();
  await expectAbove(page.getByRole("button", { name: "Done" }), rulesHeading);
  await expect(page.getByRole("button", { name: "Play tutorial" })).toBeVisible();
  await expect(page.getByText("There are ten winning lines")).toBeVisible();
  await expect(page.getByText("all four pieces are big")).toBeVisible();

  expect(await runAxe(page)).toEqual([]);

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
});

test("interactive tutorial completes a scripted win", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await openPage(page, "/");
  await page.getByRole("button", { name: "Tutorial" }).click();
  const tutorialHeading = page.getByRole("heading", { name: "Scripted Tutorial" });
  await expect(tutorialHeading).toBeVisible();
  await expectAbove(page.getByRole("button", { name: "Done" }), tutorialHeading);
  await expectAbove(
    page.getByRole("button", { name: "New tutorial game" }),
    tutorialHeading,
  );
  const startButton = page.getByRole("button", { name: "Start", exact: true });
  await expect(startButton).toHaveClass(/tutorial-target/);
  await expect(page.locator(".tutorial-target")).toHaveCount(1);
  await expect(page.locator(".tutorial-tooltip")).toHaveCount(0);
  expect(await runAxe(page)).toEqual([]);

  await startButton.click();
  await expect(page.getByRole("button", { name: "Start", exact: true })).toHaveCount(0);
  // Let the tutorial tooltip fade-in finish so axe measures its final contrast.
  await page.waitForTimeout(300);
  expect(await runAxe(page)).toEqual([]);

  for (let step = 0; step < 8; step += 1) {
    const status = (await page.locator(".tutorial-status").textContent()) ?? "";
    if (status.includes("Tutorial complete")) {
      break;
    }

    const placeMatch = status.match(/Place (.+?) at ([A-D][1-4])\./);
    if (placeMatch) {
      const [, , square] = placeMatch;
      const targetCell = page.getByRole("button", { name: `${square}, empty` });
      await expect(targetCell).toHaveClass(/tutorial-target/);
      await targetCell.click();

      const handoffStatus = (await page.locator(".tutorial-status").textContent()) ?? "";
      if (handoffStatus.includes("Tutorial complete")) {
        break;
      }

      await expect(page.locator(".tutorial-status")).toContainText("Select");
      await expect(page.locator(".tutorial-tooltip-action")).toContainText(
        "Select the circled piece to hand over.",
      );
      const selectMatch = handoffStatus.match(/Select (.+?) and press/);
      if (!selectMatch) {
        throw new Error(`No handoff prompt after placing: ${handoffStatus}`);
      }

      const handoffDescription = selectMatch[1];
      const targetPiece = page.getByRole("button", {
        name: `Select ${handoffDescription}`,
      });
      await expect(targetPiece).toHaveClass(/tutorial-target/);
      await targetPiece.click();
      await expect(page.locator(".tutorial-tooltip-action")).toContainText(
        "Press ↑Send to hand it over.",
      );

      const sendButton = page.getByRole("button", {
        name: `↑Send: ${handoffDescription}`,
      });
      await expect(sendButton).toHaveClass(/tutorial-target/);
      await sendButton.click();
      continue;
    }

    throw new Error(`Unrecognized tutorial status: ${status}`);
  }

  await expect(page.locator(".tutorial-status")).toContainText("Tutorial complete");
  await expect(page.locator(".tutorial-game > .status")).toContainText("Game over. You won.");
  expect(await runAxe(page)).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("tutorial scrolls the first two actions fully into view", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await openPage(page, "/");
  await page.getByRole("button", { name: "Tutorial" }).click();
  await expect(page.getByRole("heading", { name: "Scripted Tutorial" })).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByRole("button", { name: "Start", exact: true }).click();

  const expectTargetFullyVisible = async () => {
    const target = page.locator(".tutorial-target").first();
    await expect(target).toBeVisible();
    await expect
      .poll(async () => {
        const box = await target.boundingBox();
        if (!box) {
          return false;
        }
        return (
          box.x >= 0 &&
          box.y >= 0 &&
          box.x + box.width <= 390 &&
          box.y + box.height <= 400
        );
      })
      .toBe(true);
  };

  for (let move = 0; move < 2; move += 1) {
    await expectTargetFullyVisible();

    const status = (await page.locator(".tutorial-status").textContent()) ?? "";
    const placeMatch = status.match(/Place (.+?) at ([A-D][1-4])\./);
    if (!placeMatch) {
      throw new Error(`No tutorial placement prompt: ${status}`);
    }
    await page.getByRole("button", { name: `${placeMatch[2]}, empty` }).click();

    const handoffStatus = (await page.locator(".tutorial-status").textContent()) ?? "";
    const selectMatch = handoffStatus.match(/Select (.+?) and press/);
    if (!selectMatch) {
      throw new Error(`No handoff prompt after placing: ${handoffStatus}`);
    }

    await expectTargetFullyVisible();
    await page.getByRole("button", { name: `Select ${selectMatch[1]}` }).click();

    await expectTargetFullyVisible();
    await page.getByRole("button", { name: `↑Send: ${selectMatch[1]}` }).click();
  }
});

test("tutorial starts at the top, keeps both move-1 cues in view, and shows first-move cues at high scale in 3D", async ({
  browser,
}) => {
  const normalContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const normalPage = await normalContext.newPage();
  await openPage(normalPage, "/");
  const startButton = normalPage.getByRole("button", { name: "Tutorial" });
  await startButton.scrollIntoViewIfNeeded();
  expect(await normalPage.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  await startButton.click();
  await expect(normalPage.getByRole("heading", { name: "Scripted Tutorial" })).toBeVisible();
  const tutorialStart = normalPage.getByRole("button", { name: "Start", exact: true });
  await expect(tutorialStart).toBeVisible();
  await expect(tutorialStart).toHaveClass(/tutorial-target/);
  await expect(normalPage.locator(".tutorial-target")).toHaveCount(1);
  await expect(normalPage.locator(".tutorial-tooltip")).toHaveCount(0);
  expect(await normalPage.evaluate(() => window.scrollY)).toBe(0);

  await tutorialStart.click();
  await expect(normalPage.locator(".tutorial-tooltip-action")).toBeVisible();
  await expect
    .poll(async () => {
      const targetBox = await normalPage.locator(".tutorial-target").boundingBox();
      const pieceBox = await normalPage.locator(".current-piece").boundingBox();
      if (!targetBox || !pieceBox) {
        return false;
      }
      return (
        targetBox.y >= 0 &&
        targetBox.y + targetBox.height <= 844 &&
        pieceBox.y >= 0 &&
        pieceBox.y + pieceBox.height <= 844
      );
    })
    .toBe(true);
  await normalContext.close();

  const scaledContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await scaledContext.addInitScript(() => {
    localStorage.setItem(
      "tetractoe-settings",
      JSON.stringify({ uiScale: 2, theme: "dark", viewMode: "3d", showLabels: false }),
    );
  });
  const scaledPage = await scaledContext.newPage();
  await openPage(scaledPage, "/");
  const scaledStart = scaledPage.getByRole("button", { name: "Tutorial" });
  await scaledStart.scrollIntoViewIfNeeded();
  await scaledStart.click();
  await expect(scaledPage.getByRole("heading", { name: "Scripted Tutorial" })).toBeVisible();
  expect(await scaledPage.evaluate(() => window.scrollY)).toBe(0);
  const scaledTutorialStart = scaledPage.getByRole("button", { name: "Start", exact: true });
  await expect(scaledTutorialStart).toHaveClass(/tutorial-target/);
  await expect(scaledPage.locator(".tutorial-tooltip")).toHaveCount(0);

  await scaledTutorialStart.click();

  const target = scaledPage.locator(".tutorial-target").first();
  const actionTooltip = scaledPage.locator(".tutorial-tooltip-action");
  await expect(target).toBeVisible();
  await expect(actionTooltip).toBeVisible();
  await expect(actionTooltip).toContainText("Tap to place it here");
  await expect
    .poll(
      async () => {
        const box = await target.boundingBox();
        if (!box || box.width === 0 || box.height === 0) {
          return false;
        }
        return box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844;
      },
      { timeout: 15000 },
    )
    .toBe(true);
  await scaledContext.close();
});

test("tutorial shows a faded scroll-direction hint after the first two moves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await openPage(page, "/");
  await page.getByRole("button", { name: "Tutorial" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();

  for (let move = 0; move < 2; move += 1) {
    const status = (await page.locator(".tutorial-status").textContent()) ?? "";
    const placeMatch = status.match(/Place (.+?) at ([A-D][1-4])\./);
    if (!placeMatch) {
      throw new Error(`No tutorial placement prompt: ${status}`);
    }
    await page.getByRole("button", { name: `${placeMatch[2]}, empty` }).click();

    const handoffStatus = (await page.locator(".tutorial-status").textContent()) ?? "";
    const selectMatch = handoffStatus.match(/Select (.+?) and press/);
    if (!selectMatch) {
      throw new Error(`No handoff prompt after placing: ${handoffStatus}`);
    }
    await page.getByRole("button", { name: `Select ${selectMatch[1]}` }).click();
    await page.getByRole("button", { name: `↑Send: ${selectMatch[1]}` }).click();
  }

  await expect(page.locator(".tutorial-target").first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

  const hint = page.locator(".tutorial-tooltip-scroll");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("Scroll up");
  expect(
    await hint
      .locator(".tutorial-tooltip-scroll-text")
      .evaluate((element) => getComputedStyle(element).opacity),
  ).toBe("0.75");

  await page.locator(".tutorial-target").first().scrollIntoViewIfNeeded();
  await expect(hint).toHaveCount(0);
});

test("tutorial action ring uses a bright color for each theme", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tetractoe-settings", JSON.stringify({ theme: "light" }));
  });

  await openPage(page, "/");
  await page.getByRole("button", { name: "Tutorial" }).click();
  await expect(page.getByRole("heading", { name: "Scripted Tutorial" })).toBeVisible();
  await page.getByRole("button", { name: "Start", exact: true }).click();

  const status = (await page.locator(".tutorial-status").textContent()) ?? "";
  const placeMatch = status.match(/Place (.+?) at ([A-D][1-4])\./);
  if (!placeMatch) {
    throw new Error(`No tutorial placement prompt: ${status}`);
  }

  const targetCell = page.getByRole("button", { name: `${placeMatch[2]}, empty` });
  const tooltip = page.locator(".tutorial-tooltip-action");
  const pieceTooltip = page.locator(".tutorial-tooltip-piece");
  const ringColor = () =>
    targetCell.evaluate((element) => getComputedStyle(element, "::after").borderTopColor);
  const tooltipColor = () =>
    tooltip.evaluate((element) => getComputedStyle(element).borderTopColor);
  const pieceTooltipColor = () =>
    pieceTooltip.evaluate((element) => getComputedStyle(element).borderTopColor);

  await expect(targetCell).toHaveClass(/tutorial-target/);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText("Tap to place it here");
  await expect(pieceTooltip).toBeVisible();
  await expect(pieceTooltip).toContainText("The opponent handed you this piece.");
  expect(await ringColor()).toBe("rgb(224, 0, 140)");
  expect(await tooltipColor()).toBe("rgb(224, 0, 140)");
  expect(await pieceTooltipColor()).toBe("rgb(224, 0, 140)");
  await expect(page.locator(".tutorial-game > .status")).toContainText("Your turn");
  await expect(page.locator(".tutorial-game > .status")).toContainText("move 1 of 4");

  const targetBox = await targetCell.boundingBox();
  const tooltipBox = await tooltip.boundingBox();
  expect(targetBox).not.toBeNull();
  expect(tooltipBox).not.toBeNull();
  const verticalGap = Math.min(
    Math.abs(tooltipBox!.y + tooltipBox!.height - targetBox!.y),
    Math.abs(tooltipBox!.y - (targetBox!.y + targetBox!.height)),
  );
  expect(verticalGap).toBeLessThan(60);

  const animation = await targetCell.evaluate((element) => {
    const style = getComputedStyle(element, "::after");
    return {
      duration: style.animationDuration,
      iterations: style.animationIterationCount,
    };
  });
  expect(animation.duration).toContain("1.5s");
  expect(animation.iterations).toContain("infinite");

  const tutorialThemes = [
    ["dark", "rgb(0, 255, 0)"],
    ["sanctuary", "rgb(255, 235, 59)"],
    ["contrast-dark", "rgb(255, 0, 255)"],
    ["contrast-light", "rgb(179, 0, 179)"],
  ] as const;

  for (const [theme, color] of tutorialThemes) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.locator("#theme").selectOption(theme);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Scripted Tutorial" })).toBeVisible();
    await page.getByRole("button", { name: "Start", exact: true }).click();

    const themeTarget = page.locator(".cell.tutorial-target").first();
    await expect(themeTarget).toBeVisible();
    await expect
      .poll(() =>
        themeTarget.evaluate((element) => getComputedStyle(element, "::after").borderTopColor),
      )
      .toBe(color);
    await expect.poll(tooltipColor).toBe(color);
    await expect.poll(pieceTooltipColor).toBe(color);
  }
});

test("active game cards stand out from the status box in every theme", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  // The accepting player starts, so the inviter is waiting on the opponent.
  const waitingCard = pageA.locator(
    'section[aria-labelledby="games-heading"] .card',
  );
  await expect(waitingCard).toHaveCount(1);
  await expect(waitingCard).not.toHaveClass(/card-active/);

  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCard = pageA.locator(
    'section[aria-labelledby="games-heading"] .card-active',
  );
  await expect(activeCard).toHaveCount(1);
  const statusBox = pageA.locator("p.notice.status-text");
  await expect(statusBox).toBeVisible();

  await expect(pageA.getByRole("heading", { name: "Game Log" })).toBeVisible();
  await expect(pageA.locator(".game-log summary")).toContainText("0 completed games");

  const readColors = async () => {
    const card = await activeCard.evaluate((element) => {
      const style = getComputedStyle(element);
      return { border: style.borderTopColor, fill: style.backgroundColor };
    });
    const status = await statusBox.evaluate((element) => {
      const style = getComputedStyle(element);
      return { border: style.borderTopColor, fill: style.backgroundColor };
    });
    return { card, status };
  };

  const themes = [
    "light",
    "dark",
    "sanctuary",
    "contrast-dark",
    "contrast-light",
  ];
  const seenOutlines = new Set<string>();
  const seenFills = new Set<string>();

  for (const theme of themes) {
    await pageA.getByRole("button", { name: "Settings", exact: true }).click();
    await pageA.locator("#theme").selectOption(theme);
    await expect(pageA.locator("html")).toHaveAttribute("data-theme", theme);
    await pageA.getByRole("button", { name: "Back", exact: true }).click();
    await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
    await expect(activeCard).toBeVisible();
    await expect(statusBox).toBeVisible();

    const { card, status } = await readColors();
    expect(card.border).not.toBe(status.border);
    expect(card.fill).not.toBe(status.fill);
    seenOutlines.add(card.border);
    seenFills.add(card.fill);
  }

  expect(seenOutlines.size).toBe(themes.length);
  expect(seenFills.size).toBe(themes.length);

  await contextB.close();
});

test("interface scale dialog stays fixed while the page rescales", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = await openScaleDialog(page);

  const slider = page.locator("#ui-scale");
  const rootFontSize = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
  const initialFontSize = await rootFontSize();
  const box = await slider.boundingBox();
  expect(box).not.toBeNull();

  const y = box!.y + box!.height / 2;
  await page.mouse.move(box!.x + box!.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.85, y, { steps: 10 });

  // The page rescales live underneath, but the dialog and slider stay put.
  await expect.poll(rootFontSize).not.toBe(initialFontSize);
  const duringBox = await slider.boundingBox();
  expect(duringBox!.x).toBeCloseTo(box!.x, 1);
  expect(duringBox!.y).toBeCloseTo(box!.y, 1);
  expect(duringBox!.width).toBeCloseTo(box!.width, 1);

  await page.mouse.up();
  await expect(page.locator('label[for="ui-scale"]')).not.toContainText("100%");
  const dialogBox = await dialog.boundingBox();
  const viewport = page.viewportSize()!;
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(viewport.width);
  expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(viewport.height);
});

test("interface scale accepts a typed percentage", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await openScaleDialog(page);

  const valueInput = page.locator("#ui-scale-value");
  const slider = page.locator("#ui-scale");
  const label = page.locator('label[for="ui-scale"]');
  await expect(valueInput).toHaveValue("100");

  await valueInput.fill("150");
  await valueInput.press("Enter");
  await expect(label).toContainText("150%");
  await expect(slider).toHaveValue("1.5");
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
  ).toBe("24px");

  await valueInput.fill("999");
  await valueInput.press("Enter");
  await expect(label).toContainText("300%");
  await expect(valueInput).toHaveValue("300");

  await valueInput.fill("10");
  await valueInput.blur();
  await expect(label).toContainText("25%");
  await expect(slider).toHaveValue("0.25");
});

test("interface scale dialog marks the 100% anchor", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await openScaleDialog(page);

  const slider = page.locator("#ui-scale");
  const anchor = page.locator(".scale-anchor");
  await expect(anchor).toBeVisible();
  await expect(anchor).toHaveText("100%");

  const sliderBox = await slider.boundingBox();
  const anchorBox = await anchor.boundingBox();
  expect(sliderBox).not.toBeNull();
  expect(anchorBox).not.toBeNull();

  const fraction =
    (anchorBox!.x + anchorBox!.width / 2 - sliderBox!.x) / sliderBox!.width;
  // 100% sits roughly a quarter of the way along the 25-300% track.
  expect(fraction).toBeGreaterThan(0.25);
  expect(fraction).toBeLessThan(0.3);
});

test("stored interface scale is clamped to the supported range", async ({ browser }) => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    try {
      localStorage.setItem("tetractoe-settings", JSON.stringify({ uiScale: 0.05 }));
    } catch {
      // Ignore storage access failures before an origin is available.
    }
  });

  const page = await context.newPage();
  await openPage(page, "/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.locator(".setting-row > span").filter({ hasText: "Interface scale: 25%" })).toBeVisible();
  await openScaleDialog(page);
  await expect(page.locator("#ui-scale")).toHaveValue("0.25");
  await expect(page.locator('label[for="ui-scale"]')).toContainText("25%");

  await context.close();
});


test("push config and subscription endpoints work for an authenticated session", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await expect
    .poll(async () => {
      const me = await page.evaluate(async () => {
        const response = await fetch("/api/me");
        return response.ok ? (await response.json()).pubkey : null;
      });
      return me;
    })
    .toBeTruthy();

  const config = await page.evaluate(async () => {
    const response = await fetch("/api/push/config");
    return { status: response.status, body: await response.json() };
  });
  expect(config.status).toBe(200);
  expect(config.body.enabled).toBe(true);
  expect(typeof config.body.publicKey).toBe("string");
  expect(config.body.publicKey.length).toBeGreaterThan(20);

  const endpoint = "https://push.example.invalid/tetractoe-e2e-test";
  const registered = await page.evaluate(async (subscriptionEndpoint) => {
    const response = await fetch("/api/push/subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: subscriptionEndpoint,
        keys: { p256dh: "test-p256dh", auth: "test-auth" },
      }),
    });
    return { status: response.status, body: await response.json() };
  }, endpoint);
  expect(registered.status).toBe(201);
  expect(registered.body.subscribed).toBe(true);

  const removed = await page.evaluate(async (subscriptionEndpoint) => {
    const response = await fetch("/api/push/subscriptions", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: subscriptionEndpoint }),
    });
    return { status: response.status, body: await response.json() };
  }, endpoint);
  expect(removed.status).toBe(200);
  expect(removed.body.removed).toBe(true);
});

test("3D renderer loads only after switching to 3D view", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));

  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Offline Game" })).toBeVisible();

  expect(requested.some((url) => url.includes("Board3D"))).toBe(false);

  const boardWrap = page.locator(".board-wrap");
  const boardWrapBefore = await boardWrap.boundingBox();
  const viewToggle = page.locator(".board-view-toggle");
  const viewToggleBox = await viewToggle.boundingBox();
  expect(boardWrapBefore).not.toBeNull();
  expect(viewToggleBox).not.toBeNull();
  expect(viewToggleBox!.y).toBeGreaterThan(
    boardWrapBefore!.y + boardWrapBefore!.height,
  );

  await page.route("**/Board3D-*.js", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });

  await page.getByLabel("3D view").check();
  await expect(page.locator(".board-skeleton")).toBeVisible();
  expect((await boardWrap.boundingBox())?.height).toBe(boardWrapBefore?.height);

  await expect(page.locator(".board-3d canvas")).toBeVisible();
  expect((await boardWrap.boundingBox())?.height).toBe(boardWrapBefore?.height);

  expect(requested.some((url) => url.includes("Board3D"))).toBe(true);
  expect(await runAxe(page)).toEqual([]);
});

test("3D board renders solid and hollow tetrahedra and spheres without errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await openPage(page, "/");
  await page.getByRole("button", { name: "Play", exact: true }).click();

  await page.getByLabel("3D view").check();
  await expect(page.locator(".board-3d canvas")).toBeVisible();

  await selectAndHand(page, "Light Big Triangle Hollow");
  await page.locator('.board-3d button[data-index="0"]').click();
  await expect(page.locator('.board-3d button[data-index="0"]')).toHaveAttribute(
    "aria-label",
    "A1, Light Big Triangle Hollow",
  );

  await selectAndHand(page, "Dark Small Triangle Solid");
  await page.locator('.board-3d button[data-index="5"]').click();
  await expect(page.locator('.board-3d button[data-index="5"]')).toHaveAttribute(
    "aria-label",
    "B2, Dark Small Triangle Solid",
  );

  await selectAndHand(page, "Dark Big Round Hollow");
  await page.locator('.board-3d button[data-index="2"]').click();
  await expect(page.locator('.board-3d button[data-index="2"]')).toHaveAttribute(
    "aria-label",
    "A3, Dark Big Round Hollow",
  );

  await selectAndHand(page, "Light Small Round Solid");
  await page.locator('.board-3d button[data-index="15"]').click();
  await expect(page.locator('.board-3d button[data-index="15"]')).toHaveAttribute(
    "aria-label",
    "D4, Light Small Round Solid",
  );

  expect(errors).toEqual([]);
  expect(await runAxe(page)).toEqual([]);
});

test("3D board rotates, pans and zooms without placing on drag", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await selectAndHand(page, "Light Big Round Hollow");

  await page.getByLabel("3D view").check();
  await expect(page.locator(".board-3d canvas")).toBeVisible();

  const cell = page.locator('.board-3d button[data-index="0"]');
  const startCenter = await centerOf(cell);

  // This drag starts and ends on the cell, so a native click would fire without suppression.
  await page.mouse.move(startCenter.x, startCenter.y);
  await page.mouse.down();
  await page.mouse.move(startCenter.x + 10, startCenter.y, { steps: 4 });
  await page.mouse.up();
  await expect(cell).toHaveAttribute("aria-label", "A1, empty");

  // Clicking after the suppression window still places the selected piece.
  await page.waitForTimeout(400);
  await cell.click();
  await expect(cell).toHaveAttribute("aria-label", "A1, Light Big Round Hollow");

  const beforeRotate = await cell.boundingBox();
  expect(beforeRotate).not.toBeNull();
  const rotateCenter = await centerOf(cell);

  // Left mouse drag rotates.
  await page.mouse.move(rotateCenter.x, rotateCenter.y);
  await page.mouse.down();
  await page.mouse.move(rotateCenter.x + 80, rotateCenter.y + 20, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const box = await cell.boundingBox();
      return box && beforeRotate
        ? Math.abs(box.x - beforeRotate.x) + Math.abs(box.y - beforeRotate.y)
        : 0;
    })
    .toBeGreaterThan(2);

  const beforePan = await cell.boundingBox();
  expect(beforePan).not.toBeNull();
  const panCenter = await centerOf(cell);

  // Right mouse drag pans.
  await page.mouse.move(panCenter.x, panCenter.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(panCenter.x + 60, panCenter.y + 40, { steps: 6 });
  await page.mouse.up({ button: "right" });
  await expect
    .poll(async () => {
      const box = await cell.boundingBox();
      return box && beforePan
        ? Math.abs(box.x - beforePan.x) + Math.abs(box.y - beforePan.y)
        : 0;
    })
    .toBeGreaterThan(2);

  const beforeZoom = await cell.boundingBox();
  expect(beforeZoom).not.toBeNull();
  const boardCenter = await centerOf(page.locator(".board-3d"));

  // Scroll wheel zooms.
  await page.mouse.move(boardCenter.x, boardCenter.y);
  await page.mouse.wheel(0, -300);
  await expect
    .poll(async () => {
      const box = await cell.boundingBox();
      return box && beforeZoom ? box.width - beforeZoom.width : 0;
    })
    .toBeGreaterThan(2);

  // Mouse drags at the rotation limits only rotate; they do not scroll the page.
  const dragCenter = await centerOf(page.locator(".board-3d"));
  const scrollBeforeMouse = await page.evaluate(() => window.scrollY);
  await page.mouse.move(dragCenter.x, dragCenter.y);
  await page.mouse.down();
  await page.mouse.move(dragCenter.x, dragCenter.y - 240, { steps: 12 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBeforeMouse);
});

test("3D board supports touch rotate, two-finger pan and pinch zoom", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.getByLabel("3D view").check();
  await expect(page.locator(".board-3d canvas")).toBeVisible();

  const cell = page.locator('.board-3d button[data-index="0"]');
  const beforeRotate = await cell.boundingBox();
  expect(beforeRotate).not.toBeNull();

  await page.evaluate(() => {
    const board = document.querySelector(".board-3d");
    if (!board) throw new Error("3D board not found");

    const fire = (
      type: string,
      pointerId: number,
      x: number,
      y: number,
      target: EventTarget,
    ) => {
      target.dispatchEvent(
        new PointerEvent(type, {
          pointerId,
          pointerType: "touch",
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    fire("pointerdown", 1, 100, 100, board);
    fire("pointermove", 1, 160, 120, window);
    fire("pointerup", 1, 160, 120, window);
  });

  await expect
    .poll(async () => {
      const box = await cell.boundingBox();
      return box && beforeRotate
        ? Math.abs(box.x - beforeRotate.x) + Math.abs(box.y - beforeRotate.y)
        : 0;
    })
    .toBeGreaterThan(2);

  const beforePan = await cell.boundingBox();
  expect(beforePan).not.toBeNull();

  await page.evaluate(() => {
    const board = document.querySelector(".board-3d");
    if (!board) throw new Error("3D board not found");

    const fire = (
      type: string,
      pointerId: number,
      x: number,
      y: number,
      target: EventTarget,
    ) => {
      target.dispatchEvent(
        new PointerEvent(type, {
          pointerId,
          pointerType: "touch",
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    fire("pointerdown", 1, 100, 100, board);
    fire("pointerdown", 2, 220, 100, board);
    fire("pointermove", 1, 120, 80, window);
    fire("pointermove", 2, 240, 120, window);
    fire("pointerup", 1, 240, 120, window);
    fire("pointerup", 2, 240, 120, window);
  });

  await expect
    .poll(async () => {
      const box = await cell.boundingBox();
      return box && beforePan
        ? Math.abs(box.x - beforePan.x) + Math.abs(box.y - beforePan.y)
        : 0;
    })
    .toBeGreaterThan(2);

  await page.evaluate(() => window.scrollTo(0, 0));
  const scrollBefore = await page.evaluate(() => window.scrollY);

  await page.evaluate(() => {
    const board = document.querySelector(".board-3d");
    if (!board) throw new Error("3D board not found");

    const fire = (
      type: string,
      pointerId: number,
      x: number,
      y: number,
      target: EventTarget,
    ) => {
      target.dispatchEvent(
        new PointerEvent(type, {
          pointerId,
          pointerType: "touch",
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    fire("pointerdown", 1, 100, 400, board);
    fire("pointermove", 1, 100, 300, window);
    fire("pointermove", 1, 100, 250, window);
    fire("pointerup", 1, 100, 250, window);
  });

  await expect
    .poll(async () => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(scrollBefore);
});


test("3D camera reset stays inside the viewport at high interface scale", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, "/");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await openScaleDialog(page);
  await page.locator("#ui-scale").fill("3");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Play", exact: true }).click();
  await selectAndHand(page, "Light Big Round Hollow");

  await page.getByLabel("3D view").check();
  await expect(page.locator(".board-3d canvas")).toBeVisible();

  const board = page.locator(".board-3d");
  await board.scrollIntoViewIfNeeded();
  const boardBox = await board.boundingBox();
  const viewport = page.viewportSize();
  expect(boardBox).not.toBeNull();
  expect(viewport).not.toBeNull();

  const visibleLeft = Math.max(boardBox!.x, 0);
  const visibleTop = Math.max(boardBox!.y, 0);
  const visibleRight = Math.min(boardBox!.x + boardBox!.width, viewport!.width);
  const visibleBottom = Math.min(boardBox!.y + boardBox!.height, viewport!.height);
  const dragX = (visibleLeft + visibleRight) / 2;
  const dragY = (visibleTop + visibleBottom) / 2;

  await page.mouse.move(dragX, dragY);
  await page.mouse.down();
  await page.mouse.move(dragX + 80, dragY + 30, { steps: 8 });
  await page.mouse.up();

  const reset = page.getByRole("button", { name: "Reset camera view" });
  await expect(reset).toBeVisible();

  const expectInsideViewport = async () => {
    const rect = await reset.boundingBox();
    const current = page.viewportSize();
    expect(rect).not.toBeNull();
    expect(current).not.toBeNull();
    expect(rect!.x, "button left edge").toBeGreaterThanOrEqual(0);
    expect(rect!.y, "button top edge").toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width, "button right edge").toBeLessThanOrEqual(current!.width);
    expect(rect!.y + rect!.height, "button bottom edge").toBeLessThanOrEqual(current!.height);
  };

  await expectInsideViewport();

  await page.evaluate(() => {
    const wrap = document.querySelector(".board-wrap");
    if (wrap) {
      wrap.scrollLeft = wrap.scrollWidth;
    }
    window.scrollBy(0, 200);
  });
  await expectInsideViewport();

  await reset.click();
  await expect(reset).toHaveCount(0);
});

test("3D board matches the top-down frame and has no internal scrollbars at high scale", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, "/");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await openScaleDialog(page);
  await page.locator("#ui-scale").fill("3");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator(".board:not(.board-3d)")).toBeVisible();

  const measure = (selector: string) =>
    page.evaluate((boardSelector) => {
      const wrap = document.querySelector<HTMLElement>(".board-wrap");
      const board = document.querySelector<HTMLElement>(boardSelector);
      if (!wrap || !board) {
        throw new Error("Board not found");
      }
      const wrapRect = wrap.getBoundingClientRect();
      const boardRect = board.getBoundingClientRect();
      return {
        wrapWidth: wrapRect.width,
        wrapHeight: wrapRect.height,
        boardHeight: boardRect.height,
        scrollWidth: wrap.scrollWidth,
        clientWidth: wrap.clientWidth,
        scrollHeight: wrap.scrollHeight,
        clientHeight: wrap.clientHeight,
      };
    }, selector);

  const topDown = await measure(".board:not(.board-3d)");
  // 2D gets a horizontal scrollbar inside the frame but never a vertical one.
  expect(topDown.scrollWidth).toBeGreaterThan(topDown.clientWidth + 1);
  expect(topDown.scrollHeight).toBeLessThanOrEqual(topDown.clientHeight + 1);
  expect(topDown.boardHeight).toBeGreaterThan(844);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(844);

  // The frame margin is capped at the 100% scale size instead of growing with
  // the interface scale and squeezing the board.
  const framePadding = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector<HTMLElement>(".board-wrap")!);
    return [
      parseFloat(style.paddingTop),
      parseFloat(style.paddingRight),
      parseFloat(style.paddingBottom),
      parseFloat(style.paddingLeft),
    ];
  });
  expect(Math.max(...framePadding)).toBeLessThanOrEqual(16);

  await page.getByLabel("3D view").check();
  await expect(page.locator(".board-3d canvas")).toBeVisible();

  const rendered = await measure(".board-3d");
  expect(rendered.wrapWidth).toBeCloseTo(topDown.wrapWidth, 0);
  expect(rendered.wrapHeight).toBeCloseTo(topDown.wrapHeight, 0);
  expect(rendered.boardHeight).toBeCloseTo(topDown.boardHeight, 0);
  // 3D has no scrollbars at all; panning the camera replaces both axes.
  expect(rendered.scrollWidth).toBeLessThanOrEqual(rendered.clientWidth + 1);
  expect(rendered.scrollHeight).toBeLessThanOrEqual(rendered.clientHeight + 1);

  const stage = await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>(".board-3d-stage");
    if (!host) {
      throw new Error("3D board not found");
    }
    return {
      stageWidth: host.clientWidth,
      stageHeight: host.clientHeight,
    };
  });
  expect(stage.stageWidth).toBeGreaterThan(0);
  expect(stage.stageHeight).toBeGreaterThan(stage.stageWidth);

  await expect
    .poll(async () => {
      const current = await page.evaluate(() => {
        const host = document.querySelector<HTMLElement>(".board-3d-stage");
        const canvas = document.querySelector<HTMLCanvasElement>(".board-3d canvas");
        if (!host || !canvas) {
          return -1;
        }
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        return (
          Math.abs(canvas.width - Math.round(host.clientWidth * ratio)) +
          Math.abs(canvas.height - Math.round(host.clientHeight * ratio))
        );
      });
      return current;
    })
    .toBeLessThanOrEqual(2);

  await page.setViewportSize({ width: 520, height: 900 });
  await expect
    .poll(async () => {
      const current = await page.evaluate(() => {
        const host = document.querySelector<HTMLElement>(".board-3d-stage");
        const canvas = document.querySelector<HTMLCanvasElement>(".board-3d canvas");
        if (!host || !canvas) {
          return -1;
        }
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        return (
          Math.abs(canvas.width - Math.round(host.clientWidth * ratio)) +
          Math.abs(canvas.height - Math.round(host.clientHeight * ratio))
        );
      });
      return current;
    })
    .toBeLessThanOrEqual(2);
});

test("PWA install criteria are available from the production build", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const installUrl = "http://127.0.0.1:4173/";
  await openPage(page, installUrl, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  const manifestResponse = await page.evaluate(async () => {
    const response = await fetch("/manifest.webmanifest");
    return {
      status: response.status,
      body: await response.text(),
    };
  });
  expect(manifestResponse.status).toBe(200);

  const manifest = JSON.parse(manifestResponse.body) as Record<string, unknown>;
  expect(manifest.short_name).toBe("Tetractoe");
  expect(manifest.start_url).toBe("/");
  expect(manifest.display).toBe("standalone");
  const icons = (manifest.icons ?? []) as Array<{ src?: string; sizes?: string; type?: string; purpose?: string }>;
  expect(
    icons.some(
      (icon) => icon.src === "/icon-192.png" && icon.sizes === "192x192" && icon.type === "image/png",
    ),
  ).toBe(true);
  expect(
    icons.some(
      (icon) => icon.src === "/icon-512.png" && icon.sizes === "512x512" && icon.type === "image/png",
    ),
  ).toBe(true);
  expect(
    icons.some(
      (icon) => icon.src === "/icon-512.png" && icon.sizes === "512x512" && icon.purpose === "maskable",
    ),
  ).toBe(true);

  const serviceWorker = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) {
      return { controller: false, activeScopes: [] };
    }

    for (let attempt = 0; attempt < 50; attempt += 1) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      if (registrations.some((registration) => registration.active?.state === "activated")) {
        return {
          controller: navigator.serviceWorker.controller !== null,
          activeScopes: registrations
            .filter((registration) => registration.active?.state === "activated")
            .map((registration) => registration.scope),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return { controller: navigator.serviceWorker.controller !== null, activeScopes: [] };
  });
  expect(serviceWorker.controller).toBe(true);
  expect(serviceWorker.activeScopes).toContain(installUrl);

  const serviceWorkerAssets = await page.evaluate(async () => {
    const response = await fetch("/sw.js");
    const text = await response.text();
    const pushScript = await fetch("/push-sw.js");
    return { status: response.status, text, pushStatus: pushScript.status, pushText: await pushScript.text() };
  });
  expect(serviceWorkerAssets.status).toBe(200);
  expect(serviceWorkerAssets.text).toContain("push-sw.js");
  expect(serviceWorkerAssets.pushStatus).toBe(200);
  expect(serviceWorkerAssets.pushText).toContain('addEventListener("push"');
  expect(serviceWorkerAssets.pushText).toContain('addEventListener("notificationclick"');
  expect(serviceWorkerAssets.pushText).toContain("lookupNotificationPeerName");
  expect(serviceWorkerAssets.pushText).toContain("lookupRemoteGameResult");

  // The app stores decrypted opponent names locally so the push worker can
  // name the mover without the relay ever seeing the name.
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("tetractoe-notifications", 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains("games")) {
          database.createObjectStore("games", { keyPath: "gameId" });
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction("games", "readwrite");
        transaction.objectStore("games").put({
          gameId: "notification-test-game",
          peerName: "Amber Badger",
          updatedAt: new Date().toISOString(),
        });
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
      request.onerror = () => reject(request.error);
    });
  });

  await page.evaluate(() => navigator.serviceWorker.ready);
  const serviceWorkerHandle =
    context.serviceWorkers().find((worker) => worker.url().endsWith("/sw.js")) ??
    (await context.waitForEvent("serviceworker"));
  const notificationCopy = await serviceWorkerHandle.evaluate(async () => {
    const worker = self as unknown as {
      lookupNotificationPeerName: (gameId: string) => Promise<string | null>;
      buildNotificationContent: (
        payload: { title?: string; body?: string; kind?: string },
        peerName: string | null,
        result?: string | null,
      ) => { title: string; body: string };
      shouldDisplayNotification: (
        payload: { kind?: string },
        preferences: { nudgeNotifications: boolean },
      ) => boolean;
      gameUrl: (gameId: string | null) => string;
    };
    const peerName = await worker.lookupNotificationPeerName("notification-test-game");
    const moveContent = worker.buildNotificationContent({}, peerName, null);
    const resultContent = worker.buildNotificationContent({}, peerName, "Amber Badger won");
    const nudgeContent = worker.buildNotificationContent(
      { kind: "nudge" },
      peerName,
      null,
    );
    return {
      peerName,
      ...resultContent,
      moveTitle: moveContent.title,
      nudgeTitle: nudgeContent.title,
      nudgeBody: nudgeContent.body,
      nudgeShown: worker.shouldDisplayNotification(
        { kind: "nudge" },
        { nudgeNotifications: true },
      ),
      nudgeDropped: worker.shouldDisplayNotification(
        { kind: "nudge" },
        { nudgeNotifications: false },
      ),
      url: worker.gameUrl("notification-test-game"),
    };
  });
  expect(notificationCopy.peerName).toBe("Amber Badger");
  expect(notificationCopy.title).toBe("Amber Badger won");
  expect(notificationCopy.body).toContain("open the game");
  expect(notificationCopy.moveTitle).toBe("Amber Badger made a move");
  expect(notificationCopy.nudgeTitle).toBe("Amber Badger is waiting for your move");
  expect(notificationCopy.nudgeBody).toContain("take your turn");
  expect(notificationCopy.nudgeShown).toBe(true);
  expect(notificationCopy.nudgeDropped).toBe(false);
  expect(notificationCopy.url).toBe(`${installUrl}?game=notification-test-game`);

  // The service worker reads the device-local opt-out from the same store the
  // app writes, so a nudge push is dropped before it can be shown.
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("tetractoe", 1);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction("kv", "readwrite");
        transaction
          .objectStore("kv")
          .put({ nudgeNotifications: false }, "notification-preferences");
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
      request.onerror = () => reject(request.error);
    });
  });
  const nudgePreferences = await serviceWorkerHandle.evaluate(async () => {
    const worker = self as unknown as {
      lookupNotificationPreferences: () => Promise<{ nudgeNotifications: boolean }>;
    };
    return worker.lookupNotificationPreferences();
  });
  expect(nudgePreferences.nudgeNotifications).toBe(false);

  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  const installability = await cdp.send("Page.getInstallabilityErrors") as Record<string, unknown>;
  expect(installability.installabilityErrors).toEqual([]);
  const appManifest = await cdp.send("Page.getAppManifest") as Record<string, unknown>;
  expect(appManifest.errors).toEqual([]);

  const earlyScript = await page.evaluate(async () => {
    const response = await fetch("/install-prompt.js");
    return { status: response.status, text: await response.text() };
  });
  expect(earlyScript.status).toBe(200);
  expect(earlyScript.text).toContain('addEventListener("beforeinstallprompt"');

  // Without a captured prompt the section stays visible with manual install
  // guidance instead of disappearing.
  await page.evaluate(() => {
    (window as unknown as { __tetractoeInstallPrompt: null }).__tetractoeInstallPrompt = null;
    window.dispatchEvent(new Event("tetractoe:install-prompt-change"));
  });
  await expect(page.getByText("does not offer an automatic install prompt")).toBeVisible();
  await expect(page.getByRole("button", { name: "Install app" })).toBeVisible();

  // The browser only fires this event when installation is available. Fake the
  // early-capture handoff to confirm the main menu button opens the prompt.
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
    };
    event.prompt = async () => {
      (window as unknown as { __tetractoeInstallPrompted?: boolean }).__tetractoeInstallPrompted =
        true;
    };
    event.userChoice = Promise.resolve({ outcome: "dismissed", platform: "web" });
    (window as unknown as { __tetractoeInstallPrompt: Event }).__tetractoeInstallPrompt = event;
    window.dispatchEvent(new Event("tetractoe:install-prompt-change"));
  });

  const installButton = page.getByRole("button", { name: "Install app" });
  await expect(installButton).toBeVisible();
  await expect(page.getByText("does not offer an automatic install prompt")).toHaveCount(0);
  await installButton.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __tetractoeInstallPrompted?: boolean })
            .__tetractoeInstallPrompted === true,
      ),
    )
    .toBe(true);

  await context.close();
});

test("first launch offers a generated word name and saves it", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();

  const suggestion = page.locator("#onboarding-name");
  await expect(suggestion).toHaveValue(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
  const firstSuggestion = await suggestion.inputValue();

  expect(await runAxe(page)).toEqual([]);

  const saveBox = await page.getByRole("button", { name: "Save", exact: true }).boundingBox();
  const nameBox = await page.locator("#onboarding-name").boundingBox();
  expect(saveBox).not.toBeNull();
  expect(nameBox).not.toBeNull();
  expect(saveBox!.y).toBeGreaterThan(nameBox!.y);

  await page.getByRole("button", { name: "Random" }).click();
  await expect(suggestion).not.toHaveValue(firstSuggestion);

  const acceptedName = await suggestion.inputValue();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Rules Overview" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Play tutorial" })).toBeVisible();
  await expect(page.getByText("based on Quarto")).toBeVisible();
  expect(await runAxe(page)).toEqual([]);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(page.locator(".identity-name strong")).toHaveText(acceptedName);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toHaveCount(0);
  await expect(page.locator(".identity-name strong")).toHaveText(acceptedName);
});

test("onboarding warns about deleting browser data and explains player identity", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();

  await expect(page.locator(".onboarding-warning-text")).toContainText(
    "Don’t delete this site’s browser data.",
  );
  await expect(page.locator(".onboarding-warning-text")).toContainText(
    "clearing it deletes your player and saved games",
  );

  const infoButton = page.getByRole("button", { name: "More about player identity" });
  const infoPanel = page.locator("#onboarding-identity-info");
  await expect(infoButton).toHaveAttribute("aria-expanded", "false");
  await expect(infoPanel).toHaveCount(0);

  await infoButton.click();
  await expect(infoButton).toHaveAttribute("aria-expanded", "true");
  await expect(infoPanel).toContainText("created on the device where you set it up");
  await expect(infoPanel).toContainText("public/private key pair");
  await expect(infoPanel).toContainText("The private key determines your identity");
  await expect(infoPanel).toContainText("not tied to any online account");
  await expect(infoPanel).toContainText("move your player to another device");
  await expect(infoPanel).toContainText("back it up and restore it later");
  expect(await runAxe(page)).toEqual([]);

  await infoButton.click();
  await expect(infoButton).toHaveAttribute("aria-expanded", "false");
  await expect(infoPanel).toHaveCount(0);
});

test("onboarding redirects to rules and the tutorial offer sits above the rules", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Rules Overview" })).toBeVisible();

  const tutorialButton = page.getByRole("button", { name: "Play tutorial" });
  await expect(tutorialButton).toBeVisible();
  const tutorialBox = await tutorialButton.boundingBox();
  const rulesIntroBox = await page.getByText("Tetractoe is a four-in-a-line").boundingBox();
  expect(tutorialBox).not.toBeNull();
  expect(rulesIntroBox).not.toBeNull();
  expect(tutorialBox!.y).toBeLessThan(rulesIntroBox!.y);

  await tutorialButton.click();
  await expect(page.getByRole("heading", { name: "Scripted Tutorial" })).toBeVisible();

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
});

test("onboarding accepts a custom display name", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();

  await page.locator("#onboarding-name").fill("Alice");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Rules Overview" })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(page.locator(".identity-name strong")).toHaveText("Alice");
});

test("onboarding accessibility options apply live and persist", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 800 } });
  const page = await context.newPage();

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Accessibility and Display" })).toBeVisible();

  const saveBox = await page.getByRole("button", { name: "Save", exact: true }).boundingBox();
  const importBox = await page
    .getByRole("button", { name: "Import an existing player" })
    .boundingBox();
  const accessibilityBox = await page
    .getByRole("heading", { name: "Accessibility and Display" })
    .boundingBox();
  expect(saveBox).not.toBeNull();
  expect(importBox).not.toBeNull();
  expect(accessibilityBox).not.toBeNull();
  expect(importBox!.y).toBeLessThan(accessibilityBox!.y);
  expect(accessibilityBox!.y).toBeLessThan(saveBox!.y);

  await openScaleDialog(page);
  const dialogBox = await page.getByRole("dialog", { name: "Interface Scale" }).boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(320);

  await page.locator("#ui-scale").fill("3");
  await expect(page.locator('label[for="ui-scale"]')).toContainText("300%");
  await page.getByRole("button", { name: "Done" }).click();
  await page.locator("#theme").selectOption("contrast-dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "contrast-dark");
  await page.getByLabel("Show piece attribute text on the board").check();

  expect(await runAxe(page)).toEqual([]);

  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `scrollWidth ${metrics.scrollWidth} > clientWidth ${metrics.clientWidth}`,
  ).toBeLessThanOrEqual(metrics.clientWidth + 1);

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Rules Overview" })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "contrast-dark");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.locator(".setting-row > span").filter({ hasText: "Interface scale: 300%" })).toBeVisible();
  await expect(page.locator("#theme")).toHaveValue("contrast-dark");
  await expect(page.getByLabel("Show piece attribute text on the board")).toBeChecked();

  await context.close();
});

test("onboarding imports an existing identity", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");

  await pageA.getByRole("button", { name: "Edit display name" }).click();
  await pageA.locator("#display-name").fill("Alice");
  await pageA.locator("#display-name").press("Enter");
  await expect(pageA.locator(".identity-name strong")).toHaveText("Alice");

  await pageA.getByRole("button", { name: "Settings", exact: true }).click();
  const backup = await downloadPlayerBackup(pageA);
  expect(backup.name).toMatch(/^tetractoe-backup-Alice-\d{4}-\d{2}-\d{2}\.json$/);

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await pageB.goto("/");
  await expect(pageB.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();

  await pageB.getByRole("button", { name: "Import an existing player" }).click();
  await pageB.locator("#onboarding-backup").setInputFiles({
    name: backup.name,
    mimeType: "application/json",
    buffer: backup.buffer,
  });
  await expect(pageB.locator(".onboarding-import .hint")).toContainText(backup.name);
  await pageB.getByRole("button", { name: "Import player" }).click();

  await expect(pageB.getByRole("heading", { name: "Rules Overview" })).toBeVisible();
  await pageB.getByRole("button", { name: "Done" }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageB.locator(".identity-name strong")).toHaveText("Alice");

  await contextB.close();
});

test("display name can be edited from the header", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Edit display name" }).click();
  const nameInput = page.locator("#display-name");
  await expect(nameInput).toBeFocused();

  await nameInput.fill("Quarto Player");
  await nameInput.press("Enter");
  await expect(page.locator(".identity-name strong")).toHaveText("Quarto Player");
  await expect(page.locator(".app-header p").filter({ hasText: "Display name saved." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit display name" })).toBeVisible();

  const hierarchy = await page.evaluate(() => {
    const name = document.querySelector(".identity-name strong");
    const icon = document.querySelector(".icon-button svg");
    if (!name || !icon) {
      throw new Error("Display name or edit icon not found.");
    }
    return {
      nameFontSize: parseFloat(getComputedStyle(name).fontSize),
      iconSize: icon.getBoundingClientRect().width,
    };
  });
  expect(hierarchy.nameFontSize).toBeGreaterThan(hierarchy.iconSize);

  await page.reload();
  await expect(page.locator(".identity-name strong")).toHaveText("Quarto Player");
});

test("display name changes propagate to an active game peer", async ({ browser, page: pageA }) => {
  const errors: string[] = [];
  pageA.on("pageerror", (error) => errors.push(`A: ${error.message}`));

  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  pageB.on("pageerror", (error) => errors.push(`B: ${error.message}`));
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.getByRole("button", { name: "Edit display name" }).click();
  const nameInput = pageA.locator("#display-name");
  await nameInput.fill("Alice");
  await nameInput.press("Enter");
  await expect(pageA.locator(".identity-name strong")).toHaveText("Alice");
  await expect(
    pageA.locator(".app-header p").filter({ hasText: "Display name saved." }),
  ).toBeVisible();

  await pageB.getByRole("button", { name: "Refresh" }).click();
  await expect(pageB.getByRole("heading", { name: "Game with Alice" })).toBeVisible();

  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageB.locator('section[aria-labelledby="games-heading"] .card'),
  ).toContainText("Game with Alice");

  expect(errors).toEqual([]);
  await contextB.close();
});

test("identity backup restores the same player on another device", async ({ browser, page: pageA }) => {
  const errors: string[] = [];
  pageA.on("pageerror", (error) => errors.push(`A: ${error.message}`));

  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.getByRole("button", { name: "Edit display name" }).click();
  await pageA.locator("#display-name").fill("Alice");
  await pageA.locator("#display-name").press("Enter");
  await expect(pageA.locator(".identity-name strong")).toHaveText("Alice");

  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await forfeitGame(pageA);
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);

  // Start a newer active game so both an active game and an archived game
  // exist when the identity is transferred.
  await pageA.locator(".contact-card").first().getByRole("button", { name: "Play", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.getByRole("button", { name: "Settings", exact: true }).click();
  const backup = await downloadPlayerBackup(pageA);
  expect(backup.text).toContain('"version": 2');
  expect(backup.text).toContain('"games"');

  const contextC = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageC = await contextC.newPage();
  pageC.on("pageerror", (error) => errors.push(`C: ${error.message}`));
  await openPage(pageC, "/");
  await expect(pageC.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageC.getByRole("button", { name: "Settings", exact: true }).click();
  const restoreDialog = pageC.waitForEvent("dialog");
  await pageC.locator("#backup-file").setInputFiles({
    name: backup.name,
    mimeType: "application/json",
    buffer: backup.buffer,
  });
  const dialog = await restoreDialog;
  expect(dialog.message()).toContain("Are you sure?");
  expect(dialog.message()).toContain("overwrite your existing player identity");
  await dialog.accept();
  await expect(pageC.locator(".identity-name strong")).toHaveText("Alice");
  await expect(
    pageC.locator(".settings-screen p").filter({ hasText: "Backup restored" }),
  ).toContainText("Imported 1 saved game");

  await pageC.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageC.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await expect(pageC.locator('section[aria-labelledby="games-heading"] .card')).toHaveCount(1);
  await expect(pageC.locator(".game-log summary")).toContainText("1 completed game");
  await expect(pageC.locator(".game-log .card")).toHaveCount(1);

  await pageC.locator('section[aria-labelledby="games-heading"] .card').click();
  await expect(pageC.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageC.getByRole("button", { name: "A1, empty" })).toBeVisible();
  await expect(pageC.locator(".status")).toContainText("Your turn");

  expect(errors).toEqual([]);
  await contextB.close();
  await contextC.close();
});

test("cached game list and archived logs survive an unreachable relay", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await forfeitGame(pageA);
  await expect(pageA.locator(".status")).toContainText("You forfeited");
  await expect(pageA.getByRole("button", { name: "Done" })).toBeVisible();
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  const reviewCards = pageA.locator('section[aria-labelledby="review-heading"] .card');
  await expect(reviewCards).toHaveCount(1);
  await expect(reviewCards).toContainText("won by forfeit");

  await reviewCards.first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.getByRole("button", { name: "Done" })).toBeVisible();
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(reviewCards).toHaveCount(0);

  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);
  await expect(pageA.locator(".game-log")).toContainText("won by forfeit");

  // Reload with every relay request blocked; the device cache should still render.
  await pageA.route("**/api/**", (route) => route.abort());
  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);
  await expect(pageA.locator(".game-log")).toContainText("won by forfeit");

  await pageA.locator(".game-log .card").click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.locator(".status")).toContainText("You're offline");
  await expect(pageA.getByRole("heading", { name: "Game Over" })).toBeVisible();

  await contextB.close();
});

test("unreadable finished games require a backup before deletion", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  const publicKeyId = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tetractoe", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const identity = await new Promise<{ publicKeyId?: string }>((resolve, reject) => {
      const request = database
        .transaction("kv", "readonly")
        .objectStore("kv")
        .get("identity");
      request.onsuccess = () => resolve(request.result as { publicKeyId?: string });
      request.onerror = () => reject(request.error);
    });
    database.close();
    if (!identity?.publicKeyId) {
      throw new Error("The app did not create an identity");
    }
    return identity.publicKeyId;
  });

  const now = new Date().toISOString();
  const finishedGameId = "unreadable-finished-test-game";
  const activeGameId = "unreadable-active-test-game";
  const base = {
    playerA: publicKeyId,
    playerB: publicKeyId,
    gameSalt: "AAAAAAAAAAAAAAAAAAAAAA==",
    genesisHash: "genesis",
    createdAt: now,
    updatedAt: now,
    lastSeq: 1,
    lastHash: "genesis",
  };
  const finishedMeta = { ...base, id: finishedGameId, closedAt: now };
  const activeMeta = { ...base, id: activeGameId, closedAt: null };
  let finishedReviewedAt: string | null = null;
  const detailFor = (meta: typeof finishedMeta | typeof activeMeta) => ({
    game: meta,
    moves: [
      {
        gameId: meta.id,
        seq: 1,
        actorPubkey: publicKeyId,
        ciphertext: "invalid",
        iv: "AAAAAAAAAAAAAAAA",
        prevHash: meta.genesisHash,
        signature: "invalid",
      },
    ],
    profiles: [],
  });

  await page.route("**/api/games", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { games?: unknown[] };
    await route.fulfill({
      response,
      json: {
        ...body,
        games: [
          ...(body.games ?? []),
          { ...finishedMeta, reviewedAt: finishedReviewedAt },
          activeMeta,
        ],
      },
    });
  });
  await page.route(`**/api/games/${finishedGameId}/review`, async (route) => {
    finishedReviewedAt = new Date().toISOString();
    await route.fulfill({ json: { reviewedAt: finishedReviewedAt } });
  });
  for (const meta of [finishedMeta, activeMeta]) {
    await page.route(`**/api/games/${meta.id}`, (route) =>
      route.fulfill({ json: detailFor(meta) }),
    );
    await page.route(`**/api/games/${meta.id}/offers`, (route) =>
      route.fulfill({ json: { rematch: null, match: null } }),
    );
  }

  await page.evaluate(
    async ({ owner, meta, state }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("tetractoe", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("kv", "readwrite");
        transaction.objectStore("kv").put(
          {
            owner,
            games: [
              {
                meta,
                state,
                myIndex: 0,
                peer: owner,
                peerName: "Unreadable game",
                fingerprint: "0000-0000",
                resultAcknowledgedAt: null,
              },
            ],
            savedAt: new Date().toISOString(),
          },
          "games",
        );
        transaction.objectStore("kv").put(
          {
            owner,
            ids: [meta.id],
            savedAt: new Date().toISOString(),
          },
          "dismissedUnreadableGames",
        );
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    },
    {
      owner: publicKeyId,
      meta: { ...finishedMeta, lastSeq: 0, lastHash: "stale-cache" },
      state: createInitialState(),
    },
  );

  await page.reload();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Back Up 1 Game That Could Not Be Opened?" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete game" })).toHaveCount(0);

  const legacyDismissal = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tetractoe", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const value = await new Promise<unknown>((resolve, reject) => {
      const request = database
        .transaction("kv", "readonly")
        .objectStore("kv")
        .get("dismissedUnreadableGames");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return value ?? null;
  });
  expect(legacyDismissal).toBeNull();

  await page.getByRole("button", { name: "Ask again later" }).click();
  await expect(dialog).toHaveCount(0);

  await page.reload();
  await expect(dialog).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Back Up 1 Game That Could Not Be Opened?" }),
  ).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download backup" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^tetractoe-backup-.*\.json$/);

  await expect(
    page.getByRole("heading", { name: "Delete 1 Game That Could Not Be Opened?" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Delete game" }).click();
  await expect(dialog).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Could Not Be Opened/ })).toHaveCount(0);
});

test("legacy local deletion markers cannot hide active games", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  const activeGame = pageA.getByRole("button", { name: /^Game with / }).first();
  await expect(activeGame).toBeVisible();

  const gameId = await pageA.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tetractoe", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = <T,>(key: string) =>
      new Promise<T>((resolve, reject) => {
        const request = database.transaction("kv", "readonly").objectStore("kv").get(key);
        request.onsuccess = () => resolve(request.result as T);
        request.onerror = () => reject(request.error);
      });
    const identity = await read<{ publicKeyId: string }>("identity");
    const cache = await read<{ games: Array<{ meta: { id: string } }> }>("games");
    const id = cache.games[0]?.meta.id;
    if (!id) {
      throw new Error("The active game was not cached");
    }

    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("kv", "readwrite");
      transaction.objectStore("kv").delete("games");
      transaction.objectStore("kv").put(
        {
          owner: identity.publicKeyId,
          ids: [id],
          savedAt: new Date().toISOString(),
        },
        "deletedGames",
      );
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
    return id;
  });

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.getByRole("button", { name: /^Game with / }).first()).toBeVisible();

  const stillDeleted = await pageA.evaluate(async (id) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tetractoe", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const cache = await new Promise<{ ids?: string[] }>((resolve, reject) => {
      const request = database.transaction("kv", "readonly").objectStore("kv").get("deletedGames");
      request.onsuccess = () => resolve(request.result as { ids?: string[] });
      request.onerror = () => reject(request.error);
    });
    database.close();
    return cache?.ids?.includes(id) ?? false;
  }, gameId);

  expect(stillDeleted).toBe(false);
  await expect(pageA.getByRole("button", { name: /^Game with / }).first()).toBeVisible();

  await contextB.close();
});

test("menu and cached game render while relay connection is pending", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  const gameCard = pageA.getByRole("button", { name: /^Game with / }).first();
  await expect(gameCard).toBeVisible();

  await pageA.route("**/api/**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    await route.continue();
  });
  await pageA.reload();

  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".refresh-status").first()).toContainText("Connecting…");
  await expect(gameCard).toBeVisible();

  await gameCard.click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.getByRole("button", { name: "A1, empty" })).toBeVisible();
  await expect(pageA.locator(".tray .piece-button")).toHaveCount(16);
  await expect(pageA.locator(".refresh-status").first()).toContainText("Connecting…");

  await contextB.close();
});

test("async status rows reserve their space and keep content stable", async ({ page }) => {
  await openPage(page, "/");
  const gamesHeading = page.getByRole("heading", { name: "Active Games" });
  await expect(gamesHeading).toBeVisible();

  const homeStatus = page.locator('section[aria-labelledby="games-heading"] .screen-status');
  await page.evaluate(() => window.scrollTo(0, 0));
  const gamesHeadingBefore = await gamesHeading.boundingBox();
  const homeStatusBefore = await homeStatus.boundingBox();

  await page.route("**/api/**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.reload();
  await expect(gamesHeading).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));

  await expect(homeStatus.locator(".refresh-status")).toContainText(
    /Connecting…|Loading games…/,
  );
  expect((await gamesHeading.boundingBox())?.y).toBe(gamesHeadingBefore?.y);
  expect((await homeStatus.boundingBox())?.height).toBe(homeStatusBefore?.height);

  await page.unroute("**/api/**");
  await page.getByRole("button", { name: "Stats", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your Statistics" })).toBeVisible();

  const statsSection = page.locator('section[aria-labelledby="stats-heading"]');
  const grid = statsSection.locator(".stats-grid");
  const statsStatus = statsSection.locator(".screen-status");
  await expect(grid).toBeVisible();
  const gridBefore = await grid.boundingBox();
  const statusBefore = await statsStatus.boundingBox();

  await expect(statsStatus).toContainText("Statistics are up to date.", {
    timeout: 7000,
  });
  expect(Math.abs(((await grid.boundingBox())?.height ?? 0) - (gridBefore?.height ?? 0))).toBeLessThanOrEqual(1);
  expect(
    Math.abs(((await statsStatus.boundingBox())?.height ?? 0) - (statusBefore?.height ?? 0)),
  ).toBeLessThanOrEqual(1);
});

test("relay status recovers after a successful reconnection", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.route("**/api/**", (route) => route.abort());
  await page.reload();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const offlineStatus = page.locator('section[aria-labelledby="games-heading"] .screen-status');
  await expect(offlineStatus).toContainText("You're offline");
  await expect(offlineStatus.getByRole("button", { name: "Try again" })).toBeVisible();

  await page.unroute("**/api/**");
  await offlineStatus.getByRole("button", { name: "Try again" }).click();

  await expect(offlineStatus).not.toContainText("You're offline");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
});

test("a completed refresh does not immediately start another", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.getByRole("button", { name: /^Game with / }).first()).toBeVisible({
    timeout: 15_000,
  });

  // Wait until the initial refresh has fully settled.
  const status = pageA.locator('section[aria-labelledby="games-heading"] .screen-status');
  await expect(status.locator(".checkmark")).toBeVisible();

  let refreshes = 0;
  pageA.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname === "/api/games") {
      refreshes += 1;
    }
  });
  await pageA.waitForTimeout(2_000);
  expect(refreshes).toBe(0);

  await contextB.close();
});

test("interface scale dialog fits and stays usable on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, "/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await openScaleDialog(page);

  const slider = page.locator("#ui-scale");
  const box = await slider.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeLessThan(40);

  const dialogBox = await page.getByRole("dialog", { name: "Interface Scale" }).boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(390);
  expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(844);

  expect(await runAxe(page)).toEqual([]);
});

test("home and practice have no WCAG violations", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  expect(await runAxe(page)).toEqual([]);

  await page.getByRole("button", { name: "Play", exact: true }).click();
  const practiceHeading = page.getByRole("heading", { name: "Offline Game" });
  await expect(practiceHeading).toBeVisible();
  await expectAbove(page.getByRole("button", { name: "Back" }), practiceHeading);
  expect(await runAxe(page)).toEqual([]);

  await page.getByRole("button", { name: "Select Light Big Round Hollow" }).click();
  expect(await runAxe(page)).toEqual([]);

  await page.getByRole("button", { name: "↑Send: Light Big Round Hollow" }).click();
  expect(await runAxe(page)).toEqual([]);
});

test("practice against the Automa is a separate mode and it replies automatically", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Learn the Game" })).toBeVisible();
  const automaButton = page.getByRole("button", { name: "Vs. Automa" });
  await expect(automaButton).toBeVisible();
  await expect(
    page.locator('section[aria-labelledby="learn-heading"]'),
  ).toContainText("practice against the Automa");

  await automaButton.click();
  const automaHeading = page.getByRole("heading", { name: "Practice vs. Automa" });
  await expect(automaHeading).toBeVisible();
  expect(await page.evaluate(() => window.location.search)).toBe("?screen=automa");
  await expectAbove(page.getByRole("button", { name: "Back" }), automaHeading);
  await expect(page.getByRole("button", { name: "New game" })).toBeVisible();
  await expect(
    page.getByText("You play first. Select an opening piece to hand to the Automa."),
  ).toBeVisible();
  expect(await runAxe(page)).toEqual([]);

  // The human opens by handing the Automa a piece. The Automa then places it
  // and hands one back without any additional user action.
  await page.getByRole("button", { name: "Select Light Big Round Hollow" }).click();
  await page.getByRole("button", { name: "↑Send: Light Big Round Hollow" }).click();

  await expect
    .poll(async () => (await page.locator(".status").textContent()) ?? "", {
      timeout: 15_000,
    })
    .toContain("Your turn");
  await expect(page.locator(".status")).toContainText(
    "Place the piece the Automa handed you",
  );
  await expect(
    page.getByRole("button", { name: /, Light Big Round Hollow$/ }),
  ).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Used Light Big Round Hollow" })).toBeDisabled();
  await expect(page.locator(".tray .piece-button")).toHaveCount(16);
  await expect(
    page.locator(".muted").filter({ hasText: "The Automa placed" }),
  ).toContainText("The Automa placed Light Big Round Hollow");
  expect(await runAxe(page)).toEqual([]);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Practice vs. Automa" })).toBeVisible();
  expect(await page.evaluate(() => window.location.search)).toBe("?screen=automa");

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  expect(errors).toEqual([]);
});

test("browser back from a match returns to the main menu", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Offline Game" })).toBeVisible();
  expect(await page.evaluate(() => window.location.search)).toBe("?screen=practice");

  await page.goBack();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
});

test("reloading a sub-screen keeps it open and Back returns to the menu", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Offline Game" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Offline Game" })).toBeVisible();
  expect(await page.evaluate(() => window.location.search)).toBe("?screen=practice");

  await page.goBack();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
});

test("settings open above the current screen and Back returns to it", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  expect(await page.evaluate(() => window.location.search)).toBe("?screen=settings");

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Offline Game" })).toBeVisible();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Offline Game" })).toBeVisible();
  expect(await page.evaluate(() => window.location.search)).toBe("?screen=practice");
});

test("back from join and accepted-invite screens returns to the main menu", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();

  await openPage(pageB, inviteLink);
  const joinHeading = pageB.getByRole("heading", { name: /^Join / });
  await expect(joinHeading).toBeVisible();
  await expectAbove(pageB.getByRole("button", { name: "Cancel" }), joinHeading);
  expect(await pageB.evaluate(() => window.location.search)).toContain("?join=");

  await pageB.getByRole("button", { name: "Cancel" }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  expect(await pageB.evaluate(() => window.location.search)).toBe("");

  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  expect(await pageB.evaluate(() => window.location.search)).toContain("?game=");

  await pageB.goBack();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await contextB.close();
});

test("local practice detects a winning line", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await page.getByRole("button", { name: "Play", exact: true }).click();

  await selectAndHand(page, "Light Big Round Hollow");
  await page.getByRole("button", { name: "A1, empty" }).click();
  await selectAndHand(page, "Dark Big Round Hollow");
  await page.getByRole("button", { name: "B1, empty" }).click();
  await selectAndHand(page, "Light Big Triangle Hollow");
  await page.getByRole("button", { name: "C1, empty" }).click();
  await selectAndHand(page, "Dark Big Triangle Hollow");
  await page.getByRole("button", { name: "D1, empty" }).click();

  await expect(page.locator(".status")).toContainText("Player 1 wins with a Big line in column 1");
  await expect(page.locator(".cell.winning")).toHaveCount(4);
  for (const index of [0, 4, 8, 12]) {
    await expect(page.locator(`.cell.winning[data-index="${index}"]`)).toHaveCount(1);
  }
});

test("piece pool is a board-sized 4x4 grid with used pieces disabled", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Play", exact: true }).click();

  await expect(page.getByRole("button", { name: "A1, empty" })).toHaveText("");

  const poolButtons = page.locator(".tray .piece-button");
  await expect(poolButtons).toHaveCount(16);

  const boardSize = await page.locator(".board .cell").first().evaluate((element) => getComputedStyle(element).width);
  const poolSize = await poolButtons.first().evaluate((element) => getComputedStyle(element).width);
  expect(poolSize).toBe(boardSize);

  const tray = await page.locator(".tray").evaluate((element) => ({
    display: getComputedStyle(element).display,
    columns: getComputedStyle(element).gridTemplateColumns,
  }));
  expect(tray.display).toBe("grid");
  expect(tray.columns.split(" ")).toHaveLength(4);

  await selectAndHand(page, "Light Big Round Hollow");
  await expect(page.getByRole("button", { name: "Used Light Big Round Hollow" })).toBeDisabled();
  await expect(poolButtons).toHaveCount(16);
});

test("big pieces are at least 50% larger than small pieces", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Play", exact: true }).click();

  const diameters = await page.evaluate(() => {
    const measure = (label: string) => {
      const button = [...document.querySelectorAll(".tray .piece-button")].find(
        (candidate) => candidate.getAttribute("aria-label") === label,
      );
      if (!button) {
        throw new Error(`Piece not found: ${label}`);
      }
      const shape = button.querySelector("svg circle, svg polygon");
      if (!shape) {
        throw new Error(`Shape not found: ${label}`);
      }
      return shape.getBoundingClientRect().width;
    };

    return {
      bigRound: measure("Select Light Big Round Hollow"),
      smallRound: measure("Select Light Small Round Hollow"),
      bigTriangle: measure("Select Light Big Triangle Hollow"),
      smallTriangle: measure("Select Light Small Triangle Hollow"),
    };
  });

  expect(diameters.bigRound).toBeGreaterThanOrEqual(diameters.smallRound * 1.5);
  expect(diameters.bigTriangle).toBeGreaterThanOrEqual(diameters.smallTriangle * 1.5);
});

test("triangle hollow markers are triangles and hollow fills sit closer to mid luminance", async ({
  page,
}) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Play", exact: true }).click();

  const hollowPieces = await page.evaluate(() => {
    const luminance = (color: string) => {
      const match = color.match(/\d+/g);
      if (!match || match.length < 3) {
        return Number.POSITIVE_INFINITY;
      }
      const channels = match.slice(0, 3).map((value) => {
        const channel = Number(value) / 255;
        return channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };

    return [...document.querySelectorAll(".tray .piece-button")].flatMap((button) => {
      const label = button.getAttribute("aria-label") ?? "";
      if (!label.startsWith("Select")) {
        return [];
      }
      const shapes = [...button.querySelectorAll("svg circle, svg polygon")];
      if (shapes.length < 2) {
        return [];
      }
      const body = getComputedStyle(shapes[0]).fill;
      const markerFill = getComputedStyle(shapes[1]).fill;
      const markerOutline = getComputedStyle(shapes[1]).stroke;
      const bodyLuminance = luminance(body);
      const markerLuminance = luminance(markerFill);
      const outlineLuminance = luminance(markerOutline);
      const isDark = label.includes("Dark");
      return [{
        label,
        markerShape: shapes[1].tagName.toLowerCase(),
        markerCloserToMid:
          Math.abs(markerLuminance - 0.5) < Math.abs(bodyLuminance - 0.5),
        outlineContrasts: isDark ? outlineLuminance > 0.9 : outlineLuminance < 0.1,
      }];
    });
  });

  expect(hollowPieces).toHaveLength(8);
  for (const piece of hollowPieces) {
    expect(piece.markerCloserToMid).toBe(true);
    expect(piece.outlineContrasts).toBe(true);
    if (piece.label.includes("Triangle")) {
      expect(piece.markerShape).toBe("polygon");
    } else {
      expect(piece.markerShape).toBe("circle");
    }
  }
});

test("pending placement can be moved before handoff", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Play", exact: true }).click();

  await selectAndHand(page, "Light Big Round Hollow");
  await page.getByRole("button", { name: "A1, empty" }).click();
  await expect(page.getByRole("button", { name: "A1, Light Big Round Hollow" })).toBeVisible();

  await page.getByRole("button", { name: "B1, empty" }).click();
  await expect(page.getByRole("button", { name: "A1, empty" })).toBeVisible();
  await expect(page.getByRole("button", { name: "B1, Light Big Round Hollow" })).toBeVisible();
  await expect(page.locator(".status")).toContainText("Piece placed at B1");

  await page.getByRole("button", { name: "Select Dark Big Round Hollow" }).click();
  await expect(page.locator(".piece-tooltip")).toContainText("Dark Big Round Hollow");

  await page.getByRole("button", { name: "C1, empty" }).click();
  await expect(page.getByRole("button", { name: "B1, empty" })).toBeVisible();
  await expect(page.getByRole("button", { name: "C1, Light Big Round Hollow" })).toBeVisible();
  await expect(page.locator(".piece-tooltip")).toContainText("Dark Big Round Hollow");

  await page.getByRole("button", { name: "↑Send: Dark Big Round Hollow" }).click();
  await expect(page.locator(".status")).toContainText("Player 1's turn");
  await expect(page.getByRole("button", { name: "C1, Light Big Round Hollow" })).toBeVisible();
});

test("invite and asynchronous move sync across two clients", async ({ browser, page: pageA }) => {
  const errors: string[] = [];
  pageA.on("pageerror", (error) => errors.push(`A: ${error.message}`));

  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();
  expect(inviteLink).toContain("?join=");

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  pageB.on("pageerror", (error) => errors.push(`B: ${error.message}`));

  await openPage(pageB, inviteLink);
  await expect(pageB.getByRole("heading", { name: /^Join / })).toBeVisible();
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // The accepting player is player A and opens the game.
  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");

  // The inviter reloads and opens the game.
  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const gameButton = pageA.getByRole("button", { name: /^Game with / }).first();
  await expect(gameButton).toBeVisible();
  expect(await gameButton.locator(".card-title").textContent()).toMatch(
    /^Game with [A-Z][a-z]+ [A-Z][a-z]+$/,
  );
  await gameButton.click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // Inviter places the handed piece and hands one back. That move accepts the match.
  await pageA.getByRole("button", { name: "A1, empty" }).click();
  await selectAndHand(pageA, "Dark Small Round Hollow");
  await expect(pageA.locator(".status")).toContainText("Waiting for");
  await expect(pageA.getByText(/Match requested/)).toHaveCount(0);

  // Acceptor refreshes and should now see their turn.
  await pageB.getByRole("button", { name: "Refresh" }).click();
  await expect(pageB.locator(".status")).toContainText("Your turn");

  expect(errors).toEqual([]);
  await contextB.close();
});

test("first remote move offers notifications and enables them", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await installNotificationStubs(contextB);

  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  const requestCount = () =>
    pageB.evaluate(
      () =>
        (window as unknown as { __notificationTestState: { requests: number } })
          .__notificationTestState.requests,
    );

  // The accepting player sends the first move to their opponent.
  await selectAndHand(pageB, "Light Small Round Hollow");

  const prompt = pageB.getByRole("dialog", { name: "Enable Notifications?" });
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText("first move");
  await expect(prompt).toContainText("ask for permission");
  expect(await requestCount()).toBe(0);
  expect(await runAxe(pageB)).toEqual([]);

  await prompt.getByRole("button", { name: "Enable notifications" }).click();

  await expect(prompt).toHaveCount(0);
  expect(await requestCount()).toBe(1);
  await expect(
    pageB.locator(".notice").filter({ hasText: "Notifications are enabled" }),
  ).toContainText("Notifications are enabled");
  expect(
    await pageB.evaluate(() => localStorage.getItem("tetractoe-notification-prompt-handled")),
  ).toBe("1");

  await pageB.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(pageB.getByRole("button", { name: "Disable notifications" })).toBeVisible();

  await contextB.close();
});

test("declining notifications leaves the setting off", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await installNotificationStubs(contextB);
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await selectAndHand(pageB, "Light Small Round Hollow");

  const prompt = pageB.getByRole("dialog", { name: "Enable Notifications?" });
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "Not now" }).click();
  await expect(prompt).toHaveCount(0);

  const requests = await pageB.evaluate(
    () =>
      (window as unknown as { __notificationTestState: { requests: number } })
        .__notificationTestState.requests,
  );
  expect(requests).toBe(0);

  await pageB.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(pageB.getByRole("button", { name: "Enable notifications" })).toBeVisible();
  expect(
    await pageB.evaluate(() => localStorage.getItem("tetractoe-notification-prompt-handled")),
  ).toBe("1");

  await contextB.close();
});

test("notification game deep link opens the matching game", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  const gameId = await pageB.evaluate(async () => {
    const response = await fetch("/api/games");
    const data = await response.json();
    return data.games[0].id as string;
  });

  await openPage(pageB, `/?game=${encodeURIComponent(gameId)}`);
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageB.getByRole("button", { name: "A1, empty" })).toBeVisible();
  expect(await pageB.evaluate(() => window.location.search)).toBe(
    `?game=${encodeURIComponent(gameId)}`,
  );

  await pageB.reload();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageB.goBack();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await contextB.close();
});

test("nudge is offered after six hours and sends a reminder", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await installNotificationStubs(contextB);
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // The accepting player sends the first move and enables notifications, so
  // the opponent has a push subscription to receive the nudge.
  await selectAndHand(pageB, "Light Small Round Hollow");
  const prompt = pageB.getByRole("dialog", { name: "Enable Notifications?" });
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "Enable notifications" }).click();
  await expect(prompt).toHaveCount(0);

  // The inviter opens the game and sends a move back, leaving the opponent's
  // turn pending.
  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.getByRole("button", { name: "A1, empty" }).click();
  await selectAndHand(pageA, "Dark Small Round Hollow");
  await expect(pageA.locator(".status")).toContainText("Waiting for");

  const gameId = await pageA.evaluate(() =>
    new URL(window.location.href).searchParams.get("game"),
  );
  expect(gameId).toBeTruthy();

  // Nudging is rejected while the opponent has not been waiting six hours.
  const early = await pageA.evaluate(async (id) => {
    const response = await fetch(`/api/games/${id}/nudge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    return { status: response.status, body: await response.json() };
  }, gameId);
  expect(early.status).toBe(409);

  ageGame(gameId!, 7);
  await pageA.getByRole("button", { name: "Refresh" }).click();

  const nudgeButton = pageA.getByRole("button", { name: /^Nudge / });
  await expect(nudgeButton).toBeVisible();
  await expect(
    pageA.getByText(/It's been a while since .+ moved\./),
  ).toBeVisible();
  await nudgeButton.click();
  await expect(
    pageA.locator(".notice").filter({ hasText: "Nudge sent" }),
  ).toBeVisible();
  await expect(nudgeButton).toHaveCount(0);

  // A second nudge for the same turn is rejected by the relay.
  const duplicate = await pageA.evaluate(async (id) => {
    const response = await fetch(`/api/games/${id}/nudge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    return { status: response.status, body: await response.json() };
  }, gameId);
  expect(duplicate.status).toBe(409);

  await contextB.close();
});

test("a nudge opt-out hides the opponent's nudge button", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await installNotificationStubs(contextB);
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // Enable notifications, then opt out of nudges before sending any moves so
  // the opt-out travels in the opening move.
  await pageB.getByRole("button", { name: "Settings", exact: true }).click();
  await pageB.getByRole("button", { name: "Enable notifications" }).click();
  const allowNudges = pageB.getByLabel("Allow nudges");
  await expect(allowNudges).toBeChecked();
  await allowNudges.uncheck();
  await expect(pageB.getByText("Nudges are off.", { exact: true })).toBeVisible();
  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await selectAndHand(pageB, "Light Small Round Hollow");

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.getByRole("button", { name: "A1, empty" }).click();
  await selectAndHand(pageA, "Dark Small Round Hollow");
  await expect(pageA.locator(".status")).toContainText("Waiting for");

  const gameId = await pageA.evaluate(() =>
    new URL(window.location.href).searchParams.get("game"),
  );
  expect(gameId).toBeTruthy();

  ageGame(gameId!, 7);
  await pageA.getByRole("button", { name: "Refresh" }).click();
  await expect(pageA.getByRole("button", { name: /^Nudge / })).toHaveCount(0);

  const preferences = await pageB.evaluate(async () => {
    return new Promise<unknown>((resolve, reject) => {
      const request = indexedDB.open("tetractoe", 1);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction("kv", "readonly");
        const get = transaction.objectStore("kv").get("notification-preferences");
        get.onsuccess = () => {
          database.close();
          resolve(get.result);
        };
        get.onerror = () => reject(get.error);
      };
      request.onerror = () => reject(request.error);
    });
  });
  expect(preferences).toEqual({ nudgeNotifications: false });

  await contextB.close();
});

test("no document-level horizontal overflow at 320px and extreme scales", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 800 } });
  const page = await context.newPage();
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Settings", exact: true }).click();

  async function assertNoOverflow() {
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(metrics.scrollWidth, `scrollWidth ${metrics.scrollWidth} > clientWidth ${metrics.clientWidth}`).toBeLessThanOrEqual(
      metrics.clientWidth + 1,
    );
  }

  await openScaleDialog(page);
  await page.locator("#ui-scale").fill("0.25");
  await expect(page.locator('label[for="ui-scale"]')).toContainText("25%");
  await assertNoOverflow();

  await page.locator("#ui-scale").fill("3");
  await expect(page.locator('label[for="ui-scale"]')).toContainText("300%");
  await assertNoOverflow();
  await page.getByRole("button", { name: "Done" }).click();
  await assertNoOverflow();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await assertNoOverflow();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await assertNoOverflow();

  await page.getByRole("button", { name: "Select Light Big Round Hollow" }).click();
  await assertNoOverflow();

  await page.getByLabel("3D view").check();
  await assertNoOverflow();
  await expect(page.locator(".board")).toHaveClass(/board-3d/);

  await context.close();
});

test("keyboard navigation and activation complete a practice turn", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Play", exact: true }).click();

  const a1 = page.getByRole("button", { name: "A1, empty" });
  await a1.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "A2, empty" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "B2, empty" })).toBeFocused();

  await expect(page.getByRole("button", { name: "↑Send: selected piece" })).toBeDisabled();

  const opening = page.getByRole("button", { name: "Select Light Big Round Hollow" });
  await opening.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".piece-tooltip")).toContainText("Light Big Round Hollow");

  // Selecting the piece again does not submit it.
  await page.keyboard.press("Enter");
  await expect(page.locator(".status")).toContainText("Player 1's turn");

  const openingSubmit = page.getByRole("button", { name: "↑Send: Light Big Round Hollow" });
  await expect(openingSubmit).toBeEnabled();
  await openingSubmit.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".status")).toContainText("Player 2's turn");

  await page.getByRole("button", { name: "A1, empty" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".status")).toContainText("Piece placed at A1");
  await expect(page.getByRole("button", { name: "A1, Light Big Round Hollow" })).toBeVisible();

  const handoff = page.getByRole("button", { name: "Select Dark Big Round Hollow" });
  await handoff.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".piece-tooltip")).toContainText("Dark Big Round Hollow");

  // Selecting the piece again does not submit it.
  await page.keyboard.press("Enter");
  await expect(page.locator(".status")).toContainText("Player 2's turn");

  const handoffSubmit = page.getByRole("button", { name: "↑Send: Dark Big Round Hollow" });
  await expect(handoffSubmit).toBeEnabled();
  await handoffSubmit.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".status")).toContainText("Player 1's turn");
  await expect(page.getByRole("button", { name: "A1, Light Big Round Hollow" })).toBeVisible();
});

test("creating a game with an existing peer reuses the open game", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCards = pageA.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCards).toHaveCount(1);
  await expect(pageA.locator(".contact-card").first()).toBeVisible();

  await pageA.locator(".contact-card").first().getByRole("button", { name: "Play", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(activeCards).toHaveCount(1);

  await contextB.close();
});

test("players can export and share contact game history", async ({ browser, page: pageA }) => {
  const errors: string[] = [];
  pageA.on("pageerror", (error) => errors.push(`A: ${error.message}`));

  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Edit display name" }).click();
  await pageA.locator("#display-name").fill("Alice");
  await pageA.locator("#display-name").press("Enter");
  await expect(pageA.locator(".identity-name strong")).toHaveText("Alice");

  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  pageB.on("pageerror", (error) => errors.push(`B: ${error.message}`));
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageB.getByRole("button", { name: "Edit display name" }).click();
  await pageB.locator("#display-name").fill("Bob");
  await pageB.locator("#display-name").press("Enter");
  await expect(pageB.locator(".identity-name strong")).toHaveText("Bob");

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCards = pageA.locator(
    'section[aria-labelledby="games-heading"] .card-list .card',
  );
  await expect(activeCards).toHaveCount(1, { timeout: 15_000 });
  await activeCards.first().click();
  await forfeitGame(pageA);
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.locator(".contact-card .contact-open").first().click();
  await expect(pageA.getByRole("heading", { name: /^Contact: / })).toBeVisible();

  const encryptedDownload = pageA.waitForEvent("download");
  await pageA.getByRole("button", { name: /^Send to / }).click();
  const encrypted = await encryptedDownload;
  const encryptedName = encrypted.suggestedFilename();
  expect(encryptedName).toMatch(/^tetractoe-games-Alice-with-Bob-\d{4}-\d{2}-\d{2}\.json$/);
  const encryptedPath = await encrypted.path();
  const encryptedText = fs.readFileSync(encryptedPath, "utf8");
  expect(encryptedText).toContain("tetractoe-contact-share");
  expect(encryptedText).not.toContain('"games"');
  expect(encryptedText).not.toContain('"stats"');

  const sharedDownload = pageA.waitForEvent("download");
  await pageA.locator(".share-button").click();
  const shared = await sharedDownload;
  const sharedName = shared.suggestedFilename();
  expect(sharedName).toMatch(
    /^tetractoe-shared-games-Alice-with-Bob-\d{4}-\d{2}-\d{2}\.json$/,
  );
  const sharedPath = await shared.path();
  const sharedText = fs.readFileSync(sharedPath, "utf8");
  expect(sharedText).toContain("tetractoe-contact-export");
  expect(sharedText).toContain('"games"');
  expect(sharedText).toContain('"stats"');

  await pageB.getByRole("button", { name: "Settings", exact: true }).click();
  await pageB.locator("#contact-share-file").setInputFiles({
    name: encryptedName,
    mimeType: "application/json",
    buffer: fs.readFileSync(encryptedPath),
  });
  // Bob already had statistics for this game (or a stale copy of it), so the
  // import overwrites his record instead of adding a second one.
  await expect(
    pageB.getByText("Updated statistics for 1 game. From Alice."),
  ).toBeVisible();

  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await expect(pageB.locator(".contact-card").first()).toBeVisible({ timeout: 15_000 });
  await expect(pageB.locator(".contact-card").first()).toContainText("Alice");

  expect(errors).toEqual([]);
  await contextB.close();
});

test("contact details show the active game and log, and blocking moves the contact", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCards = pageA.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCards).toHaveCount(1, { timeout: 15_000 });
  await activeCards.first().click();
  await forfeitGame(pageA);
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  // An unreviewed finished game belongs in the review list, not either log.
  await expect(pageA.locator(".game-log .card")).toHaveCount(0);
  await expect(
    pageA.locator('section[aria-labelledby="review-heading"] .card'),
  ).toHaveCount(1);
  await pageA.locator(".contact-card .contact-open").first().click();
  await expect(pageA.getByRole("heading", { name: /^Contact: / })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="contact-log-heading"] .card'),
  ).toHaveCount(0);
  await expect(pageA.getByText(/waiting for review on the main screen/)).toBeVisible();
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.locator('section[aria-labelledby="review-heading"] .card').first().click();
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);

  // Create a newer active game after filing the finished one in the log.
  await pageA.locator(".contact-card").first().getByRole("button", { name: "Play", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.locator(".game-last-action")).toHaveText(
    /^(Game started|You moved|Opponent moved|Ended) /,
  );
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.locator(".contact-card .contact-open").first().click();
  await expect(pageA.getByRole("heading", { name: /^Contact: / })).toBeVisible();
  const playerIdField = pageA.getByLabel("Player ID");
  await expect(playerIdField).toHaveJSProperty("readOnly", true);
  await expect(playerIdField).not.toHaveValue("");
  await expect(
    pageA.locator('section[aria-labelledby="contact-active-heading"] .card'),
  ).toHaveCount(1);
  await expect(
    pageA.locator('section[aria-labelledby="contact-log-heading"] .card'),
  ).toHaveCount(1);
  expect(await runAxe(pageA)).toEqual([]);

  await pageA.getByRole("button", { name: "Block player" }).click();
  const dialog = pageA.getByRole("dialog", { name: /^Block / });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Block player" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(0);
  await pageA.getByRole("button", { name: "Settings", exact: true }).click();
  await pageA.getByRole("button", { name: "Blocked players" }).click();
  await expect(pageA.getByRole("heading", { name: "Blocked Players" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    pageA.locator('section[aria-labelledby="blocked-heading"] .contact-card'),
  ).toHaveCount(1);
  expect(await runAxe(pageA)).toEqual([]);

  await contextB.close();
});

test("deleting a contact removes it without deleting game history", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".contact-card .contact-open").first()).toBeVisible();

  await pageA.locator(".contact-card .contact-open").first().click();
  await expect(pageA.getByRole("heading", { name: /^Contact: / })).toBeVisible();

  await pageA.getByRole("button", { name: "Delete contact" }).click();
  const dialog = pageA.getByRole("dialog", { name: /^Delete Contact / });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Delete contact" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(0);
  await expect(
    pageA.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(1, { timeout: 15_000 });

  // The contact stays hidden after a reload even though the game still exists.
  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(0);
  await expect(
    pageA.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(1, { timeout: 15_000 });
  expect(await runAxe(pageA)).toEqual([]);

  await contextB.close();
});

test("an archived game opened from contact details stacks above the contact screen", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCards = pageA.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCards).toHaveCount(1, { timeout: 15_000 });
  await activeCards.first().click();
  await forfeitGame(pageA);
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);

  await pageA.locator(".contact-card .contact-open").first().click();
  const contactHeading = pageA.getByRole("heading", { name: /^Contact: / });
  await expect(contactHeading).toBeVisible();
  await expectAbove(pageA.getByRole("button", { name: "Back" }), contactHeading);
  expect(await pageA.evaluate(() => window.location.search)).toContain("screen=contact");

  await pageA.locator('section[aria-labelledby="contact-log-heading"] .card').first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  expect(await pageA.evaluate(() => window.location.search)).toContain("game=");

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // Back walks from the game to the contact detail, then from there to the menu.
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: /^Contact: / })).toBeVisible();
  expect(await pageA.evaluate(() => window.location.search)).toContain("screen=contact");

  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await contextB.close();
});

test("notification navigation from contact details replaces the stack", async ({
  browser,
  page: pageA,
}) => {
  await pageA.addInitScript(() => {
    const listeners: Array<(event: MessageEvent) => void> = [];
    const serviceWorker = {
      addEventListener(type: string, listener: EventListener) {
        if (type === "message") {
          listeners.push(listener as (event: MessageEvent) => void);
        }
      },
      removeEventListener(type: string, listener: EventListener) {
        if (type === "message") {
          const index = listeners.indexOf(listener as (event: MessageEvent) => void);
          if (index >= 0) {
            listeners.splice(index, 1);
          }
        }
      },
      ready: Promise.resolve(),
      getRegistration: async () => null,
      getRegistrations: async () => [],
    };
    Object.defineProperty(Navigator.prototype, "serviceWorker", {
      configurable: true,
      get: () => serviceWorker,
    });
    Object.defineProperty(window, "__emitTetractoeNavigation", {
      configurable: true,
      value: (data: unknown) => {
        const event = new MessageEvent("message", { data });
        for (const listener of listeners) {
          listener(event);
        }
      },
    });
  });

  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  const gameId = await pageB.evaluate(async () => {
    const response = await fetch("/api/games");
    const data = (await response.json()) as { games: Array<{ id: string }> };
    return data.games[0].id;
  });

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".contact-card .contact-open").first()).toBeVisible();
  await pageA.locator(".contact-card .contact-open").first().click();
  await expect(pageA.getByRole("heading", { name: /^Contact: / })).toBeVisible();
  await pageA.locator('section[aria-labelledby="contact-active-heading"] .card').first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.getByRole("heading", { name: /^Contact: / })).toHaveCount(0);

  // The notification arrives while the game is stacked above the contact.
  await pageA.evaluate(
    (id) => {
      (window as unknown as {
        __emitTetractoeNavigation: (data: unknown) => void;
      }).__emitTetractoeNavigation({
        type: "tetractoe:navigate",
        gameId: id,
        peerName: "Notification Peer",
      });
    },
    gameId,
  );

  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.getByRole("heading", { name: /^Contact: / })).toHaveCount(0);
  expect(await pageA.evaluate(() => window.location.search)).toContain("game=");

  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.getByRole("heading", { name: /^Contact: / })).toHaveCount(0);

  await contextB.close();
});

test("forfeit at any time ends the game and Done files it in the log", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // The accepting player is player 0 and has the first turn. The inviter
  // can still forfeit while waiting.
  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.locator(".status")).toContainText("Waiting for");
  await expect(pageA.getByRole("button", { name: "Forfeit" })).toBeVisible();

  // Forfeiting asks for confirmation, and cancelling leaves the game active.
  await pageA.getByRole("button", { name: "Forfeit" }).click();
  const forfeitDialog = pageA.getByRole("dialog", { name: /^Forfeit Game with / });
  await expect(forfeitDialog).toBeVisible();
  await forfeitDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(forfeitDialog).toBeHidden();
  await expect(pageA.locator(".status")).toContainText("Waiting for");

  await forfeitGame(pageA);
  await expect(pageA.locator(".status")).toContainText("You forfeited");
  await expect(pageA.getByRole("button", { name: "Done" })).toBeVisible();
  await expect(pageA.getByRole("button", { name: "Rematch" })).toBeVisible();

  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(0);
  await expect(
    pageA.locator('section[aria-labelledby="review-heading"] .card'),
  ).toHaveCount(0);
  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);
  await expect(pageA.locator(".game-log")).toContainText("won by forfeit");
  expect(await runAxe(pageA)).toEqual([]);

  await expect(pageB.locator(".status")).toContainText("forfeited; you win");

  await contextB.close();
});

test("finished games sit above active games and can be filed from the card", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCards = pageA.locator(
    'section[aria-labelledby="games-heading"] .card-list .card',
  );
  await expect(activeCards).toHaveCount(1);

  await forfeitGame(pageB);
  await pageA.reload();

  const finishedHeading = pageA.getByRole("heading", { name: "Finished Games" });
  const activeHeading = pageA.getByRole("heading", { name: "Active Games" });
  await expect(finishedHeading).toBeVisible();
  await expectAbove(finishedHeading, activeHeading);

  const reviewRows = pageA.locator(
    'section[aria-labelledby="review-heading"] .game-card-row',
  );
  await expect(reviewRows).toHaveCount(1);
  await expect(reviewRows).toContainText("won by forfeit");
  await expect(reviewRows.getByRole("button", { name: "Done" })).toBeVisible();
  await expect(reviewRows.getByRole("button", { name: "Rematch" })).toBeVisible();

  await reviewRows.getByRole("button", { name: "Done" }).click();
  await expect(finishedHeading).toHaveCount(0);
  await expect(reviewRows).toHaveCount(0);
  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);

  await contextB.close();
});

test("game log entries can be deleted from the game screen after confirmation", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await forfeitGame(pageA);
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);
  await pageA.locator(".game-log .card").click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  const deleteButton = pageA.getByRole("button", { name: "Delete", exact: true });
  await expect(deleteButton).toBeVisible();
  await expect(deleteButton).toHaveClass(/danger-button/);
  await expect(pageA.getByRole("button", { name: "Done" })).toHaveCount(0);
  await expect(pageA.getByRole("button", { name: "Back" })).toBeVisible();
  await expect(pageA.getByRole("button", { name: "Rematch" })).toBeVisible();

  await deleteButton.click();
  const dialog = pageA.getByRole("dialog", { name: /^Delete Game with / });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("You can restore deleted games from Settings");

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await deleteButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Delete game" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log .card")).toHaveCount(0);
  await expect(pageA.locator(".game-log summary")).toContainText("0 completed games");
  await expect(pageA.locator(".game-log")).toContainText("No completed games yet.");

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log summary")).toContainText("0 completed games");
  await expect(pageA.locator(".game-log .card")).toHaveCount(0);

  // Deleting a log entry never decrements statistics.
  await pageA.getByRole("button", { name: "Stats", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Your Statistics" })).toBeVisible();
  await expect(pageA.locator(".stats-grid dd").first()).toHaveText("1");
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  // Drop the cached copy too, so restoring must bring it back from the relay.
  await pageA.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tetractoe", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("kv", "readwrite");
      transaction.objectStore("kv").delete("games");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });

  await pageA.getByRole("button", { name: "Settings", exact: true }).click();
  await pageA.getByRole("button", { name: "Restore deleted games" }).click();
  await expect(
    pageA.locator("p").filter({ hasText: "Restored 1 closed game" }),
  ).toBeVisible();

  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);
  await expect(pageA.locator(".game-log summary")).toContainText("1 completed game");

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);

  // Restoring a deleted game does not double-count its statistics.
  await pageA.getByRole("button", { name: "Stats", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Your Statistics" })).toBeVisible();
  await expect(pageA.locator(".stats-grid dd").first()).toHaveText("1");

  expect(await runAxe(pageA)).toEqual([]);
  await contextB.close();
});

test("a reviewed finished game stays gone after local deletion", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.getByRole("button", { name: /^Game with / }).first()).toBeVisible({
    timeout: 15_000,
  });

  const gameId = await pageA.evaluate(async () => {
    const data = (await (await fetch("/api/games")).json()) as {
      games: Array<{ id: string }>;
    };
    return data.games[0].id;
  });

  await forfeitGame(pageB);
  await pageA.reload();
  const reviewCards = pageA.locator('section[aria-labelledby="review-heading"] .card');
  await expect(reviewCards).toHaveCount(1);
  await reviewCards.first().click();
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await expect
    .poll(async () =>
      pageA.evaluate(async (id) => {
        const response = await fetch(`/api/games/${encodeURIComponent(id)}`);
        if (!response.ok) {
          return null;
        }
        const data = (await response.json()) as {
          game?: { closedAt?: string | null };
        };
        return data.game?.closedAt ?? null;
      }, gameId),
    )
    .not.toBeNull();

  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);
  await pageA.locator(".game-log .card").click();
  await pageA.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = pageA.getByRole("dialog", { name: /^Delete Game with / });
  await dialog.getByRole("button", { name: "Delete game" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log .card")).toHaveCount(0);
  await expect(reviewCards).toHaveCount(0);

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log .card")).toHaveCount(0);
  await expect(reviewCards).toHaveCount(0);

  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageB.reload();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageB.locator('section[aria-labelledby="review-heading"] .card'),
  ).toHaveCount(1);

  await contextB.close();
});

test("deleting a filed game records a missing review on the relay", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  const gameId = await pageA.evaluate(async () => {
    const data = (await (await fetch("/api/games")).json()) as {
      games: Array<{ id: string }>;
    };
    return data.games[0].id;
  });

  // The opponent forfeits, so this finished game is waiting for review.
  await forfeitGame(pageB);
  await pageA.reload();
  const reviewCards = pageA.locator('section[aria-labelledby="review-heading"] .card');
  await expect(reviewCards).toHaveCount(1);

  // Simulate a lost background review write when Done files the game.
  let blockReviews = true;
  await pageA.route("**/api/games/*/review", (route) =>
    blockReviews ? route.abort() : route.continue(),
  );
  await pageA.route("**/api/games/*/close", (route) =>
    blockReviews ? route.abort() : route.continue(),
  );

  await reviewCards.first().click();
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);

  await expect
    .poll(async () =>
      pageA.evaluate(async (id) => {
        const response = await fetch(`/api/games/${encodeURIComponent(id)}`);
        if (!response.ok) {
          return "missing";
        }
        const data = (await response.json()) as {
          game?: { reviewedAt?: string | null };
        };
        return data.game?.reviewedAt ?? null;
      }, gameId),
    )
    .toBeNull();

  // Opening the game screen and deleting must repair the missing review, so a
  // fresh load does not bring the entry back as an unreviewed game.
  await pageA.locator(".game-log summary").click();
  await pageA.locator(".game-log .card").click();
  blockReviews = false;
  await pageA.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = pageA.getByRole("dialog", { name: /^Delete Game with / });
  await dialog.getByRole("button", { name: "Delete game" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await expect
    .poll(async () =>
      pageA.evaluate(async (id) => {
        const response = await fetch(`/api/games/${encodeURIComponent(id)}`);
        if (!response.ok) {
          return "missing";
        }
        const data = (await response.json()) as {
          game?: { reviewedAt?: string | null };
        };
        return data.game?.reviewedAt ?? null;
      }, gameId),
    )
    .not.toBeNull();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log .card")).toHaveCount(0);
  await expect(reviewCards).toHaveCount(0);

  await contextB.close();
});

test("a move in a rematch game accepts it and the loser opens", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCards = pageA.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCards).toHaveCount(1);

  // The accepting player is player 0, so they are the loser when they forfeit.
  await forfeitGame(pageB);
  await expect(pageB.locator(".status")).toContainText("You forfeited");

  // The winner requests the rematch from the review list.
  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const reviewCards = pageA.locator('section[aria-labelledby="review-heading"] .card');
  await expect(reviewCards).toHaveCount(1);
  await expect(reviewCards).toContainText("won by forfeit");
  await expect(activeCards).toHaveCount(0);
  await expect(pageA.locator(".game-log .card")).toHaveCount(0);

  // The rematch button on the finished card opens the pending rematch directly.
  const reviewRow = pageA
    .locator('section[aria-labelledby="review-heading"] .game-card-row')
    .first();
  await reviewRow.getByRole("button", { name: "Rematch" }).click();

  // Requesting opens the pending game; the winner waits because the loser is first.
  await expect(pageA.locator(".status")).toContainText("Waiting for", { timeout: 15_000 });
  await expect(
    pageA.getByRole("status").filter({ hasText: "accept by making a move" }),
  ).toBeVisible();

  // The loser accepts simply by making the opening handoff.
  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCardsB = pageB.locator(
    'section[aria-labelledby="games-heading"] .card-list .card',
  );
  await expect(activeCardsB).toHaveCount(1, { timeout: 15_000 });
  await expect(activeCardsB).toContainText("make a move to accept", { timeout: 15_000 });
  await activeCardsB.first().click();
  await expect(pageB.locator(".status")).toContainText("Your turn");
  await expect(
    pageB.getByRole("status").filter({ hasText: "Making a move accepts" }),
  ).toBeVisible();
  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");

  await pageA.getByRole("button", { name: "Refresh" }).click();
  await expect(pageA.locator(".status")).toContainText("Your turn");
  await expect(pageA.getByText(/Rematch requested/)).toHaveCount(0);

  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(activeCards).toHaveCount(1);
  await expect(reviewCards).toHaveCount(0);
  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);

  // Opening the filed game must not jump to the accepted rematch. The active
  // game is reachable only through the explicit shortcut.
  await pageA.locator(".game-log .card").click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.locator(".status")).toContainText("you win");
  await expect(pageA.getByRole("button", { name: "Go to active game" })).toBeVisible();
  await pageA.getByRole("button", { name: "Go to active game" }).click();
  await expect(pageA.locator(".status")).toContainText("Your turn");

  await contextB.close();
});

test("a finished rematch game offers another rematch", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // Finish the first game.
  await forfeitGame(pageB);
  await expect(pageB.locator(".status")).toContainText("You forfeited");

  // Start a rematch from the review list.
  await pageA.reload();
  const reviewCards = pageA.locator('section[aria-labelledby="review-heading"] .card');
  await expect(reviewCards).toHaveCount(1);
  await reviewCards.first().click();
  await pageA.getByRole("button", { name: "Rematch" }).click();
  await expect(pageA.locator(".status")).toContainText("Waiting for", { timeout: 15_000 });

  // The loser accepts by opening the pending game and making a move.
  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  const activeCardsB = pageB.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCardsB).toHaveCount(1, { timeout: 15_000 });
  await expect(activeCardsB).toContainText("make a move to accept", { timeout: 15_000 });
  await activeCardsB.first().click();
  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");

  // Finish the rematch game too. Its own Rematch button must still be available.
  await forfeitGame(pageB);
  await expect(pageB.locator(".status")).toContainText("You forfeited");
  await expect(pageB.getByRole("button", { name: "Rematch" })).toBeVisible();
  await pageB.getByRole("button", { name: "Rematch" }).click();
  await expect(pageB.locator(".status")).toContainText("Your turn", { timeout: 15_000 });
  await expect(
    pageB.getByRole("status").filter({ hasText: "accept by making a move" }),
  ).toBeVisible();

  await contextB.close();
});

test("Done does not answer a rematch request and a decline blocks another request", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.getByRole("button", { name: /^Game with / }).first()).toBeVisible({
    timeout: 15_000,
  });

  await forfeitGame(pageB);
  await pageB.getByRole("button", { name: "Rematch" }).click();

  // The requester enters the pending game and waits for a move from the winner.
  await expect(pageB.locator(".status")).toContainText("Your turn", { timeout: 15_000 });
  await expect(
    pageB.getByRole("status").filter({ hasText: "accept by making a move" }),
  ).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const reviewCards = pageA.locator('section[aria-labelledby="review-heading"] .card');
  await expect(reviewCards).toContainText("Rematch wanted");
  const activeCards = pageA.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCards).toHaveCount(1, { timeout: 15_000 });
  await expect(activeCards).toContainText("make a move to accept");

  await reviewCards.first().click();

  // Done only files the result; the pending request is still open.
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(reviewCards).toHaveCount(0);
  await expect(activeCards).toHaveCount(1);
  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);
  await pageA.locator(".game-log .card").first().click();
  await expect(pageA.getByRole("button", { name: "Accept rematch" })).toHaveCount(0);
  await expect(pageA.getByRole("button", { name: "Decline" })).toHaveCount(0);
  await expect(pageA.getByRole("button", { name: "Cancel rematch" })).toHaveCount(0);
  await pageA.getByRole("button", { name: "Go to active game" }).click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.getByText(/Making a move accepts/)).toBeVisible();
  await expect(pageA.getByRole("button", { name: "Decline rematch" })).toBeVisible();

  await pageA.getByRole("button", { name: "Decline rematch" }).click();
  const declineDialog = pageA.getByRole("dialog", { name: /Decline Rematch with/ });
  await expect(declineDialog).toBeVisible();
  await declineDialog.locator("#decline-duration").selectOption("60");
  await declineDialog.getByRole("button", { name: "Decline rematch" }).click();
  await expect(
    pageA.getByText(/This rematch was declined and the game was closed/),
  ).toBeVisible();
  await expect(pageA.getByRole("button", { name: /Rematch/ })).toHaveCount(0);

  // The requester's pending game is closed and the request cannot be repeated.
  await expect(
    pageB.getByText(/This rematch was declined and the game was closed/),
  ).toBeVisible({ timeout: 15_000 });
  await expect(pageB.getByRole("button", { name: /Rematch/ })).toHaveCount(0);
  await expect(pageB.getByRole("button", { name: "Decline" })).toHaveCount(0);

  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageB.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(0);
  await pageB.locator(".game-log summary").click();
  const logCardsB = pageB.locator(".game-log .card");
  await expect(logCardsB).toHaveCount(1);
  await expect(logCardsB).toContainText("Rematch declined");
  await logCardsB.first().click();
  await expect(pageB.getByText(/declined a rematch/)).toBeVisible();
  await expect(pageB.getByRole("button", { name: /Rematch/ })).toHaveCount(0);

  await contextB.close();
});

test("fresh matches can be declined and pause new matches", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCardsA = pageA.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCardsA).toHaveCount(1, { timeout: 15_000 });
  await expect(activeCardsA).toContainText("make a move to accept");
  await activeCardsA.first().click();
  await expect(pageA.getByRole("button", { name: "Accept match" })).toHaveCount(0);
  await expect(pageA.getByRole("button", { name: "Decline match" })).toBeVisible();
  await expect(pageA.getByText(/Making a move accepts the match/)).toBeVisible();

  // The new presets and custom durations are available. No pause is the default.
  await pageA.getByRole("button", { name: "Decline match" }).click();
  const dialog = pageA.getByRole("dialog", { name: /Decline Match with/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#decline-duration")).toHaveValue("0");
  await expect(dialog.locator('#decline-duration option[value="0"]')).toHaveText(
    "Just decline (no pause)",
  );
  await expect(dialog.locator('#decline-duration option[value="240"]')).toHaveText("4 hours");
  await expect(dialog.locator('#decline-duration option[value="480"]')).toHaveText("8 hours");
  await expect(dialog.locator('#decline-duration option[value="720"]')).toHaveText("12 hours");
  await expect(dialog.locator('#decline-duration option[value="custom"]')).toHaveText("Custom…");
  expect(await runAxe(pageA)).toEqual([]);

  // Cancel closes the dialog without declining, and custom values are remembered.
  await dialog.locator("#decline-duration").selectOption("custom");
  await dialog.locator("#decline-custom-value").fill("3");
  await dialog.locator("#decline-custom-unit").selectOption("hours");
  expect(await pageA.evaluate(() => localStorage.getItem("tetractoe-decline-duration"))).toBe(
    "custom:3:hours",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pageA.getByRole("button", { name: "Accept match" })).toHaveCount(0);
  await expect(pageA.getByRole("button", { name: "Decline match" })).toBeVisible();

  await pageA.getByRole("button", { name: "Decline match" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#decline-duration")).toHaveValue("custom");
  await expect(dialog.locator("#decline-custom-value")).toHaveValue("3");
  await expect(dialog.locator("#decline-custom-unit")).toHaveValue("hours");

  // Choose a one-hour pause and decline.
  await dialog.locator("#decline-duration").selectOption("60");
  await dialog.getByRole("button", { name: "Decline match" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    pageA.getByText(/This match was declined and the game was closed/),
  ).toBeVisible();
  expect(await pageA.evaluate(() => localStorage.getItem("tetractoe-decline-duration"))).toBe(
    "60",
  );

  await expect(
    pageB.getByText(/This match was declined and the game was closed/),
  ).toBeVisible({ timeout: 15_000 });

  // The inviter sees the pause but can still invite; the creator is barred.
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const pausedCard = pageA.locator(".contact-card").filter({ hasText: "Matches paused until" });
  await expect(pausedCard).toBeVisible();
  await expect(pausedCard.getByRole("button", { name: "Play", exact: true })).toBeEnabled();

  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const barredCard = pageB.locator(".contact-card").filter({ hasText: "Blocked you until" });
  await expect(barredCard).toBeVisible();
  await expect(barredCard.getByRole("button", { name: "Play", exact: true })).toBeDisabled();

  await contextB.close();
});

test("a zero-time decline applies no pause", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCardsA = pageA.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCardsA).toHaveCount(1, { timeout: 15_000 });
  await activeCardsA.first().click();

  await pageA.getByRole("button", { name: "Decline match" }).click();
  const dialog = pageA.getByRole("dialog", { name: /Decline Match with/ });
  await expect(dialog).toBeVisible();
  await dialog.locator("#decline-duration").selectOption("0");
  await expect(dialog).toContainText("can start another match immediately");
  await dialog.getByRole("button", { name: "Decline match" }).click();
  await expect(
    pageA.getByText(/This match was declined and the game was closed/),
  ).toBeVisible();
  expect(await pageA.evaluate(() => localStorage.getItem("tetractoe-decline-duration"))).toBe(
    "0",
  );

  const restrictions = await pageA.evaluate(async () => {
    return (await (await fetch("/api/restrictions")).json()) as {
      restrictions: Array<{ expiresAt: string | null }>;
    };
  });
  expect(restrictions.restrictions).toEqual([]);

  // The other player can immediately create another match.
  await expect(
    pageB.getByText(/This match was declined and the game was closed/),
  ).toBeVisible({ timeout: 15_000 });
  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const contactB = pageB.locator('section[aria-labelledby="contacts-heading"] .contact-card');
  await expect(contactB).toHaveCount(1);
  await expect(pageB.locator(".contact-card").filter({ hasText: "Blocked you" })).toHaveCount(0);
  await expect(contactB.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
  await contactB.getByRole("button", { name: "Play", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageB.getByText(/Match requested/)).toBeVisible();

  await contextB.close();
});

test("custom decline durations are applied", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCardsA = pageA.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCardsA).toHaveCount(1, { timeout: 15_000 });
  await activeCardsA.first().click();

  await pageA.getByRole("button", { name: "Decline match" }).click();
  const dialog = pageA.getByRole("dialog", { name: /Decline Match with/ });
  await expect(dialog).toBeVisible();
  await dialog.locator("#decline-duration").selectOption("custom");
  await dialog.locator("#decline-custom-value").fill("90");
  await dialog.locator("#decline-custom-unit").selectOption("minutes");
  await dialog.getByRole("button", { name: "Decline match" }).click();
  await expect(
    pageA.getByText(/This match was declined and the game was closed/),
  ).toBeVisible();
  expect(await pageA.evaluate(() => localStorage.getItem("tetractoe-decline-duration"))).toBe(
    "custom:90:minutes",
  );

  const restrictions = await pageA.evaluate(async () => {
    return (await (await fetch("/api/restrictions")).json()) as {
      restrictions: Array<{ expiresAt: string | null }>;
    };
  });
  expect(restrictions.restrictions).toHaveLength(1);
  const expiresAt = restrictions.restrictions[0].expiresAt;
  expect(expiresAt).not.toBeNull();
  const minutes = (Date.parse(expiresAt as string) - Date.now()) / 60_000;
  expect(minutes).toBeGreaterThan(88);
  expect(minutes).toBeLessThanOrEqual(90);

  await expect(
    pageB.getByText(/This match was declined and the game was closed/),
  ).toBeVisible({ timeout: 15_000 });
  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const barredCard = pageB.locator(".contact-card").filter({ hasText: "Blocked you until" });
  await expect(barredCard).toBeVisible();
  await expect(barredCard.getByRole("button", { name: "Play", exact: true })).toBeDisabled();

  await contextB.close();
});

test("an indefinite decline blocks a player until unblocked", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCardsA = pageA.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCardsA).toHaveCount(1, { timeout: 15_000 });
  await activeCardsA.first().click();

  // Choosing indefinite requires a second confirmation, and Cancel still works.
  await pageA.getByRole("button", { name: "Decline match" }).click();
  const dialog = pageA.getByRole("dialog", { name: /Decline Match with/ });
  await expect(dialog).toBeVisible();
  await dialog.locator("#decline-duration").selectOption("indefinite");
  await dialog.getByRole("button", { name: "Decline match" }).click();
  await expect(dialog.getByRole("alert")).toContainText("severe action");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pageA.getByRole("button", { name: "Accept match" })).toHaveCount(0);
  await expect(pageA.getByRole("button", { name: "Decline match" })).toBeVisible();

  // The choice is remembered, and confirming blocks permanently.
  await pageA.getByRole("button", { name: "Decline match" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#decline-duration")).toHaveValue("indefinite");
  await dialog.getByRole("button", { name: "Decline match" }).click();
  await expect(dialog.getByRole("alert")).toContainText("severe action");
  await dialog.getByRole("button", { name: "Block permanently" }).click();
  await expect(
    pageA.getByText(/This match was declined and the game was closed/),
  ).toBeVisible();

  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(0);
  await pageA.getByRole("button", { name: "Settings", exact: true }).click();
  await pageA.getByRole("button", { name: "Blocked players" }).click();
  await expect(pageA.getByRole("heading", { name: "Blocked Players" })).toBeVisible();
  const blockedSection = pageA.locator('section[aria-labelledby="blocked-heading"]');
  await expect(blockedSection.locator(".contact-card")).toHaveCount(1);

  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const blockedByPeer = pageB
    .locator(".contact-card")
    .filter({ hasText: "This player has blocked you." });
  await expect(blockedByPeer).toBeVisible();
  await expect(blockedByPeer.getByRole("button", { name: "Play", exact: true })).toBeDisabled();

  // The relay also bars the blocked player from creating a match directly.
  const blockedStatus = await pageB.evaluate(async () => {
    const list = (await (await fetch("/api/games")).json()) as {
      games: Array<{ playerA: string; playerB: string }>;
    };
    const me = (await (await fetch("/api/me")).json()) as { pubkey: string };
    const game = list.games[0];
    const peer = game.playerA === me.pubkey ? game.playerB : game.playerA;
    const response = await fetch("/api/games", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ peerPubkey: peer }),
    });
    return {
      status: response.status,
      body: (await response.json()) as { error?: string; blocked?: boolean },
    };
  });
  expect(blockedStatus.status).toBe(403);
  expect(blockedStatus.body.error).toBe("match blocked");
  expect(blockedStatus.body.blocked).toBe(true);
  expect(await runAxe(pageA)).toEqual([]);

  // Unblock restores both players.
  await blockedSection.getByRole("button", { name: "Unblock" }).click();
  await expect(blockedSection.locator(".contact-card")).toHaveCount(0);
  await expect(blockedSection).toContainText("No blocked players.");

  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const restoredCard = pageA.locator(
    'section[aria-labelledby="contacts-heading"] .contact-card',
  );
  await expect(restoredCard).toHaveCount(1);
  await expect(restoredCard.getByRole("button", { name: "Play", exact: true })).toBeEnabled();

  await pageB.reload();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const contactB = pageB.locator('section[aria-labelledby="contacts-heading"] .contact-card');
  await expect(contactB).toHaveCount(1);
  await expect(contactB.getByRole("button", { name: "Play", exact: true })).toBeEnabled();

  await contextB.close();
});

test("settings, join, and game screens have no WCAG violations", async ({ browser, page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  expect(await runAxe(page)).toEqual([]);

  await page.locator("#theme").selectOption("dark");
  expect(await runAxe(page)).toEqual([]);
  await page.locator("#theme").selectOption("sanctuary");
  expect(await runAxe(page)).toEqual([]);
  await page.locator("#theme").selectOption("contrast-dark");
  expect(await runAxe(page)).toEqual([]);
  await page.locator("#theme").selectOption("contrast-light");
  expect(await runAxe(page)).toEqual([]);

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await page.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await page.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await expect(pageB.getByRole("heading", { name: /^Join / })).toBeVisible();
  expect(await runAxe(pageB)).toEqual([]);

  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  expect(await runAxe(pageB)).toEqual([]);

  await contextB.close();
});

test("full asynchronous game reaches a winning line", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // The accepting player is player 0; the inviter is player 1.
  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  async function moveA(place: string, handoff: string) {
    await pageA.getByRole("button", { name: `${place}, empty` }).click();
    await selectAndHand(pageA, handoff);
    await expect(pageA.locator(".status")).toContainText("Waiting for");
  }

  async function moveB(place: string, handoff: string) {
    await pageB.getByRole("button", { name: "Refresh" }).click();
    await expect(pageB.locator(".status")).toContainText("Your turn");
    await pageB.getByRole("button", { name: `${place}, empty` }).click();
    await selectAndHand(pageB, handoff);
    await expect(pageB.locator(".status")).toContainText("Waiting for");
  }

  // Player 1 places the opening piece and hands a dark piece to player 0.
  await pageA.getByRole("button", { name: "Refresh" }).click();
  await expect(pageA.locator(".status")).toContainText("Your turn");
  await moveA("A2", "Dark Big Round Hollow");

  // Player 0 starts building a dark line along row 1.
  await moveB("A1", "Light Big Triangle Solid");
  await moveA("B2", "Dark Big Round Solid");
  await moveB("B1", "Dark Small Triangle Hollow");
  await moveA("C2", "Dark Big Triangle Hollow");
  await moveB("C1", "Light Big Round Solid");
  await moveA("D2", "Dark Big Triangle Solid");
  await pageB.getByRole("button", { name: "Refresh" }).click();
  await expect(pageB.locator(".status")).toContainText("Your turn");
  await pageB.getByRole("button", { name: "D1, empty" }).click();

  await expect(pageB.locator(".status")).toContainText("You win with a Dark line in column 1");
  await expect(pageB.locator(".cell.winning")).toHaveCount(4);
  for (const index of [0, 4, 8, 12]) {
    await expect(pageB.locator(`.cell.winning[data-index="${index}"]`)).toHaveCount(1);
  }
  await expect(pageB.getByRole("button", { name: "Rematch" })).toBeVisible();

  // The opponent's screen receives the winning move over the live hint.
  await expect(pageA.locator(".status")).toContainText("wins with a Dark line in column 1");
  await expect(pageA.locator(".cell.winning")).toHaveCount(4);
  await expect(pageA.getByRole("button", { name: "Done" })).toBeVisible();

  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(0);
  await expect(
    pageA.locator('section[aria-labelledby="review-heading"] .card'),
  ).toHaveCount(0);
  await pageA.locator(".game-log summary").click();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);
  await expect(pageA.locator(".game-log")).toContainText("won");

  await contextB.close();
});

test("a live update reaches the opponent without a manual refresh", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  const liveStream = pageB.waitForResponse(
    (response) => response.url().includes("/api/events") && response.status() === 200,
  );

  await openPage(pageB, inviteLink);
  await liveStream;
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.locator(".status")).toContainText("Your turn");

  await pageA.getByRole("button", { name: "A2, empty" }).click();
  await selectAndHand(pageA, "Dark Big Round Hollow");

  // The opponent's screen updates from the live hint, not the slow safety poll.
  await expect(pageB.locator(".status")).toContainText("Your turn", { timeout: 3000 });

  await contextB.close();
});

test("polling still syncs when live updates are unavailable", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  // Simulate a browser or proxy that cannot hold the live stream open.
  await pageB.route("**/api/events", (route) => route.abort());

  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.locator(".status")).toContainText("Your turn");

  await pageA.getByRole("button", { name: "A2, empty" }).click();
  await selectAndHand(pageA, "Dark Big Round Hollow");

  // Without the stream the regular short poll still brings the move in.
  await expect(pageB.locator(".status")).toContainText("Your turn", { timeout: 12000 });

  await contextB.close();
});

async function readPlayerCode(page: import("@playwright/test").Page): Promise<string> {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Show player code" }).click();
  const code = await page.locator("#player-code").inputValue();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  return code;
}

test("player code restores the identity and contacts from a reviewed closed game", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.getByRole("button", { name: "Edit display name" }).click();
  await pageA.locator("#display-name").fill("Alice");
  await pageA.locator("#display-name").press("Enter");
  await expect(pageA.locator(".identity-name strong")).toHaveText("Alice");

  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // A forfeits and files the game, leaving a closed, reviewed game on the relay.
  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await forfeitGame(pageA);
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(pageA.locator(".game-log .card")).toHaveCount(1);

  const playerCode = await readPlayerCode(pageA);
  expect(playerCode.startsWith("TTP1.")).toBe(true);

  // A fresh device restores only the identity. Contacts must come back from the
  // retained reviewed game without restoring the closed game into the log.
  const contextC = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageC = await contextC.newPage();
  await pageC.goto("/");
  await expect(pageC.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();
  await pageC.getByRole("button", { name: "Import an existing player" }).click();
  await pageC.locator("#onboarding-player-code").fill(playerCode);
  await pageC.getByRole("button", { name: "Restore player" }).click();
  const rulesHeading = pageC.getByRole("heading", { name: "Rules Overview" });
  const activeHeading = pageC.getByRole("heading", { name: "Active Games" });
  await expect(rulesHeading.or(activeHeading)).toBeVisible();
  if (await rulesHeading.isVisible()) {
    await pageC.getByRole("button", { name: "Done" }).click();
  }
  await expect(activeHeading).toBeVisible();
  await expect(pageC.locator(".identity-name strong")).toHaveText("Alice");

  await expect(
    pageC.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(1, { timeout: 15_000 });
  await expect(pageC.locator(".game-log summary")).toContainText("0 completed games");

  // The recovered pair token starts a new game without another invite.
  await pageC
    .locator(".contact-card")
    .first()
    .getByRole("button", { name: "Play", exact: true })
    .click();
  await expect(pageC.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await contextB.close();
  await contextC.close();
});

test("restoring another player code does not expose the previous contacts", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(1, { timeout: 15_000 });

  // A third player with no games provides the replacement identity.
  const contextC = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageC = await contextC.newPage();
  await openPage(pageC, "/");
  await expect(pageC.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageC.getByRole("button", { name: "Edit display name" }).click();
  await pageC.locator("#display-name").fill("Carol");
  await pageC.locator("#display-name").press("Enter");
  await expect(pageC.locator(".identity-name strong")).toHaveText("Carol");
  const carolCode = await readPlayerCode(pageC);

  await pageA.getByRole("button", { name: "Settings", exact: true }).click();
  await pageA.locator("#restore-player-code").fill(carolCode);
  pageA.once("dialog", (dialog) => void dialog.accept());
  await pageA.getByRole("button", { name: "Restore player" }).click();
  await expect(pageA.locator(".identity-name strong")).toHaveText("Carol");
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(0);

  await contextB.close();
  await contextC.close();
});

test("invite expiry selector sets the link lifetime", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  async function inviteExpiry(): Promise<number> {
    const link = await page.locator("#invite-link").inputValue();
    const join = new URL(link).searchParams.get("join");
    if (!join) {
      throw new Error("Invite link is missing its join payload");
    }
    return (JSON.parse(join) as { exp: number }).exp;
  }

  const dayMs = 24 * 60 * 60 * 1000;
  await page.locator("#invite-expiry").selectOption("1");
  await page.getByRole("button", { name: "Create invite link" }).click();
  const oneDay = await inviteExpiry();
  expect(oneDay).toBeGreaterThan(Date.now() + 0.9 * dayMs);
  expect(oneDay).toBeLessThan(Date.now() + 1.1 * dayMs);
  await expect(page.locator(".invite-box .hint")).toContainText("works for anyone who has it until");

  await page.locator("#invite-expiry").selectOption("30");
  await page.getByRole("button", { name: "Create invite link" }).click();
  const thirtyDays = await inviteExpiry();
  expect(thirtyDays).toBeGreaterThan(Date.now() + 29.9 * dayMs);
  expect(thirtyDays).toBeLessThan(Date.now() + 30.1 * dayMs);
});

test("a returning contact restores a purged pair after identity-only recovery", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  const gameId = new URL(pageB.url()).searchParams.get("game");
  expect(gameId).toBeTruthy();

  // B returns to the menu with A in contacts and the pair token cached.
  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageB.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(1, { timeout: 15_000 });

  // A restores only their identity on a fresh device.
  const playerCode = await readPlayerCode(pageA);
  const contextC = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageC = await contextC.newPage();
  await pageC.goto("/");
  await expect(pageC.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();
  await pageC.getByRole("button", { name: "Import an existing player" }).click();
  await pageC.locator("#onboarding-player-code").fill(playerCode);
  await pageC.getByRole("button", { name: "Restore player" }).click();
  const rulesHeading = pageC.getByRole("heading", { name: "Rules Overview" });
  const activeHeading = pageC.getByRole("heading", { name: "Active Games" });
  await expect(rulesHeading.or(activeHeading)).toBeVisible();
  if (await rulesHeading.isVisible()) {
    await pageC.getByRole("button", { name: "Done" }).click();
  }
  await expect(activeHeading).toBeVisible();
  await expect(
    pageC.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(0);

  // Simulate retention expiry by removing the pair's game from the relay.
  const database = new DatabaseSync(E2E_DB_PATH);
  database.exec("PRAGMA foreign_keys = ON");
  database.prepare("DELETE FROM games WHERE id = ?").run(gameId!);
  database.close();

  // The returning contact still holds a valid pair token and starts a game.
  await pageB
    .locator(".contact-card")
    .first()
    .getByRole("button", { name: "Play", exact: true })
    .click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // A's restored client picks up the new game and recovers the contact.
  await expect(
    pageC.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(1, { timeout: 20_000 });

  await contextB.close();
  await contextC.close();
});

test("player code is masked until revealed in settings", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Show player code" }).click();

  const field = page.locator("#player-code");
  await expect(field).toHaveAttribute("type", "password");
  const code = await field.inputValue();
  expect(code.startsWith("TTP1.")).toBe(true);

  await page.getByRole("button", { name: "Reveal player code" }).click();
  await expect(field).toHaveAttribute("type", "text");
  await expect(page.getByRole("button", { name: "Conceal player code" })).toBeVisible();

  await page.getByRole("button", { name: "Conceal player code" }).click();
  await expect(field).toHaveAttribute("type", "password");
});

test("onboarding offers a masked recovery code", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();

  await page.getByRole("button", { name: "Show player code" }).click();
  const field = page.locator("#onboarding-player-code-display");
  await expect(field).toHaveAttribute("type", "password");
  expect((await field.inputValue()).startsWith("TTP1.")).toBe(true);

  await page.getByRole("button", { name: "Reveal player code" }).click();
  await expect(field).toHaveAttribute("type", "text");
});

test("save to password manager falls back to a form login without the credential API", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "PasswordCredential", {
      value: undefined,
      configurable: true,
    });
    const original = HTMLFormElement.prototype.requestSubmit;
    const state = window as unknown as {
      __playerCodeForms: Array<{ username: string; password: string }>;
    };
    Object.defineProperty(state, "__playerCodeForms", {
      value: [],
      writable: true,
      configurable: true,
    });
    HTMLFormElement.prototype.requestSubmit = function (
      this: HTMLFormElement,
      ...args: Parameters<HTMLFormElement["requestSubmit"]>
    ) {
      const username = this.querySelector<HTMLInputElement>('input[name="username"]');
      const password = this.querySelector<HTMLInputElement>('input[name="password"]');
      state.__playerCodeForms.push({
        username: username?.value ?? "",
        password: password?.value ?? "",
      });
      return original.apply(this, args);
    };
  });

  await openPage(page, "/");
  await page.evaluate(() => {
    (window as unknown as { __playerCodeForms: unknown[] }).__playerCodeForms = [];
  });

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Show player code" }).click();
  await page.getByRole("button", { name: "Save to password manager" }).click();

  await expect(page.locator("#player-code-panel").getByRole("status")).toHaveText(
    /If your browser offers to save/,
  );

  const forms = await page.evaluate(
    () =>
      (window as unknown as { __playerCodeForms: Array<{ username: string; password: string }> })
        .__playerCodeForms,
  );
  expect(forms).toHaveLength(1);
  expect(forms[0].username).toMatch(/^[A-F0-9]{4}-[A-F0-9]{4}$/);
  expect(forms[0].password.startsWith("TTP1.")).toBe(true);
});
