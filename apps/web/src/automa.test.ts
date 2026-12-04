import { describe, expect, it } from "vitest";
import {
  applyMove,
  createInitialState,
  findWinningLine,
  type GameState,
} from "@tetractoe/rules";
import { chooseAutomaMove } from "./automa";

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
});
