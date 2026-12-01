import {
  ATTRIBUTES,
  ATTRIBUTE_VALUES,
  LINES,
  PIECE_COUNT,
  applyMove,
  createInitialState,
  pieceAttribute,
  pieceAttributeValue,
  winningAttributeValue,
  type Attribute,
  type GameState,
  type Move,
} from "@tetralattice/rules";

export interface TutorialPlacement {
  place: number;
  handoff: number | null;
}

export interface TutorialGame {
  opening: Move;
  playerMoves: TutorialPlacement[];
  opponentMoves: TutorialPlacement[];
  winningLine: number[];
  winningAttribute: Attribute;
  winningValue: string;
  finalBoard: Array<number | null>;
}

const EXTRA_CELL_COUNT = 3;
const MAX_ATTEMPTS = 300;
const EXTRA_ASSIGNMENT_ATTEMPTS = 40;

function randomIndex(random: () => number, max: number): number {
  return Math.floor(random() * max);
}

function pick<T>(random: () => number, items: T[]): T {
  return items[randomIndex(random, items.length)];
}

function shuffled<T>(random: () => number, items: T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = randomIndex(random, index + 1);
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

function sharedAttribute(pieces: number[]): Attribute | null {
  for (const attribute of ATTRIBUTES) {
    const first = pieceAttribute(pieces[0], attribute);
    if (pieces.every((piece) => pieceAttribute(piece, attribute) === first)) {
      return attribute;
    }
  }
  return null;
}

function winningLines(board: Array<number | null>): number[][] {
  const lines: number[][] = [];
  for (const line of LINES) {
    const pieces = line.map((index) => board[index]);
    if (pieces.every((piece) => piece !== null)) {
      if (sharedAttribute(pieces as number[])) {
        lines.push(line);
      }
    }
  }
  return lines;
}

function sameLine(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((cell) => b.includes(cell));
}

function replayTutorialGame(game: TutorialGame): GameState | null {
  try {
    let state = applyMove(createInitialState(), game.opening);

    for (let index = 0; index < game.playerMoves.length; index += 1) {
      state = applyMove(state, game.playerMoves[index]);
      if (state.status === "won") {
        return index === game.playerMoves.length - 1 ? state : null;
      }

      const opponentMove = game.opponentMoves[index];
      if (!opponentMove) {
        return null;
      }
      state = applyMove(state, opponentMove);
      if (state.status !== "active") {
        return null;
      }
    }

    return null;
  } catch {
    return null;
  }
}

function buildBoard(
  linePieces: Map<number, number>,
  extraCells: number[],
  extraPieces: number[],
): Array<number | null> {
  const board: Array<number | null> = Array.from({ length: 16 }, () => null);
  for (const [cell, piece] of linePieces) {
    board[cell] = piece;
  }
  extraCells.forEach((cell, index) => {
    board[cell] = extraPieces[index];
  });
  return board;
}

/**
 * Build a scripted tutorial game from a random winning line. The human player
 * is the second player, so their final placement completes the line. Extra
 * pieces outside the line keep the tutorial short while ensuring no other
 * line wins in the final position.
 */
export function generateTutorialGame(random: () => number = Math.random): TutorialGame {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const line = pick(random, LINES);
    const attribute = pick(random, [...ATTRIBUTES]);
    const winningValue = ATTRIBUTE_VALUES[attribute][randomIndex(random, 2)];

    const matchingPieces = Array.from({ length: PIECE_COUNT }, (_, piece) => piece).filter(
      (piece) => pieceAttributeValue(piece, attribute) === winningValue,
    );
    const linePieces = shuffled(random, matchingPieces).slice(0, 4);
    const shuffledLine = shuffled(random, line);
    const lineAssignment = new Map<number, number>();
    shuffledLine.forEach((cell, index) => {
      lineAssignment.set(cell, linePieces[index]);
    });

    const lineCells = new Set(line);
    const outsideCells = Array.from({ length: 16 }, (_, cell) => cell).filter(
      (cell) => !lineCells.has(cell),
    );
    const extraCells = shuffled(random, outsideCells).slice(0, EXTRA_CELL_COUNT);
    const remainingPieces = Array.from({ length: PIECE_COUNT }, (_, piece) => piece).filter(
      (piece) => !linePieces.includes(piece),
    );

    let board: Array<number | null> | null = null;
    for (let extraAttempt = 0; extraAttempt < EXTRA_ASSIGNMENT_ATTEMPTS; extraAttempt += 1) {
      const extraPieces = shuffled(random, remainingPieces).slice(0, EXTRA_CELL_COUNT);
      const candidate = buildBoard(lineAssignment, extraCells, extraPieces);
      const wins = winningLines(candidate);
      if (wins.length === 1 && sameLine(wins[0], line)) {
        board = candidate;
        break;
      }
    }

    if (!board) {
      continue;
    }

    const finalCell = pick(random, line);
    const opponentWinningCell = pick(
      random,
      line.filter((cell) => cell !== finalCell),
    );
    const earlierCells = shuffled(
      random,
      [...line, ...extraCells].filter(
        (cell) => cell !== finalCell && cell !== opponentWinningCell,
      ),
    );
    // The opponent places a winning-line piece immediately before the player's
    // final move, so the last winning piece is not held in the pool for turns.
    const placements = [...earlierCells, opponentWinningCell, finalCell];

    const placedPieces = placements.map((cell) => board[cell] as number);
    const opening: Move = { place: null, handoff: placedPieces[0] };
    const playerMoves: TutorialPlacement[] = [];
    const opponentMoves: TutorialPlacement[] = [];

    for (let index = 0; index < placements.length; index += 1) {
      const move: TutorialPlacement = {
        place: placements[index],
        handoff: index + 1 < placements.length ? placedPieces[index + 1] : null,
      };
      if (index % 2 === 0) {
        playerMoves.push(move);
      } else {
        opponentMoves.push(move);
      }
    }

    const game: TutorialGame = {
      opening,
      playerMoves,
      opponentMoves,
      winningLine: line,
      winningAttribute: attribute,
      winningValue,
      finalBoard: board,
    };

    const finalState = replayTutorialGame(game);
    if (
      !finalState ||
      finalState.status !== "won" ||
      !finalState.winnerLine ||
      !sameLine(finalState.winnerLine, line)
    ) {
      continue;
    }

    return {
      ...game,
      winningLine: finalState.winnerLine,
      winningAttribute: finalState.winnerAttribute ?? attribute,
      winningValue: winningAttributeValue(finalState) ?? winningValue,
    };
  }

  throw new Error("Could not generate a tutorial game.");
}
