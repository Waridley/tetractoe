import { describe, expect, it } from "vitest";
import {
  ATTRIBUTES,
  LINES,
  applyMove,
  createInitialState,
  pieceAttribute,
  pieceAttributeValue,
  type GameState,
} from "@tetralattice/rules";
import { generateTutorialGame, type TutorialGame } from "./tutorialGame";

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function sameCells(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((cell) => b.includes(cell));
}

function lineIsWinning(board: Array<number | null>, line: number[]): boolean {
  const pieces = line.map((cell) => board[cell]);
  if (pieces.some((piece) => piece === null)) {
    return false;
  }
  const values = pieces as number[];
  return ATTRIBUTES.some((attribute) => {
    const first = pieceAttribute(values[0], attribute);
    return values.every((piece) => pieceAttribute(piece, attribute) === first);
  });
}

function replay(game: TutorialGame): GameState {
  let state = applyMove(createInitialState(), game.opening);
  expect(state.status).toBe("active");

  for (let index = 0; index < game.playerMoves.length; index += 1) {
    state = applyMove(state, game.playerMoves[index]);

    if (state.status === "won") {
      expect(index).toBe(game.playerMoves.length - 1);
      return state;
    }

    expect(state.status).toBe("active");
    const opponentMove = game.opponentMoves[index];
    expect(opponentMove).toBeDefined();
    state = applyMove(state, opponentMove);
    expect(state.status).toBe("active");
  }

  return state;
}

describe("tutorial game generator", () => {
  it("generates valid scripted games that finish in the intended winning line", () => {
    const random = seededRandom(20261130);

    for (let gameIndex = 0; gameIndex < 100; gameIndex += 1) {
      const game = generateTutorialGame(random);

      expect(game.playerMoves).toHaveLength(4);
      expect(game.opponentMoves).toHaveLength(3);
      expect(game.opening.place).toBeNull();

      const finalPlayerMove = game.playerMoves[game.playerMoves.length - 1];
      const finalOpponentMove = game.opponentMoves[game.opponentMoves.length - 1];
      expect(finalPlayerMove.handoff).toBeNull();
      expect(game.winningLine).toContain(finalPlayerMove.place);
      expect(game.winningLine).toContain(finalOpponentMove.place);
      expect(finalOpponentMove.place).not.toBe(finalPlayerMove.place);
      expect(finalOpponentMove.handoff).toBe(game.finalBoard[finalPlayerMove.place]);

      const finalState = replay(game);
      expect(finalState.status).toBe("won");
      expect(finalState.winnerLine).not.toBeNull();
      expect(sameCells(finalState.winnerLine!, game.winningLine)).toBe(true);
      expect(finalState.board).toEqual(game.finalBoard);

      const placedPieces = game.finalBoard.filter((piece) => piece !== null);
      expect(placedPieces).toHaveLength(7);
      expect(new Set(placedPieces).size).toBe(7);

      for (const cell of game.winningLine) {
        const piece = game.finalBoard[cell];
        expect(piece).not.toBeNull();
        expect(pieceAttributeValue(piece!, game.winningAttribute)).toBe(game.winningValue);
      }

      const winningLines = LINES.filter((line) => lineIsWinning(game.finalBoard, line));
      expect(winningLines).toHaveLength(1);
      expect(sameCells(winningLines[0], game.winningLine)).toBe(true);
    }
  });
});
