export const ATTRIBUTES = ["color", "size", "shape", "fill"] as const;
export type Attribute = (typeof ATTRIBUTES)[number];

export const ATTRIBUTE_BITS: Record<Attribute, number> = {
  color: 0,
  size: 1,
  shape: 2,
  fill: 3,
};

export const ATTRIBUTE_VALUES: Record<Attribute, [string, string]> = {
  color: ["light", "dark"],
  size: ["small", "big"],
  shape: ["round", "triangle"],
  fill: ["hollow", "solid"],
};

export const PIECE_COUNT = 16;

export type Player = 0 | 1;
export type GameStatus = "active" | "won" | "draw" | "forfeit";

export interface GameState {
  board: Array<number | null>;
  remaining: number[];
  currentPiece: number | null;
  turn: Player;
  status: GameStatus;
  winnerLine: number[] | null;
  winnerAttribute: Attribute | null;
  forfeitBy: Player | null;
  seq: number;
}

export interface Move {
  place: number | null;
  handoff: number | null;
  forfeitBy?: Player | null;
}

export const LINES: number[][] = [
  [0, 1, 2, 3],
  [4, 5, 6, 7],
  [8, 9, 10, 11],
  [12, 13, 14, 15],
  [0, 4, 8, 12],
  [1, 5, 9, 13],
  [2, 6, 10, 14],
  [3, 7, 11, 15],
  [0, 5, 10, 15],
  [3, 6, 9, 12],
];

export function validatePiece(id: number): void {
  if (!Number.isInteger(id) || id < 0 || id >= PIECE_COUNT) {
    throw new Error(`Invalid piece id: ${id}`);
  }
}

export function pieceAttribute(id: number, attribute: Attribute): boolean {
  validatePiece(id);
  return ((id >> ATTRIBUTE_BITS[attribute]) & 1) === 1;
}

export function pieceAttributeValue(id: number, attribute: Attribute): string {
  return ATTRIBUTE_VALUES[attribute][pieceAttribute(id, attribute) ? 1 : 0];
}

export function pieceDescription(id: number): string {
  validatePiece(id);
  return ATTRIBUTES.map((attribute) => pieceAttributeValue(id, attribute)).join(" ");
}

export function createInitialState(seq = 0): GameState {
  return {
    board: Array.from({ length: 16 }, () => null),
    remaining: Array.from({ length: PIECE_COUNT }, (_, index) => index),
    currentPiece: null,
    turn: 0,
    status: "active",
    winnerLine: null,
    winnerAttribute: null,
    forfeitBy: null,
    seq,
  };
}

function cloneState(state: GameState): GameState {
  return {
    board: [...state.board],
    remaining: [...state.remaining],
    currentPiece: state.currentPiece,
    turn: state.turn,
    status: state.status,
    winnerLine: state.winnerLine ? [...state.winnerLine] : null,
    winnerAttribute: state.winnerAttribute,
    forfeitBy: state.forfeitBy ?? null,
    seq: state.seq,
  };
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

export function findWinningLine(board: Array<number | null>): { line: number[]; attribute: Attribute } | null {
  for (const line of LINES) {
    const pieces = line.map((index) => board[index]);
    if (pieces.every((piece) => piece !== null)) {
      const attribute = sharedAttribute(pieces as number[]);
      if (attribute) {
        return { line, attribute };
      }
    }
  }
  return null;
}

/**
 * Where the winning line sits on the board, phrased for a sentence, such as
 * "in row A", "in column 1", or "on the main diagonal".
 */
export function winningLineLocation(line: number[] | null): string | null {
  if (!line || line.length !== 4) {
    return null;
  }

  const rows = new Set(line.map((index) => Math.floor(index / 4)));
  if (rows.size === 1) {
    return `in row ${String.fromCharCode(65 + [...rows][0])}`;
  }

  const columns = new Set(line.map((index) => index % 4));
  if (columns.size === 1) {
    return `in column ${[...columns][0] + 1}`;
  }

  return line.includes(0) && line.includes(15)
    ? "on the main diagonal"
    : "on the other diagonal";
}

/**
 * The shared value of the winning line's attribute, such as "big" for a size
 * line or "dark" for a color line.
 */
export function winningAttributeValue(state: GameState): string | null {
  const line = state.winnerLine;
  const attribute = state.winnerAttribute;
  if (!line || !attribute) {
    return null;
  }
  const piece = state.board[line[0]];
  if (piece === null || piece === undefined) {
    return null;
  }
  return pieceAttributeValue(piece, attribute);
}

/**
 * The player who opens the next game after this one finishes. The loser of a
 * completed game opens the rematch so the winner does not keep the first-move
 * advantage. A draw has no loser, so the opening handoff alternates to the
 * player who did not open this game.
 */
export function rematchFirstPlayerIndex(state: GameState): Player {
  if (state.status === "forfeit") {
    return state.forfeitBy === 0 ? 0 : 1;
  }
  if (state.status === "won") {
    return state.turn === 0 ? 1 : 0;
  }
  return 1;
}

export function applyMove(state: GameState, move: Move): GameState {  if (state.status !== "active") {
    throw new Error("Game is not active");
  }

  const next = cloneState(state);
  next.seq += 1;

  if (move.forfeitBy !== undefined && move.forfeitBy !== null) {
    if (move.place !== null || move.handoff !== null) {
      throw new Error("A forfeit cannot also place or hand off a piece");
    }
    if (move.forfeitBy !== 0 && move.forfeitBy !== 1) {
      throw new Error("Invalid forfeiting player");
    }
    next.status = "forfeit";
    next.forfeitBy = move.forfeitBy;
    next.currentPiece = null;
    next.winnerLine = null;
    next.winnerAttribute = null;
    return next;
  }

  if (state.currentPiece === null) {
    if (state.seq !== 0 || state.board.some((piece) => piece !== null)) {
      throw new Error("The opening move must be the first move of an empty game");
    }
    if (move.place !== null) {
      throw new Error("The opening move only hands a piece to the opponent");
    }
    if (move.handoff === null) {
      throw new Error("The opening move must hand a piece to the opponent");
    }
    if (!state.remaining.includes(move.handoff)) {
      throw new Error("Handoff piece is not available");
    }
    next.remaining = next.remaining.filter((piece) => piece !== move.handoff);
    next.currentPiece = move.handoff;
    next.turn = 1;
    return next;
  }

  if (move.place === null) {
    throw new Error("A piece must be placed before handing off");
  }
  if (!Number.isInteger(move.place) || move.place < 0 || move.place > 15) {
    throw new Error("Invalid board square");
  }
  if (state.board[move.place] !== null) {
    throw new Error("Board square is already occupied");
  }

  next.board[move.place] = state.currentPiece;
  next.currentPiece = null;

  const winner = findWinningLine(next.board);
  if (winner) {
    next.status = "won";
    next.winnerLine = winner.line;
    next.winnerAttribute = winner.attribute;
    return next;
  }

  if (next.board.every((piece) => piece !== null)) {
    next.status = "draw";
    return next;
  }

  if (move.handoff === null) {
    throw new Error("A piece must be handed to the opponent");
  }
  if (!state.remaining.includes(move.handoff)) {
    throw new Error("Handoff piece is not available");
  }

  next.remaining = next.remaining.filter((piece) => piece !== move.handoff);
  next.currentPiece = move.handoff;
  next.turn = state.turn === 0 ? 1 : 0;
  return next;
}

export function legalMoves(state: GameState): Move[] {
  if (state.status !== "active") {
    return [];
  }

  if (state.currentPiece === null) {
    return state.remaining.map((piece) => ({ place: null, handoff: piece }));
  }

  const moves: Move[] = [];
  for (let place = 0; place < 16; place += 1) {
    if (state.board[place] !== null) {
      continue;
    }

    const boardAfterPlacement = [...state.board];
    boardAfterPlacement[place] = state.currentPiece;
    const winner = findWinningLine(boardAfterPlacement);
    const full = boardAfterPlacement.every((piece) => piece !== null);

    if (winner || full) {
      moves.push({ place, handoff: null });
      continue;
    }

    for (const handoff of state.remaining) {
      moves.push({ place, handoff });
    }
  }
  return moves;
}

function statesEqual(a: GameState, b: GameState): boolean {
  return (
    a.seq === b.seq &&
    a.turn === b.turn &&
    a.status === b.status &&
    a.currentPiece === b.currentPiece &&
    a.winnerAttribute === b.winnerAttribute &&
    (a.forfeitBy ?? null) === (b.forfeitBy ?? null) &&
    JSON.stringify(a.board) === JSON.stringify(b.board) &&
    JSON.stringify(a.remaining) === JSON.stringify(b.remaining) &&
    JSON.stringify(a.winnerLine) === JSON.stringify(b.winnerLine)
  );
}

export function validateTransition(previous: GameState, next: GameState): boolean {
  if (previous.status !== "active" || next.seq !== previous.seq + 1) {
    return false;
  }

  let move: Move;

  if (next.status === "forfeit") {
    if (next.forfeitBy === null || next.forfeitBy === undefined) {
      return false;
    }
    move = { place: null, handoff: null, forfeitBy: next.forfeitBy };
  } else if (previous.currentPiece === null) {
    if (next.currentPiece === null) {
      return false;
    }
    move = { place: null, handoff: next.currentPiece };
  } else {
    const changed = previous.board
      .map((piece, index) => (piece !== next.board[index] ? index : -1))
      .filter((index) => index >= 0);

    if (changed.length !== 1) {
      return false;
    }
    const place = changed[0];
    if (next.board[place] !== previous.currentPiece) {
      return false;
    }
    move = {
      place,
      handoff: next.status === "active" ? next.currentPiece : null,
    };
  }

  try {
    return statesEqual(applyMove(previous, move), next);
  } catch {
    return false;
  }
}

export function squareName(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index > 15) {
    throw new Error("Invalid square index");
  }
  const row = String.fromCharCode(65 + Math.floor(index / 4));
  const column = (index % 4) + 1;
  return `${row}${column}`;
}

export function describeBoard(state: GameState): string {
  const rows = [0, 1, 2, 3].map((row) => {
    const cells = [0, 1, 2, 3].map((column) => {
      const index = row * 4 + column;
      const piece = state.board[index];
      return `${squareName(index)}: ${piece === null ? "empty" : pieceDescription(piece)}`;
    });
    return `Row ${String.fromCharCode(65 + row)} — ${cells.join("; ")}`;
  });

  const diagonals = [
    [0, 5, 10, 15],
    [3, 6, 9, 12],
  ].map((line) =>
    line
      .map((index) => {
        const piece = state.board[index];
        return `${squareName(index)}: ${piece === null ? "empty" : pieceDescription(piece)}`;
      })
      .join("; "),
  );

  return [...rows, `Diagonal 1 — ${diagonals[0]}`, `Diagonal 2 — ${diagonals[1]}`].join("\n");
}
