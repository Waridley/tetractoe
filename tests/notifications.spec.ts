import { expect, test } from "@playwright/test";
import { acceptInvite, ageGame, createInvite, installNotificationStubs, newMobilePage, openPage, runAxe, selectAndHand } from "./helpers";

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
        keys: {
          // 65-byte P-256 point and 16-byte auth secret, base64url encoded.
          p256dh:
            "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A",
          auth: "__79_Pv6-fj39vX08_Lx8A",
        },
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

test("first remote move offers notifications and enables them", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink, {
    prepare: installNotificationStubs,
  });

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(
    browser,
    inviteLink,
    { prepare: installNotificationStubs },
  );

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(
    browser,
    inviteLink,
    { prepare: installNotificationStubs },
  );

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
  await expect(nudgeButton.locator(".nudge-icon")).toBeVisible();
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

test("main menu offers a nudge on the waiting game card", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(
    browser,
    inviteLink,
    { prepare: installNotificationStubs },
  );

  await selectAndHand(pageB, "Light Small Round Hollow");
  const prompt = pageB.getByRole("dialog", { name: "Enable Notifications?" });
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "Enable notifications" }).click();
  await expect(prompt).toHaveCount(0);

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

  await pageA.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pageA.getByRole("heading", { name: "Active Games" })).toBeVisible();

  const cardNudge = pageA
    .locator(".game-card-actions")
    .getByRole("button", { name: /^Nudge / });
  await expect(cardNudge).toBeVisible();
  await expect(cardNudge.locator(".nudge-icon")).toBeVisible();
  await cardNudge.click();
  await expect(
    pageA
      .locator(".game-card-actions .notice")
      .filter({ hasText: "Nudge sent" }),
  ).toBeVisible();
  await expect(cardNudge).toHaveCount(0);

  // Opening the game after nudging from the menu does not offer a duplicate.
  await pageA.getByRole("button", { name: /^Game with / }).first().click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();
  await expect(pageA.locator(".status")).toContainText("Waiting for");
  await expect(pageA.getByRole("button", { name: /^Nudge / })).toHaveCount(0);

  await contextB.close();
});

test("a nudge opt-out hides the opponent's nudge button", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(
    browser,
    inviteLink,
    { prepare: installNotificationStubs },
  );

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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await acceptInvite(browser, inviteLink);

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

test("a live update reaches the opponent without a manual refresh", async ({
  browser,
  page: pageA,
}) => {
  await openPage(pageA, "/");
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await newMobilePage(browser);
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
  const inviteLink = await createInvite(pageA);

  const { context: contextB, page: pageB } = await newMobilePage(browser);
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

  // Without the stream the regular poll still brings the move in. If the
  // browser closes the stream instead of retrying, the client backs off to a
  // one-minute poll, so allow the full backoff window.
  await expect(pageB.locator(".status")).toContainText("Your turn", { timeout: 65_000 });

  await contextB.close();
});
