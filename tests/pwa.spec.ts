import { expect, test } from "@playwright/test";
import { newMobilePage, openPage } from "./helpers";

test("PWA install criteria are available from the production build", async ({ browser }) => {
  const { context: context, page: page } = await newMobilePage(browser);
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
