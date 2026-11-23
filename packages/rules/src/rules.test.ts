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
    expect(pieceDescription(0)).toBe("light small round hollow");
    expect(pieceDescription(15)).toBe("dark big square solid");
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
  it("detects four big pieces in a row", () => {
    let state = createInitialState();
    state = applyMove(state, { place: null, handoff: 2 }); // light big round hollow
    state = applyMove(state, { place: 0, handoff: 3 }); // dark big round hollow
    state = applyMove(state, { place: 1, handoff: 6 }); // light big square hollow
    state = applyMove(state, { place: 2, handoff: 7 }); // dark big square hollow
    state = applyMove(state, { place: 3, handoff: null });

    expect(state.status).toBe("won");
    expect(state.winnerLine).toEqual([0, 1, 2, 3]);
    expect(state.winnerAttribute).toBe("size");
  });

  it("returns null for an incomplete line", () => {
    const board: Array<number | null> = Array.from({ length: 16 }, () => null);
    board[0] = 2;
    board[1] = 6;
    board[2] = 10;
    expect(findWinningLine(board)).toBeNull();
  });
});

describe("forfeit", () => {
  it("ends the game and records who forfeited", () => {
    const initial = createInitialState();
    const next = applyMove(initial, { place: null, handoff: null, forfeitBy: 1 });

    expect(next.status).toBe("forfeit");
    expect(next.forfeitBy).toBe(1);
    expect(next.currentPiece).toBeNull();
    expect(validateTransition(initial, next)).toBe(true);
    expect(legalMoves(next)).toEqual([]);
  });

  it("rejects a forfeit that also places or hands off a piece", () => {
    const initial = createInitialState();
    expect(() =>
      applyMove(initial, { place: 0, handoff: null, forfeitBy: 0 }),
    ).toThrow();
    expect(() =>
      applyMove(initial, { place: null, handoff: 2, forfeitBy: 0 }),
    ).toThrow();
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
