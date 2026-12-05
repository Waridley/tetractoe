import { describe, expect, it } from "vitest";
import { applyMove, createInitialState, type GameState } from "@tetractoe/rules";
import {
  appendHistory,
  isCompleteHistory,
  mergeHistory,
  normalizeHistory,
} from "./history";

function openingHistory(): GameState[] {
  const history: GameState[] = [createInitialState()];
  history.push(applyMove(history[0], { place: null, handoff: 0 }));
  history.push(applyMove(history[1], { place: 0, handoff: 1 }));
  return history;
}

describe("local game history", () => {
  it("accepts a contiguous legal chain ending at the current state", () => {
    const history = openingHistory();
    expect(normalizeHistory(history, history[history.length - 1])).toEqual(history);
    expect(isCompleteHistory(history, history[history.length - 1])).toBe(true);
  });

  it("rejects a chain that skips or changes a move", () => {
    const history = openingHistory();
    const final = history[history.length - 1];
    expect(normalizeHistory([history[0], history[2]], final)).toBeUndefined();
    expect(
      normalizeHistory(
        [history[0], { ...history[1], currentPiece: 7 }, history[2]],
        final,
      ),
    ).toBeUndefined();
  });

  it("appends the next state only when it continues the same game", () => {
    const history = openingHistory();
    const next = applyMove(history[history.length - 1], { place: 1, handoff: 2 });
    expect(appendHistory(history, next)?.at(-1)).toEqual(next);

    const skipped = applyMove(next, { place: 2, handoff: 3 });
    expect(appendHistory(history, skipped)).toBeUndefined();
  });

  it("keeps the most complete valid history when merging", () => {
    const history = openingHistory();
    const final = history[history.length - 1];
    expect(mergeHistory(undefined, history, final)).toEqual(history);
    expect(mergeHistory(history.slice(1), history, final)).toEqual(history);
    expect(mergeHistory(history, history.slice(1), final)).toEqual(history);
  });
});
