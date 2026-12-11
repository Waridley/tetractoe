import { describe, expect, it } from "vitest";
import {
  applyMove,
  createInitialState,
  findWinningLine,
  legalMoves,
  type GameState,
} from "@tetractoe/rules";
import {
  chooseAutomaMove,
  choosePracticeFirstPlayer,
  nextPracticeFirstPlayer,
  normalizeAutomaDifficulty,
  usesCompleteSearch,
  type AutomaDifficulty,
} from "./automa";

function stateWith(
  board: Array<number | null>,
  currentPiece: number | null,
  turn: 0 | 1,
  seq = 1,
): GameState {
  const used = new Set(board.filter((piece): piece is number => piece !== null));
  if (currentPiece !== null) {
    used.add(currentPiece);
  }

  return {
    ...createInitialState(seq),
    board,
    remaining: Array.from({ length: 16 }, (_, piece) => piece).filter(
      (piece) => !used.has(piece),
    ),
    currentPiece,
    turn,
  };
}

describe("Automa opponent", () => {
  it("takes an immediate winning placement", () => {
    const board: Array<number | null> = Array.from({ length: 16 }, () => null);
    board[0] = 2; // Light Big Round Hollow
    board[1] = 3; // Dark Big Round Hollow
    board[2] = 6; // Light Big Triangle Hollow
    const state = stateWith(board, 7, 1, 3); // Dark Big Triangle Hollow

    const move = chooseAutomaMove(state);
    expect(move).toEqual({ place: 3, handoff: null });

    const next = applyMove(state, move);
    expect(next.status).toBe("won");
    expect(next.turn).toBe(1);
    expect(next.winnerLine).toEqual([0, 1, 2, 3]);
    expect(next.winnerAttribute).toBe("size");
  });

  it("does not hand over a piece that lets the opponent win immediately", () => {
    const board: Array<number | null> = Array.from({ length: 16 }, () => null);
    // Row A has three Big pieces, with A4 empty.
    board[0] = 2; // Light Big Round Hollow
    board[1] = 3; // Dark Big Round Hollow
    board[2] = 6; // Light Big Triangle Hollow
    // Row B has three Hollow pieces, with B4 empty. The two threats require
    // different attributes, so one placement cannot break both.
    board[4] = 0; // Light Small Round Hollow
    board[5] = 5; // Dark Small Triangle Hollow
    board[6] = 7; // Dark Big Triangle Hollow

    const state = stateWith(board, 9, 1, 6); // Dark Small Round Solid
    const move = chooseAutomaMove(state);

    expect(move.place).not.toBeNull();
    expect(move.handoff).not.toBeNull();

    const next = applyMove(state, move);
    expect(next.status).toBe("active");

    // The human cannot win immediately with the piece the Automa handed over.
    const humanBoard = [...next.board];
    for (let place = 0; place < 16; place += 1) {
      if (humanBoard[place] !== null || next.currentPiece === null) {
        continue;
      }
      humanBoard[place] = next.currentPiece;
      expect(findWinningLine(humanBoard)).toBeNull();
      humanBoard[place] = null;
    }
  });

  it("returns a legal move while the game is active", () => {
    const game = applyMove(createInitialState(), { place: null, handoff: 4 });

    const move = chooseAutomaMove(game);
    const after = applyMove(game, move);
    expect(after.seq).toBe(game.seq + 1);
    expect(after.status === "active" || after.status === "won" || after.status === "draw").toBe(
      true,
    );
  });

  it("opens with a legal handoff when it starts the game", () => {
    const game = createInitialState(0, 1);
    const move = chooseAutomaMove(game);

    expect(move.place).toBeNull();
    expect(move.handoff).not.toBeNull();

    const after = applyMove(game, move);
    expect(after.turn).toBe(0);
    expect(after.currentPiece).toBe(move.handoff);
  });
});

describe("Automa difficulty", () => {
  it("normalizes stored difficulty values", () => {
    expect(normalizeAutomaDifficulty("easy")).toBe("easy");
    expect(normalizeAutomaDifficulty("balanced")).toBe("balanced");
    expect(normalizeAutomaDifficulty("hard")).toBe("hard");
    expect(normalizeAutomaDifficulty("extra-hard")).toBe("extra-hard");
    expect(normalizeAutomaDifficulty("perfect")).toBe("perfect");
    expect(normalizeAutomaDifficulty("impossible")).toBe("balanced");
    expect(normalizeAutomaDifficulty(null)).toBe("balanced");
  });

  it("takes an immediate win at every difficulty", () => {
    const board: Array<number | null> = Array.from({ length: 16 }, () => null);
    board[0] = 2;
    board[1] = 3;
    board[2] = 6;
    const state = stateWith(board, 7, 1, 3);

    for (const difficulty of [
      "easy",
      "balanced",
      "hard",
      "extra-hard",
      "perfect",
    ] as const) {
      expect(chooseAutomaMove(state, difficulty, () => 0.99)).toEqual({
        place: 3,
        handoff: null,
      });
    }
  });

  it("randomizes the opening handoff and first placement", () => {
    const opening = createInitialState(0, 1);
    const firstHandoff = chooseAutomaMove(opening, "perfect", () => 0);
    const lastHandoff = chooseAutomaMove(opening, "perfect", () => 0.99);
    expect(firstHandoff.place).toBeNull();
    expect(firstHandoff).not.toEqual(lastHandoff);

    const firstPlacement = applyMove(createInitialState(), {
      place: null,
      handoff: 4,
    });
    const firstSquare = chooseAutomaMove(firstPlacement, "perfect", () => 0);
    const lastSquare = chooseAutomaMove(firstPlacement, "perfect", () => 0.99);
    expect(firstSquare.place).not.toBeNull();
    expect(firstSquare).not.toEqual(lastSquare);
  });

  it("solves a small endgame exactly on perfect", () => {
    // This full board is a draw. Clearing the last two squares leaves the
    // Automa one move that draws and one that lets the human win.
    const board: Array<number | null> = [
      2, 0, 8, 5, 15, 14, 1, 10, 4, 6, 9, 13, 12, 11, null, null,
    ];
    const state = stateWith(board, 7, 1, 33);

    for (const difficulty of ["extra-hard", "perfect"] as const) {
      expect(chooseAutomaMove(state, difficulty)).toEqual({
        place: 14,
        handoff: 3,
      });
    }
  });

  it("switches extra hard to the complete search as the board narrows", () => {
    const opening = createInitialState(0, 1);
    expect(usesCompleteSearch(opening, "extra-hard")).toBe(false);
    expect(usesCompleteSearch(opening, "perfect")).toBe(true);

    const early = applyMove(createInitialState(), { place: null, handoff: 4 });
    expect(usesCompleteSearch(early, "extra-hard")).toBe(false);

    const board: Array<number | null> = [
      2, 0, 8, 5, 15, 14, 1, 10, 4, 6, 9, 13, 12, 11, null, null,
    ];
    expect(usesCompleteSearch(stateWith(board, 7, 1, 33), "extra-hard")).toBe(
      true,
    );
  });

  it("keeps a legal move for every difficulty", () => {
    const game = applyMove(createInitialState(), { place: null, handoff: 4 });
    const legal = legalMoves(game);

    for (const difficulty of [
      "easy",
      "balanced",
      "hard",
      "extra-hard",
    ] as const) {
      const move = chooseAutomaMove(game, difficulty, () => 0.99);
      expect(
        legal.some(
          (candidate) =>
            candidate.place === move.place && candidate.handoff === move.handoff,
        ),
      ).toBe(true);
    }
  });

  it("sometimes chooses a different legal move on easy", () => {
    const game = applyMove(createInitialState(), { place: null, handoff: 4 });
    const legal = legalMoves(game);
    const move = chooseAutomaMove(game, "easy", () => 0);

    expect(
      legal.some(
        (candidate) =>
          candidate.place === move.place && candidate.handoff === move.handoff,
      ),
    ).toBe(true);
  });

  it("keeps the balanced opponent from handing over an immediate win", () => {
    const board: Array<number | null> = Array.from({ length: 16 }, () => null);
    board[0] = 2;
    board[1] = 3;
    board[2] = 6;
    board[4] = 0;
    board[5] = 5;
    board[6] = 7;
    const state = stateWith(board, 9, 1, 6);

    for (const difficulty of [
      "balanced",
      "hard",
      "extra-hard",
    ] as AutomaDifficulty[]) {
      const move = chooseAutomaMove(state, difficulty, () => 0.99);
      const next = applyMove(state, move);
      const humanBoard = [...next.board];
      for (let place = 0; place < 16; place += 1) {
        if (humanBoard[place] !== null || next.currentPiece === null) {
          continue;
        }
        humanBoard[place] = next.currentPiece;
        expect(findWinningLine(humanBoard)).toBeNull();
        humanBoard[place] = null;
      }
    }
  });
});

describe("practice opening player", () => {
  it("chooses each player at random", () => {
    expect(choosePracticeFirstPlayer(() => 0.1)).toBe(0);
    expect(choosePracticeFirstPlayer(() => 0.9)).toBe(1);
  });

  it("lets the loser open after a win", () => {
    const humanWon: GameState = {
      ...createInitialState(13),
      status: "won",
      turn: 0,
    };
    expect(nextPracticeFirstPlayer(humanWon, 0, () => 0.1)).toBe(1);

    const automaWon: GameState = {
      ...createInitialState(13),
      status: "won",
      turn: 1,
    };
    expect(nextPracticeFirstPlayer(automaWon, 1, () => 0.9)).toBe(0);
  });

  it("lets the forfeiting player open", () => {
    const forfeited: GameState = {
      ...createInitialState(2),
      status: "forfeit",
      forfeitBy: 1,
    };
    expect(nextPracticeFirstPlayer(forfeited, 0, () => 0.1)).toBe(1);
  });

  it("alternates the opener after a draw", () => {
    const draw: GameState = { ...createInitialState(17), status: "draw" };
    expect(nextPracticeFirstPlayer(draw, 0, () => 0.1)).toBe(1);
    expect(nextPracticeFirstPlayer(draw, 1, () => 0.9)).toBe(0);
  });

  it("starts an abandoned game with a fresh random opener", () => {
    const active = createInitialState(0, 1);
    expect(nextPracticeFirstPlayer(active, 1, () => 0.1)).toBe(0);
    expect(nextPracticeFirstPlayer(active, 1, () => 0.9)).toBe(1);
  });
});
