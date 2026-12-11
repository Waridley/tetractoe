import { expect, test } from "@playwright/test";
import { centerOf, expectAbove, openPage, openScaleDialog, runAxe, selectAndHand } from "./helpers";

test("3D renderer loads on demand and renders every piece shape without errors", async ({
  page,
}) => {
  const requested: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  page.on("pageerror", (error) => errors.push(error.message));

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

  // Hold the lazy 3D chunk so the skeleton is observable without a fixed wait.
  let releaseBoard3D: () => void = () => {};
  const heldBoard3D = new Promise<void>((resolve) => {
    releaseBoard3D = resolve;
  });
  await page.route("**/Board3D-*.js", async (route) => {
    await heldBoard3D;
    await route.continue();
  });

  await page.getByLabel("3D view").check();
  await expect(page.locator(".board-skeleton")).toBeVisible();
  expect((await boardWrap.boundingBox())?.height).toBe(boardWrapBefore?.height);

  releaseBoard3D();
  await expect(page.locator(".board-3d canvas")).toBeVisible();
  expect((await boardWrap.boundingBox())?.height).toBe(boardWrapBefore?.height);

  expect(requested.some((url) => url.includes("Board3D"))).toBe(true);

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

  // Pin the random opener so the human-first path is deterministic.
  await page.evaluate(() => {
    Math.random = () => 0.25;
  });
  await automaButton.click();
  const automaHeading = page.getByRole("heading", { name: "Practice vs. Automa" });
  await expect(automaHeading).toBeVisible();
  expect(await page.evaluate(() => window.location.search)).toBe("?screen=automa");
  await expectAbove(page.getByRole("button", { name: "Back" }), automaHeading);
  await expect(page.getByRole("button", { name: "New game" })).toBeVisible();
  await expect(
    page.getByText(/You play first\. Select an opening piece to hand to the Automa\./),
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

test("practice against the Automa offers difficulty choices and remembers them", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await openPage(page, "/");
  await page.evaluate(() => {
    Math.random = () => 0.25;
  });
  await page.getByRole("button", { name: "Vs. Automa" }).click();
  await expect(page.getByRole("heading", { name: "Practice vs. Automa" })).toBeVisible();

  const difficulty = page.getByLabel("Difficulty");
  await expect(difficulty).toHaveValue("balanced");
  await expect(page.getByText("A steady opponent with a careful eye.")).toBeVisible();

  await difficulty.selectOption("easy");
  await expect(difficulty).toHaveValue("easy");
  await expect(
    page.getByText("A forgiving opponent that leaves chances open."),
  ).toBeVisible();

  await difficulty.selectOption("hard");
  await expect(difficulty).toHaveValue("hard");
  await expect(
    page.getByText("A sharp opponent that thinks further ahead."),
  ).toBeVisible();

  await difficulty.selectOption("extra-hard");
  await expect(difficulty).toHaveValue("extra-hard");
  await expect(
    page.getByText("A tougher opponent that plays perfectly once the board narrows."),
  ).toBeVisible();

  await difficulty.selectOption("perfect");
  await expect(difficulty).toHaveValue("perfect");
  await expect(page.getByText(/with no time limit/)).toBeVisible();
  await expect(page.getByText(/Early moves can take a very long time/)).toBeVisible();

  await difficulty.selectOption("hard");
  await expect(difficulty).toHaveValue("hard");
  await expect(page.getByText(/with no time limit/)).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Practice vs. Automa" })).toBeVisible();
  await expect(page.getByLabel("Difficulty")).toHaveValue("hard");
  expect(await runAxe(page)).toEqual([]);

  expect(errors).toEqual([]);
});

test("practice against the Automa can open the game", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await openPage(page, "/");
  // Pin the random opener so the Automa-first path is deterministic.
  await page.evaluate(() => {
    Math.random = () => 0.75;
  });
  await page.getByRole("button", { name: "Vs. Automa" }).click();
  await expect(page.getByRole("heading", { name: "Practice vs. Automa" })).toBeVisible();
  await expect(
    page.getByText(/The Automa plays first and hands you an opening piece\./),
  ).toBeVisible();

  await expect
    .poll(async () => (await page.locator(".status").textContent()) ?? "", {
      timeout: 15_000,
    })
    .toContain("Place the piece the Automa handed you");
  await expect(
    page.locator(".muted").filter({ hasText: "The Automa handed you" }),
  ).toBeVisible();
  await expect(page.locator(".tray .piece-button")).toHaveCount(16);
  expect(await runAxe(page)).toEqual([]);

  expect(errors).toEqual([]);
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
