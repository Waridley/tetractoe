import { describe, expect, it } from "vitest";
import {
  applyMove,
  createInitialState,
  describeBoard,
  findWinningLine,
  legalMoves,
  pieceDescription,
  validateTransition,
} from "./index";

describe("pieces", () => {
  it("has 16 unique descriptions", () => {
    const descriptions = Array.from({ length: 16 }, (_, id) => pieceDescription(id));
    expect(new Set(descriptions).size).toBe(16);
  });

  it("describes a known piece", () => {
    expect(pieceDescription(0)).toBe("light short round hollow");
    expect(pieceDescription(15)).toBe("dark tall square solid");
  });
});

describe("opening move", () => {
  it("hands a piece to the opponent", () => {
    const initial = createInitialState();
    const next = applyMove(initial, { place: null, handoff: 2 });
    expect(next.turn).toBe(1);
    expect(next.currentPiece).toBe(2);
    expect(next.remaining).not.toContain(2);
    expect(next.seq).toBe(1);
    expect(validateTransition(initial, next)).toBe(true);
  });

  it("rejects illegal opening moves", () => {
    const initial = createInitialState();
    expect(() => applyMove(initial, { place: 0, handoff: 2 })).toThrow();
    expect(() => applyMove(initial, { place: null, handoff: null })).toThrow();
    expect(() => applyMove(initial, { place: null, handoff: 99 })).toThrow();
  });
});

describe("win detection", () => {
  it("detects four tall pieces in a row", () => {
    let state = createInitialState();
    state = applyMove(state, { place: null, handoff: 2 }); // light tall round hollow
    state = applyMove(state, { place: 0, handoff: 3 }); // dark tall round hollow
    state = applyMove(state, { place: 1, handoff: 6 }); // light tall square hollow
    state = applyMove(state, { place: 2, handoff: 7 }); // dark tall square hollow
    state = applyMove(state, { place: 3, handoff: null });

    expect(state.status).toBe("won");
    expect(state.winnerLine).toEqual([0, 1, 2, 3]);
    expect(state.winnerAttribute).toBe("height");
  });

  it("returns null for an incomplete line", () => {
    const board: Array<number | null> = Array.from({ length: 16 }, () => null);
    board[0] = 2;
    board[1] = 6;
    board[2] = 10;
    expect(findWinningLine(board)).toBeNull();
  });
});

describe("transitions", () => {
  it("rejects a state that skips a turn", () => {
    const initial = createInitialState();
    const next = applyMove(initial, { place: null, handoff: 2 });
    expect(validateTransition(initial, next)).toBe(true);
    expect(validateTransition(next, next)).toBe(false);
  });

  it("has legal moves for the opening and placement phases", () => {
    const initial = createInitialState();
    expect(legalMoves(initial)).toHaveLength(16);

    const afterOpen = applyMove(initial, { place: null, handoff: 2 });
    expect(legalMoves(afterOpen).length).toBe(16 * 15);
  });
});

describe("text description", () => {
  it("describes the board as text", () => {
    const state = createInitialState();
    const text = describeBoard(state);
    expect(text).toContain("Row A");
    expect(text).toContain("A1: empty");
    expect(text).toContain("Diagonal 1");
  });
});
