import { expect, test } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { acceptInvite, createInvite, downloadPlayerBackup, E2E_DB_PATH, forfeitGame, newMobilePage, openPage, openScaleDialog, readPlayerCode, runAxe, selectAndHand } from "./helpers";

test("first launch guides a new player through setup, rules, and the tutorial", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();

  const suggestion = page.locator("#onboarding-name");
  await expect(suggestion).toHaveValue(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
  const firstSuggestion = await suggestion.inputValue();

  // The setup screen warns that the player lives in this browser.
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
  const tutorialButton = page.getByRole("button", { name: "Play tutorial" });
  await expect(tutorialButton).toBeVisible();
  await expect(page.getByText("based on Quarto")).toBeVisible();
  expect(await runAxe(page)).toEqual([]);

  const tutorialBox = await tutorialButton.boundingBox();
  const rulesIntroBox = await page.getByText("Tetractoe is a four-in-a-line").boundingBox();
  expect(tutorialBox).not.toBeNull();
  expect(rulesIntroBox).not.toBeNull();
  expect(tutorialBox!.y).toBeLessThan(rulesIntroBox!.y);

  await tutorialButton.click();
  await expect(page.getByRole("heading", { name: "Scripted Tutorial" })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(page.locator(".identity-name strong")).toHaveText(acceptedName);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toHaveCount(0);
  await expect(page.locator(".identity-name strong")).toHaveText(acceptedName);
});

test("onboarding applies a custom display name and accessibility options", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 800 } });
  const page = await context.newPage();

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set Up Your Player" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Accessibility and Display" })).toBeVisible();
  await page.locator("#onboarding-name").fill("Alice");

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
  await expect(page.locator(".identity-name strong")).toHaveText("Alice");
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

  const { context: contextB, page: pageB } = await newMobilePage(browser);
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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await newMobilePage(browser);
  pageB.on("pageerror", (error) => errors.push(`B: ${error.message}`));
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");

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

  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  await selectAndHand(pageA, "Light Small Round Hollow");
  await expect(pageA.locator(".status")).toContainText("Waiting for");
  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  // Wait for the new active game to reach the local save before exporting it.
  await expect(
    pageA.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(1, { timeout: 15_000 });

  await pageA.getByRole("button", { name: "Settings", exact: true }).click();
  const backup = await downloadPlayerBackup(pageA);
  expect(backup.text).toContain('"version": 3');
  expect(backup.text).toContain('"games"');

  const { context: contextC, page: pageC } = await newMobilePage(browser);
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

  await expect(pageC.locator('section[aria-labelledby="games-heading"] .card')).toHaveCount(1, {
    timeout: 15_000,
  });
  await expect(pageC.locator(".game-log summary")).toContainText("1 completed game");
  await expect(pageC.locator(".game-log .card")).toHaveCount(1);

  await pageC.locator('section[aria-labelledby="games-heading"] .card').click();
  await expect(pageC.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageC.getByRole("button", { name: "A1, empty" })).toBeVisible();
  await expect(pageC.locator(".status")).toContainText("Waiting for");

  expect(errors).toEqual([]);
  await contextB.close();
  await contextC.close();
});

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

  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const { context: contextC, page: pageC } = await newMobilePage(browser);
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

  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="contacts-heading"] .contact-card'),
  ).toHaveCount(1, { timeout: 15_000 });

  // A third player with no games provides the replacement identity.
  const { context: contextC, page: pageC } = await newMobilePage(browser);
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

test("a returning contact restores a purged pair after identity-only recovery", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);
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
  const { context: contextC, page: pageC } = await newMobilePage(browser);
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
