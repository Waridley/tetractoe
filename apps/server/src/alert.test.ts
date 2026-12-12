import { describe, expect, it } from "vitest";
import {
  AlertController,
  computeAlertProgress,
  INITIAL_ALERT_PROGRESS,
  parseAlertLevelFile,
  targetAutoLevel,
  type AlertProgress,
  type AlertSignals,
  type AlertThresholds,
} from "./alert";

const THRESHOLDS: AlertThresholds = {
  maxOpenGames: 100,
  maxOpenGamesHard: 200,
  maxPendingOneSided: 100,
  maxSseConnections: 100,
  sessionGrowthPerMinute: 2000,
  sessionGrowthTicks: 5,
  distinctAuthPubkeysPerIp: 50,
  authRateLimitPerMinute: 120,
  downgradeTicks: 10,
};

function signals(overrides: Partial<AlertSignals> = {}): AlertSignals {
  return {
    openGames: 0,
    pendingOneSided: 0,
    sseConnections: 0,
    sessionCount: 0,
    sessionGrowth: 0,
    maxDistinctAuthPubkeysPerIp: 0,
    ...overrides,
  };
}

function progress(overrides: Partial<AlertProgress> = {}): AlertProgress {
  return { ...INITIAL_ALERT_PROGRESS, ...overrides };
}

describe("automatic alert level", () => {
  it("stays at zero below the first thresholds", () => {
    expect(targetAutoLevel(signals({ openGames: 59 }), THRESHOLDS, false)).toBe(0);
    expect(targetAutoLevel(signals({ pendingOneSided: 59 }), THRESHOLDS, false)).toBe(0);
  });

  it("raises to one at 60% open or pending pressure", () => {
    expect(targetAutoLevel(signals({ openGames: 60 }), THRESHOLDS, false)).toBe(1);
    expect(targetAutoLevel(signals({ pendingOneSided: 60 }), THRESHOLDS, false)).toBe(1);
  });

  it("raises to two at 85% open, 90% SSE, sustained growth, or a Sybil burst", () => {
    expect(targetAutoLevel(signals({ openGames: 85 }), THRESHOLDS, false)).toBe(2);
    expect(targetAutoLevel(signals({ sseConnections: 90 }), THRESHOLDS, false)).toBe(2);
    expect(targetAutoLevel(signals({ openGames: 10 }), THRESHOLDS, true)).toBe(2);
    expect(
      targetAutoLevel(signals({ maxDistinctAuthPubkeysPerIp: 51 }), THRESHOLDS, false),
    ).toBe(2);
    expect(
      targetAutoLevel(signals({ maxDistinctAuthPubkeysPerIp: 50 }), THRESHOLDS, false),
    ).toBe(0);
  });

  it("escalates immediately and keeps the level while pressure holds", () => {
    const raised = computeAlertProgress(signals({ openGames: 60 }), THRESHOLDS, progress());
    expect(raised.level).toBe(1);

    const held = computeAlertProgress(
      signals({ openGames: 60 }),
      THRESHOLDS,
      progress({ level: 1, safeTicks: 4 }),
    );
    expect(held.level).toBe(1);
    expect(held.safeTicks).toBe(0);
  });

  it("steps down one level only after ten safe ticks", () => {
    const almost = computeAlertProgress(
      signals(),
      THRESHOLDS,
      progress({ level: 2, safeTicks: 8 }),
    );
    expect(almost.level).toBe(2);
    expect(almost.safeTicks).toBe(9);

    const stepped = computeAlertProgress(
      signals(),
      THRESHOLDS,
      progress({ level: 2, safeTicks: 9 }),
    );
    expect(stepped.level).toBe(1);
    expect(stepped.safeTicks).toBe(0);
  });

  it("counts sustained session growth for five ticks then resets", () => {
    let state = progress();
    for (let tick = 1; tick <= 5; tick += 1) {
      state = computeAlertProgress(
        signals({ sessionGrowth: 2001 }),
        THRESHOLDS,
        state,
      );
      expect(state.level).toBe(tick === 5 ? 2 : 0);
      expect(state.growthTicks).toBe(tick);
    }

    state = computeAlertProgress(signals({ sessionGrowth: 0 }), THRESHOLDS, state);
    expect(state.growthTicks).toBe(0);
  });
});

describe("manual alert override", () => {
  it("parses integers, auto, and malformed contents", () => {
    for (let level = 0; level <= 5; level += 1) {
      expect(parseAlertLevelFile(String(level))).toBe(level);
    }
    expect(parseAlertLevelFile(" 3 ")).toBe(3);
    expect(parseAlertLevelFile("auto")).toBeNull();
    expect(parseAlertLevelFile("AUTO")).toBeNull();
    expect(parseAlertLevelFile("")).toBeNull();
    expect(parseAlertLevelFile(null)).toBeNull();
    expect(parseAlertLevelFile("6")).toBeNull();
    expect(parseAlertLevelFile("defcon")).toBeNull();
  });

  it("pins the level from the watched file and returns to auto when removed", () => {
    let contents: string | null = "4";
    const controller = new AlertController({
      thresholds: THRESHOLDS,
      filePath: "/tmp/alert-level",
      log: { info: () => {}, warn: () => {} },
      readFile: () => contents,
    });

    controller.tick(signals());
    expect(controller.level()).toBe(4);
    expect(controller.manualLevel()).toBe(4);

    contents = null;
    controller.tick(signals());
    expect(controller.level()).toBe(0);
    expect(controller.manualLevel()).toBeNull();
  });

  it("keeps manual levels even when heuristics are calm", () => {
    const controller = new AlertController({
      thresholds: THRESHOLDS,
      filePath: "/tmp/alert-level",
      log: { info: () => {}, warn: () => {} },
      readFile: () => "5",
    });
    controller.tick(signals());
    expect(controller.level()).toBe(5);
    expect(controller.authPowRequired()).toBe(true);
  });
});

describe("alert rungs", () => {
  function controllerAt(level: string): AlertController {
    const controller = new AlertController({
      thresholds: THRESHOLDS,
      filePath: "/tmp/alert-level",
      log: { info: () => {}, warn: () => {} },
      readFile: () => level,
    });
    controller.tick(signals());
    return controller;
  }

  it("adds proof-of-work hex digits from level one", () => {
    expect(controllerAt("0").difficultyOffset("cold")).toBe(0);
    expect(controllerAt("1").difficultyOffset("cold")).toBe(3);
    expect(controllerAt("1").difficultyOffset("established")).toBe(2);
    expect(controllerAt("1").difficultyOffset("stale")).toBe(0);
  });

  it("reprices auth and push at level three", () => {
    expect(controllerAt("2").authPowRequired()).toBe(false);
    expect(controllerAt("3").authPowRequired()).toBe(true);
    expect(controllerAt("0").authRateLimit()).toBe(120);
    expect(controllerAt("3").authRateLimit()).toBe(15);
  });

  it("sheds new pairs at level four and every new row at level five", () => {
    expect(controllerAt("3").creationBlocked({ chargeInvite: true })).toBe(false);
    expect(controllerAt("4").creationBlocked({ chargeInvite: true })).toBe(true);
    expect(controllerAt("4").creationBlocked({ chargeInvite: false })).toBe(false);
    expect(controllerAt("5").creationBlocked({ chargeInvite: false })).toBe(true);
  });
});
