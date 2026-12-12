import { expect, test } from "@playwright/test";
import fs from "node:fs";
import { acceptInvite, createInvite, expectAbove, forfeitGame, newMobilePage, openPage, runAxe, selectAndHand } from "./helpers";

test("active game cards stand out from the status box in every theme", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink, {
    open: false,
  });

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  // Nothing reaches the inviter until the accepting player hands off.
  await expect(
    pageA.locator('section[aria-labelledby="games-heading"] .card'),
  ).toHaveCount(0);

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

test("back from join and accepted-invite screens returns to the main menu", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await newMobilePage(browser);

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

test("invite and asynchronous move sync across two clients", async ({ browser, page: pageA }) => {
  const errors: string[] = [];
  pageA.on("pageerror", (error) => errors.push(`A: ${error.message}`));

  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const inviteLink = await createInvite(pageA);
  expect(inviteLink).toContain("?join=");

  const { context: contextB, page: pageB } = await newMobilePage(browser);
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

test("creating a game with an existing peer reuses the open game", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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

  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await newMobilePage(browser);
  pageB.on("pageerror", (error) => errors.push(`B: ${error.message}`));
  await openPage(pageB, inviteLink);
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");
  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageB.getByRole("button", { name: "Edit display name" }).click();
  await pageB.locator("#display-name").fill("Bob");
  await pageB.locator("#display-name").press("Enter");
  await expect(pageB.locator(".identity-name strong")).toHaveText("Bob");
  // Wait for the profile update to reach the relay before pageA reloads.
  await expect(
    pageB.locator(".app-header p").filter({ hasText: /^Display name saved\.$/ }),
  ).toBeVisible();

  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCards = pageA.locator(
    'section[aria-labelledby="games-heading"] .card-list .card',
  );
  await expect(activeCards).toHaveCount(1, { timeout: 15_000 });
  await expect(activeCards.first()).toContainText("Game with Bob", { timeout: 15_000 });
  await activeCards.first().click();
  await forfeitGame(pageA);
  await pageA.getByRole("button", { name: "Done" }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  await pageA.locator(".contact-card .contact-open").first().click();
  await expect(pageA.getByRole("heading", { name: "Contact: Bob" })).toBeVisible({
    timeout: 15_000,
  });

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  await selectAndHand(pageA, "Light Small Round Hollow");
  await expect(pageA.locator(".status")).toContainText("Waiting for");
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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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

test("forfeit at any time ends the game and Done files it in the log", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

  // The accepting player handed off, so the inviter has the first turn and
  // can still forfeit before moving.
  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.locator(".status")).toContainText("Your turn");
  await expect(pageA.getByRole("button", { name: "Forfeit" })).toBeVisible();

  // Forfeiting asks for confirmation, and cancelling leaves the game active.
  await pageA.getByRole("button", { name: "Forfeit" }).click();
  const forfeitDialog = pageA.getByRole("dialog", { name: /^Forfeit Game with / });
  await expect(forfeitDialog).toBeVisible();
  await forfeitDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(forfeitDialog).toBeHidden();
  await expect(pageA.locator(".status")).toContainText("Your turn");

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);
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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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

  // The loser opens this rematch, so they get an empty board awaiting their
  // opening handoff instead of a request to wait for the opponent.
  await expect(pageB.locator(".status")).toContainText("Your turn", { timeout: 15_000 });
  await expect(pageB.locator(".status")).toContainText("opening piece");
  await expect(
    pageB.getByRole("status").filter({ hasText: "accept by making a move" }),
  ).toHaveCount(0);

  // The opponent cannot see the rematch until that handoff creates it.
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(0);

  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.locator(".status")).toContainText("Waiting for");

  // The handoff creates the game, and the opponent now has the first move.
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const activeCardsA = pageA.locator(
    'section[aria-labelledby="games-heading"] .card-list .card',
  );
  await expect(activeCardsA).toHaveCount(1, { timeout: 15_000 });
  await expect(activeCardsA).toContainText("make a move to accept");

  await contextB.close();
});

test("backing out of an unopened rematch discards it", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

  await forfeitGame(pageB);
  await pageB.getByRole("button", { name: "Rematch" }).click();
  await expect(pageB.locator(".status")).toContainText("Your turn", { timeout: 15_000 });
  await expect(pageB.locator(".status")).toContainText("opening piece");

  // No game has reached the relay, so the opponent has nothing to open.
  await openPage(pageA, "/");
  await expect(
    pageA.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(0);

  // Backing out drops the local board and restores the Rematch button.
  await pageB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageB.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(0);
  const reviewCards = pageB.locator('section[aria-labelledby="review-heading"] .card');
  await expect(reviewCards).toHaveCount(1);
  await reviewCards.first().click();
  await expect(pageB.getByRole("button", { name: "Rematch" })).toBeVisible();

  // The player can decide again and get a fresh opening board.
  await pageB.getByRole("button", { name: "Rematch" }).click();
  await expect(pageB.locator(".status")).toContainText("Your turn", { timeout: 15_000 });
  await expect(pageB.locator(".status")).toContainText("opening piece");

  await contextB.close();
});

test("Done does not answer a rematch request and a decline blocks another request", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);
  await expect(pageA.getByRole("button", { name: /^Game with / }).first()).toBeVisible({
    timeout: 15_000,
  });

  await forfeitGame(pageB);
  await expect(pageB.locator(".status")).toContainText("You forfeited");

  // The winner requests the rematch. The loser opens, so the winner waits.
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const reviewCardsA = pageA.locator('section[aria-labelledby="review-heading"] .card');
  await expect(reviewCardsA).toHaveCount(1);
  await reviewCardsA.first().click();
  await pageA.getByRole("button", { name: "Rematch" }).click();

  await expect(pageA.locator(".status")).toContainText("Waiting for", { timeout: 15_000 });
  await expect(
    pageA.getByRole("status").filter({ hasText: "accept by making a move" }),
  ).toBeVisible();

  // The opponent sees the pending game but has not answered it.
  await openPage(pageB, "/");
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const reviewCardsB = pageB.locator('section[aria-labelledby="review-heading"] .card');
  await expect(reviewCardsB).toContainText("Rematch wanted");
  const activeCardsB = pageB.locator('section[aria-labelledby="games-heading"] .card-list .card');
  await expect(activeCardsB).toHaveCount(1, { timeout: 15_000 });
  await expect(activeCardsB).toContainText("make a move to accept");

  await reviewCardsB.first().click();

  // Done only files the result; the pending request is still open.
  await pageB.getByRole("button", { name: "Done" }).click();
  await expect(pageB.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(reviewCardsB).toHaveCount(0);
  await expect(activeCardsB).toHaveCount(1);
  await pageB.locator(".game-log summary").click();
  await expect(pageB.locator(".game-log .card")).toHaveCount(1);
  await pageB.locator(".game-log .card").first().click();
  await expect(pageB.getByRole("button", { name: "Accept rematch" })).toHaveCount(0);
  await expect(pageB.getByRole("button", { name: "Decline" })).toHaveCount(0);
  await expect(pageB.getByRole("button", { name: "Cancel rematch" })).toHaveCount(0);
  await pageB.getByRole("button", { name: "Go to active game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageB.getByText(/Making a move accepts/)).toBeVisible();
  await expect(pageB.getByRole("button", { name: "Decline rematch" })).toBeVisible();

  await pageB.getByRole("button", { name: "Decline rematch" }).click();
  const declineDialog = pageB.getByRole("dialog", { name: /Decline Rematch with/ });
  await expect(declineDialog).toBeVisible();
  await declineDialog.locator("#decline-duration").selectOption("60");
  await declineDialog.getByRole("button", { name: "Decline rematch" }).click();
  await expect(
    pageB.getByText(/This rematch was declined and the game was closed/),
  ).toBeVisible();
  await expect(pageB.getByRole("button", { name: /Rematch/ })).toHaveCount(0);

  // The requester's pending game is closed and the request cannot be repeated.
  await expect(
    pageA.getByText(/This rematch was declined and the game was closed/),
  ).toBeVisible({ timeout: 15_000 });
  await expect(pageA.getByRole("button", { name: /Rematch/ })).toHaveCount(0);
  await expect(pageA.getByRole("button", { name: "Decline" })).toHaveCount(0);

  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  await expect(
    pageA.locator('section[aria-labelledby="games-heading"] .card-list .card'),
  ).toHaveCount(0);
  await pageA.locator(".game-log summary").click();
  const logCardsA = pageA.locator(".game-log .card");
  await expect(logCardsA).toHaveCount(1);
  await expect(logCardsA).toContainText("Rematch declined");
  await logCardsA.first().click();
  await expect(pageA.getByText(/declined a rematch/)).toBeVisible();
  await expect(pageA.getByRole("button", { name: /Rematch/ })).toHaveCount(0);

  await contextB.close();
});

test("fresh matches can be declined and pause new matches", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  await selectAndHand(pageB, "Light Small Round Hollow");
  await expect(pageB.getByText(/Match requested/)).toBeVisible();

  await contextB.close();
});

test("custom decline durations are applied", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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

test("core screens have no WCAG violations", async ({ browser, page }) => {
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

  await page.getByRole("button", { name: "Back", exact: true }).click();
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

  const inviteLink = await createInvite(page);

  const { context: contextB, page: pageB } = await newMobilePage(browser);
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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink, {
    open: false,
  });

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
