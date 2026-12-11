import { expect, test } from "@playwright/test";
import { createInitialState } from "@tetractoe/rules";
import { acceptInvite, createInvite, expectAbove, forfeitGame, openPage, openScaleDialog, runAxe } from "./helpers";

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

test("interface scale accepts typed values and marks the 100% anchor", async ({ page }) => {
  await openPage(page, "/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await openScaleDialog(page);

  const valueInput = page.locator("#ui-scale-value");
  const slider = page.locator("#ui-scale");
  const label = page.locator('label[for="ui-scale"]');
  const anchor = page.locator(".scale-anchor");
  await expect(valueInput).toHaveValue("100");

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

test("cached game list and archived logs survive an unreachable relay", async ({ browser, page: pageA }) => {
  await openPage(pageA, "/");
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

  await pageA.reload();
  const gameCard = pageA.getByRole("button", { name: /^Game with / }).first();
  await expect(gameCard).toBeVisible();

  // Hold API traffic until the cached menu and game have both rendered.
  let releaseApis: () => void = () => {};
  const heldApis = new Promise<void>((resolve) => {
    releaseApis = resolve;
  });
  await pageA.route("**/api/**", async (route) => {
    await heldApis;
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

  releaseApis();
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
  // The grid swaps from the loading skeleton to the loaded values. Under
  // parallel load a single bounding-box read can land between the two
  // elements and return null, so retry until the grid has a box again.
  let gridBefore = await grid.boundingBox();
  await expect
    .poll(async () => {
      gridBefore ??= await grid.boundingBox();
      return gridBefore !== null;
    })
    .toBe(true);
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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);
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

test("screens survive back navigation, reloads, and stacked settings", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  // Browser back from practice returns to the menu.
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Offline Game" })).toBeVisible();
  expect(await page.evaluate(() => window.location.search)).toBe("?screen=practice");

  await page.goBack();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  // Reloading keeps the sub-screen open; Back still returns to the menu.
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Offline Game" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Offline Game" })).toBeVisible();
  expect(await page.evaluate(() => window.location.search)).toBe("?screen=practice");

  await page.goBack();
  await expect(page.getByRole("heading", { name: "Active Games" })).toBeVisible();

  // Settings stacks above the current screen and Back returns to it.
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
