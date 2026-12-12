import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const AXE_PATH = path.resolve("node_modules/axe-core/axe.min.js");
export const E2E_DB_PATH = path.resolve("apps/server/data/e2e.db");
export const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

/** Move a game's last-action time backward so the nudge window opens. */
export function ageGame(gameId: string, hours: number): void {
  const database = new DatabaseSync(E2E_DB_PATH);
  database.exec("PRAGMA busy_timeout = 5000");
  const updatedAt = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  database.prepare("UPDATE games SET updated_at = ? WHERE id = ?").run(updatedAt, gameId);
  database.close();
}

export async function selectAndHand(page: Page, description: string) {
  await page.getByRole("button", { name: `Select ${description}` }).click();
  await expect(page.getByRole("button", { name: `↑Send: ${description}` })).toBeVisible();
  await page.getByRole("button", { name: `↑Send: ${description}` }).click();
}

export async function forfeitGame(page: Page) {
  await page.getByRole("button", { name: "Forfeit" }).click();
  const dialog = page.getByRole("dialog", { name: /^Forfeit Game with / });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Forfeit game" }).click();
}

export async function centerOf(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) {
    throw new Error("Element is not visible");
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export async function runAxe(page: Page) {
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    const result = await (
      window as unknown as {
        axe: {
          run: (
            context: Document,
            options: object,
          ) => Promise<{
            violations: Array<{ id: string; impact: string | null; nodes: unknown[] }>;
          }>;
        };
      }
    ).axe.run(document, {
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

export async function expectAbove(upper: Locator, lower: Locator) {
  const upperBox = await upper.boundingBox();
  const lowerBox = await lower.boundingBox();
  expect(upperBox).not.toBeNull();
  expect(lowerBox).not.toBeNull();
  expect(upperBox!.y).toBeLessThan(lowerBox!.y);
}

export async function openPage(
  page: Page,
  url: string,
  options?: Parameters<Page["goto"]>[1],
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

export async function downloadPlayerBackup(page: Page) {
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

export async function openScaleDialog(page: Page) {
  await page.getByRole("button", { name: "Adjust scale" }).click();
  const dialog = page.getByRole("dialog", { name: "Interface Scale" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Open an invite link in a fresh mobile context and accept the game. */
export async function acceptInvite(
  browser: Browser,
  inviteLink: string,
  options: {
    prepare?: (context: BrowserContext) => Promise<void>;
    viewport?: { width: number; height: number };
    /** Open the game by handing over the first piece after accepting. */
    open?: boolean;
  } = {},
) {
  const context = await browser.newContext({
    viewport: options.viewport ?? MOBILE_VIEWPORT,
  });
  if (options.prepare) {
    await options.prepare(context);
  }
  const page = await context.newPage();
  await openPage(page, inviteLink);
  await page.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(page.getByRole("heading", { name: /^Game with / })).toBeVisible({
    timeout: 15_000,
  });
  if (options.open !== false) {
    await selectAndHand(page, "Light Small Round Hollow");
    // Wait for the relay to create the game and record the handoff.
    await expect(page.locator(".status")).toContainText("Waiting for");
  }
  return { context, page };
}

/** Open a fresh mobile context without navigating. */
export async function newMobilePage(browser: Browser) {
  const context = await browser.newContext({ viewport: MOBILE_VIEWPORT });
  return { context, page: await context.newPage() };
}

export async function createInvite(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Create invite link" }).click();
  return page.locator("#invite-link").inputValue();
}

/** Reveal and read the player's recovery code from settings. */
export async function readPlayerCode(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Show player code" }).click();
  const code = await page.locator("#player-code").inputValue();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  return code;
}

/**
 * The dev server does not register a service worker, so stand in for an
 * installed PWA's push registration and record browser permission requests.
 */
export async function installNotificationStubs(context: BrowserContext) {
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
        // Valid base64url lengths: 65-byte P-256 point, 16-byte auth secret.
        keys: {
          p256dh:
            "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A",
          auth: "__79_Pv6-fj39vX08_Lx8A",
        },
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
