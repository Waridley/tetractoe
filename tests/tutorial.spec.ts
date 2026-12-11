import { expect, test } from "@playwright/test";
import { expectAbove, openPage, runAxe } from "./helpers";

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
