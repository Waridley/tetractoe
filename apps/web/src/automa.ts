import {
  ATTRIBUTES,
  LINES,
  applyMove,
  findWinningLine,
  legalMoves,
  pieceAttribute,
  rematchFirstPlayerIndex,
  type GameState,
  type Move,
  type Player,
} from "@tetractoe/rules";

const AUTOMA_PLAYER = 1 as const;
const HUMAN_PLAYER = 0 as const;
const WIN_SCORE = 1_000_000;
const MAX_SEARCH_DEPTH = 3;
const NODE_BUDGET = 200_000;

interface SearchContext {
  nodes: number;
  budget: number;
  aborted: boolean;
}

function terminalScore(state: GameState, depth: number): number | null {
  if (state.status === "won") {
    return state.turn === AUTOMA_PLAYER
      ? WIN_SCORE + depth * 100
      : -WIN_SCORE - depth * 100;
  }
  if (state.status === "draw") {
    return 0;
  }
  if (state.status === "forfeit") {
    return state.forfeitBy === AUTOMA_PLAYER
      ? -WIN_SCORE - depth * 100
      : WIN_SCORE + depth * 100;
  }
  return null;
}

function canWinWithCurrentPiece(state: GameState, player: number): boolean {
  if (
    state.status !== "active" ||
    state.turn !== player ||
    state.currentPiece === null
  ) {
    return false;
  }

  for (let place = 0; place < 16; place += 1) {
    if (state.board[place] !== null) {
      continue;
    }
    const boardAfter = [...state.board];
    boardAfter[place] = state.currentPiece;
    if (findWinningLine(boardAfter)) {
      return true;
    }
  }

  return false;
}

/**
 * Static position score from the Automa's perspective. Lines that are one piece
 * away from sharing an attribute are worth more than looser two-piece lines.
 * The score is symmetric on the board because either player can complete a
 * line with the piece they are handed; whose turn it is decides who can win
 * immediately, which is handled above.
 */
function evaluate(state: GameState): number {
  const terminal = terminalScore(state, 0);
  if (terminal !== null) {
    return terminal;
  }

  if (canWinWithCurrentPiece(state, AUTOMA_PLAYER)) {
    return WIN_SCORE - 100;
  }
  if (canWinWithCurrentPiece(state, HUMAN_PLAYER)) {
    return -WIN_SCORE + 100;
  }

  let score = 0;

  for (const line of LINES) {
    const filled = line
      .map((index) => state.board[index])
      .filter((piece): piece is number => piece !== null);

    if (filled.length < 2) {
      continue;
    }

    for (const attribute of ATTRIBUTES) {
      const value = pieceAttribute(filled[0], attribute);
      if (!filled.every((piece) => pieceAttribute(piece, attribute) === value)) {
        continue;
      }

      const emptyCount = 4 - filled.length;
      const matchingRemaining = state.remaining.filter(
        (piece) => pieceAttribute(piece, attribute) === value,
      ).length;

      if (matchingRemaining < emptyCount) {
        continue;
      }

      if (emptyCount === 1) {
        score += 6;
      } else if (emptyCount === 2) {
        score += 2;
      } else {
        score += 0.5;
      }
    }
  }

  return score;
}

function orderedMoves(state: GameState, moves: Move[], maximize: boolean): Move[] {
  const ranked = moves.map((move) => {
    const next = applyMove(state, move);
    return { move, score: evaluate(next) };
  });

  ranked.sort((a, b) =>
    maximize ? b.score - a.score : a.score - b.score,
  );

  return ranked.map((entry) => entry.move);
}

function minimax(
  state: GameState,
  depth: number,
  alpha: number,
  beta: number,
  context: SearchContext,
): number {
  context.nodes += 1;
  if (context.nodes > context.budget) {
    context.aborted = true;
    return 0;
  }

  const terminal = terminalScore(state, depth);
  if (terminal !== null) {
    return terminal;
  }

  if (depth <= 0) {
    return evaluate(state);
  }

  const moves = legalMoves(state);
  if (moves.length === 0) {
    return evaluate(state);
  }

  const maximize = state.turn === AUTOMA_PLAYER;
  let best = maximize ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;

  for (const move of moves) {
    const next = applyMove(state, move);
    const score = minimax(next, depth - 1, alpha, beta, context);

    if (context.aborted) {
      return best;
    }

    if (maximize) {
      best = Math.max(best, score);
      alpha = Math.max(alpha, best);
    } else {
      best = Math.min(best, score);
      beta = Math.min(beta, best);
    }

    if (alpha >= beta) {
      break;
    }
  }

  return best;
}

interface RootResult {
  move: Move;
  score: number;
}

function searchRoot(state: GameState, depth: number, context: SearchContext): RootResult {
  const moves = orderedMoves(state, legalMoves(state), true);
  let bestMove = moves[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  let alpha = Number.NEGATIVE_INFINITY;

  for (const move of moves) {
    const next = applyMove(state, move);
    const score = minimax(next, depth - 1, alpha, Number.POSITIVE_INFINITY, context);

    if (context.aborted) {
      break;
    }

    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
    alpha = Math.max(alpha, bestScore);
  }

  return { move: bestMove, score: bestScore };
}

/** Choose who opens a fresh practice game. */
export function choosePracticeFirstPlayer(
  random: () => number = Math.random,
): Player {
  return random() < 0.5 ? HUMAN_PLAYER : AUTOMA_PLAYER;
}

/**
 * Choose who opens the next practice game. A finished game sends the loser
 * first; a draw sends the player who did not open. An abandoned game has no
 * loser, so it starts with a fresh random opener.
 */
export function nextPracticeFirstPlayer(
  state: GameState,
  openingPlayer: Player,
  random: () => number = Math.random,
): Player {
  if (state.status === "active") {
    return choosePracticeFirstPlayer(random);
  }
  return rematchFirstPlayerIndex(state, openingPlayer);
}

/**
 * Pick the Automa's next move. The Automa is player index 1. When it opens the
 * game it hands a piece over; otherwise it places the piece it was handed.
 * Search deepens while the game narrows; if the node budget runs out, the best
 * result from the previous completed depth is used.
 */
export function chooseAutomaMove(state: GameState): Move {
  if (state.status !== "active") {
    throw new Error("The game is not active");
  }
  if (state.turn !== AUTOMA_PLAYER) {
    throw new Error("It is not the Automa's turn");
  }

  const moves = legalMoves(state);
  if (moves.length === 0) {
    throw new Error("The Automa has no legal move");
  }

  // Always take an immediate win.
  for (const move of moves) {
    const next = applyMove(state, move);
    if (next.status === "won" && next.turn === AUTOMA_PLAYER) {
      return move;
    }
  }

  let bestMove = moves[0];
  // The opening position has a wide tree; a full third ply would exceed the
  // node budget, so only deepen when the board has narrowed enough.
  const maxDepth =
    moves.length * moves.length * moves.length <= NODE_BUDGET
      ? MAX_SEARCH_DEPTH
      : 2;

  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const context: SearchContext = {
      nodes: 0,
      budget: NODE_BUDGET,
      aborted: false,
    };
    const result = searchRoot(state, depth, context);

    if (context.aborted) {
      break;
    }

    bestMove = result.move;
  }

  return bestMove;
}
