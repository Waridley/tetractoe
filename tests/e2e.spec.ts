import { expect, test } from "@playwright/test";
import path from "node:path";

const AXE_PATH = path.resolve("node_modules/axe-core/axe.min.js");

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

test("home loads and scaling works", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your games" })).toBeVisible();

  await page.locator("summary").filter({ hasText: "Accessibility" }).click();
  await page.locator("#ui-scale").fill("3");
  await expect(page.locator('label[for="ui-scale"]')).toContainText("300%");

  expect(pageErrors).toEqual([]);
});

test("home and practice have no WCAG violations", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your games" })).toBeVisible();

  expect(await runAxe(page)).toEqual([]);

  await page.getByRole("button", { name: "Start practice game" }).click();
  expect(await runAxe(page)).toEqual([]);
});

test("local practice detects a winning line", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your games" })).toBeVisible();
  await page.getByRole("button", { name: "Start practice game" }).click();

  await page.getByRole("button", { name: "Choose light tall round hollow" }).click();
  await page.getByRole("button", { name: "A1, empty" }).click();
  await page.getByRole("button", { name: "Choose dark tall round hollow" }).click();
  await page.getByRole("button", { name: "B1, empty" }).click();
  await page.getByRole("button", { name: "Choose light tall square hollow" }).click();
  await page.getByRole("button", { name: "C1, empty" }).click();
  await page.getByRole("button", { name: "Choose dark tall square hollow" }).click();
  await page.getByRole("button", { name: "D1, empty" }).click();

  await expect(page.locator(".status")).toContainText("Player 1 wins with a height line");
});

test("invite and asynchronous move sync across two clients", async ({ browser, page: pageA }) => {
  const errors: string[] = [];
  pageA.on("pageerror", (error) => errors.push(`A: ${error.message}`));

  await pageA.goto("/");
  await expect(pageA.getByRole("heading", { name: "Your games" })).toBeVisible();
  await pageA.getByRole("button", { name: "Create invite link" }).click();
  const inviteLink = await pageA.locator("#invite-link").inputValue();
  expect(inviteLink).toContain("?join=");

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  pageB.on("pageerror", (error) => errors.push(`B: ${error.message}`));

  await pageB.goto(inviteLink);
  await expect(pageB.getByRole("heading", { name: /^Join / })).toBeVisible();
  await pageB.getByRole("button", { name: "Accept invite and start game" }).click();
  await expect(pageB.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // The accepting player is player A and opens the game.
  await pageB.getByRole("button", { name: "Choose light short round hollow" }).click();
  await expect(pageB.locator(".status")).toContainText("Waiting for");

  // The inviter reloads and opens the game.
  await pageA.reload();
  await expect(pageA.getByRole("heading", { name: "Your games" })).toBeVisible();
  const gameButton = pageA.getByRole("button", { name: /^Game with / }).first();
  await expect(gameButton).toBeVisible();
  await gameButton.click();
  await expect(pageA.getByRole("heading", { name: /^Game with / })).toBeVisible();

  // Inviter places the handed piece and hands one back.
  await pageA.getByRole("button", { name: "A1, empty" }).click();
  await pageA.getByRole("button", { name: /^Choose / }).first().click();
  await expect(pageA.locator(".status")).toContainText("Waiting for");

  // Acceptor refreshes and should now see their turn.
  await pageB.getByRole("button", { name: "Refresh" }).click();
  await expect(pageB.locator(".status")).toContainText("Your turn");

  expect(errors).toEqual([]);
  await contextB.close();
});
