import { describe, expect, it } from "vitest";
import {
  applyMove,
  createInitialState,
  findWinningLine,
  legalMoves,
  pieceDescription,
  rematchFirstPlayerIndex,
  validateTransition,
  winningAttributeValue,
  winningLineLocation,
  type GameState,
} from "./index";

describe("pieces", () => {
  it("has 16 unique descriptions", () => {
    const descriptions = Array.from({ length: 16 }, (_, id) => pieceDescription(id));
    expect(new Set(descriptions).size).toBe(16);
  });

  it("describes a known piece", () => {
    expect(pieceDescription(0)).toBe("Light Small Round Hollow");
    expect(pieceDescription(15)).toBe("Dark Big Triangle Solid");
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

  it("starts with the chosen first player", () => {
    const initial = createInitialState(0, 1);
    expect(initial.turn).toBe(1);

    const next = applyMove(initial, { place: null, handoff: 2 });
    expect(next.turn).toBe(0);
    expect(next.currentPiece).toBe(2);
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
    state = applyMove(state, { place: null, handoff: 2 }); // Light Big Round Hollow
    state = applyMove(state, { place: 0, handoff: 3 }); // Dark Big Round Hollow
    state = applyMove(state, { place: 1, handoff: 6 }); // Light Big Triangle Hollow
    state = applyMove(state, { place: 2, handoff: 7 }); // Dark Big Triangle Hollow
    state = applyMove(state, { place: 3, handoff: null });

    expect(state.status).toBe("won");
    expect(state.winnerLine).toEqual([0, 1, 2, 3]);
    expect(state.winnerAttribute).toBe("size");
    expect(winningAttributeValue(state)).toBe("Big");
    expect(winningLineLocation(state.winnerLine)).toBe("in row A");
  });

  it("describes rows, columns, and diagonals", () => {
    expect(winningLineLocation([0, 1, 2, 3])).toBe("in row A");
    expect(winningLineLocation([0, 4, 8, 12])).toBe("in column 1");
    expect(winningLineLocation([0, 5, 10, 15])).toBe("on a diagonal");
    expect(winningLineLocation([3, 6, 9, 12])).toBe("on a diagonal");
    expect(winningLineLocation(null)).toBeNull();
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

describe("rematch opening player", () => {
  it("gives the opening handoff to the loser of a won game", () => {
    let state = createInitialState();
    state = applyMove(state, { place: null, handoff: 2 });
    state = applyMove(state, { place: 0, handoff: 3 });
    state = applyMove(state, { place: 1, handoff: 6 });
    state = applyMove(state, { place: 2, handoff: 7 });
    state = applyMove(state, { place: 3, handoff: null });

    expect(state.status).toBe("won");
    expect(state.turn).toBe(0);
    expect(rematchFirstPlayerIndex(state)).toBe(1);
    expect(rematchFirstPlayerIndex({ ...state, turn: 1 })).toBe(0);
  });

  it("gives the opening handoff to the player who forfeited", () => {
    const initial = createInitialState();
    const forfeited = applyMove(initial, { place: null, handoff: null, forfeitBy: 1 });

    expect(rematchFirstPlayerIndex(forfeited)).toBe(1);
    expect(
      rematchFirstPlayerIndex({
        ...(initial as GameState),
        status: "forfeit",
        forfeitBy: 0,
      }),
    ).toBe(0);
  });

  it("alternates the opening handoff after a draw", () => {
    const draw: GameState = { ...createInitialState(), status: "draw" };
    expect(rematchFirstPlayerIndex(draw)).toBe(1);
    expect(rematchFirstPlayerIndex(draw, 1)).toBe(0);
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
