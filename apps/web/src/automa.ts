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
const BALANCED_MAX_DEPTH = 3;
const BALANCED_NODE_BUDGET = 200_000;

export type AutomaDifficulty =
  | "easy"
  | "balanced"
  | "hard"
  | "extra-hard"
  | "perfect";

export const DEFAULT_AUTOMA_DIFFICULTY: AutomaDifficulty = "balanced";

export const AUTOMA_DIFFICULTIES: ReadonlyArray<{
  value: AutomaDifficulty;
  label: string;
  description: string;
}> = [
  {
    value: "easy",
    label: "Easy",
    description: "A forgiving opponent that leaves chances open.",
  },
  {
    value: "balanced",
    label: "Balanced",
    description: "A steady opponent with a careful eye.",
  },
  {
    value: "hard",
    label: "Hard",
    description: "A sharp opponent that thinks further ahead.",
  },
  {
    value: "extra-hard",
    label: "Extra Hard",
    description:
      "A tougher opponent that plays perfectly once the board narrows.",
  },
  {
    value: "perfect",
    label: "⚠️Perfect",
    description:
      "Plays a random opening, then searches the whole game for the best move with no time limit. Early moves can take a very long time; switching difficulty stops the search.",
  },
];

interface DifficultyProfile {
  maxDepth: number;
  nodeBudget: number;
  timeBudgetMs: number;
  randomMoveChance: number;
  complete: boolean;
  completeAtRemaining?: number;
}

const DIFFICULTY_PROFILES: Record<AutomaDifficulty, DifficultyProfile> = {
  easy: {
    maxDepth: 1,
    nodeBudget: 25_000,
    timeBudgetMs: 60,
    randomMoveChance: 0.4,
    complete: false,
  },
  balanced: {
    maxDepth: BALANCED_MAX_DEPTH,
    nodeBudget: BALANCED_NODE_BUDGET,
    timeBudgetMs: 350,
    randomMoveChance: 0,
    complete: false,
  },
  hard: {
    maxDepth: 4,
    nodeBudget: 600_000,
    timeBudgetMs: 500,
    randomMoveChance: 0,
    complete: false,
  },
  "extra-hard": {
    maxDepth: 5,
    nodeBudget: 1_200_000,
    timeBudgetMs: 700,
    randomMoveChance: 0,
    complete: false,
    // With nine or fewer moves left, the complete search is practical.
    completeAtRemaining: 9,
  },
  perfect: {
    maxDepth: 0,
    nodeBudget: Number.POSITIVE_INFINITY,
    timeBudgetMs: Number.POSITIVE_INFINITY,
    randomMoveChance: 0,
    complete: true,
  },
};

export function normalizeAutomaDifficulty(value: unknown): AutomaDifficulty {
  return value === "easy" ||
    value === "balanced" ||
    value === "hard" ||
    value === "extra-hard" ||
    value === "perfect"
    ? value
    : DEFAULT_AUTOMA_DIFFICULTY;
}

interface SearchContext {
  nodes: number;
  budget: number;
  deadline: number;
  aborted: boolean;
  ordered: boolean;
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

function pickRandomMove(moves: Move[], random: () => number): Move {
  const index = Math.min(
    moves.length - 1,
    Math.max(0, Math.floor(random() * moves.length)),
  );
  return moves[index];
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
  if (
    context.nodes > context.budget ||
    ((context.nodes & 511) === 0 && Date.now() > context.deadline)
  ) {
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

  const legal = legalMoves(state);
  if (legal.length === 0) {
    return evaluate(state);
  }

  const maximize = state.turn === AUTOMA_PLAYER;
  const moves =
    context.ordered && depth > 1
      ? orderedMoves(state, legal, maximize)
      : legal;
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

function remainingPlies(state: GameState): number {
  const empty = state.board.reduce<number>(
    (count, piece) => count + (piece === null ? 1 : 0),
    0,
  );
  return empty + (state.currentPiece === null ? 1 : 0);
}

function profileUsesCompleteSearch(
  state: GameState,
  profile: DifficultyProfile,
): boolean {
  return (
    profile.complete ||
    (profile.completeAtRemaining !== undefined &&
      remainingPlies(state) <= profile.completeAtRemaining)
  );
}

/** Whether this opponent should search to the end of the game right now. */
export function usesCompleteSearch(
  state: GameState,
  difficulty: AutomaDifficulty,
): boolean {
  const profile = DIFFICULTY_PROFILES[normalizeAutomaDifficulty(difficulty)];
  return profileUsesCompleteSearch(state, profile);
}

/**
 * Search every continuation to the end of the game. This has no depth, node,
 * or time limit, so it returns an optimal move but can run for a very long
 * time on an open board.
 */
function searchComplete(state: GameState): Move {
  const context: SearchContext = {
    nodes: 0,
    budget: Number.POSITIVE_INFINITY,
    deadline: Number.POSITIVE_INFINITY,
    aborted: false,
    ordered: true,
  };
  return searchRoot(state, remainingPlies(state), context).move;
}

export interface PerfectRootScore {
  move: Move;
  score: number;
}

/**
 * Score one root move with a complete search. The parallel search splits the
 * root moves across workers and combines these exact scores.
 */
export function scorePerfectRootMove(
  state: GameState,
  move: Move,
): PerfectRootScore {
  const next = applyMove(state, move);
  const context: SearchContext = {
    nodes: 0,
    budget: Number.POSITIVE_INFINITY,
    deadline: Number.POSITIVE_INFINITY,
    aborted: false,
    ordered: true,
  };
  return {
    move,
    score: minimax(
      next,
      remainingPlies(next),
      Number.NEGATIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      context,
    ),
  };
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
 * result from the previous completed depth is used. Lower difficulties search
 * less far and sometimes choose another legal move. The opening move is chosen
 * at random because there is no single known best opening.
 */
export function chooseAutomaMove(
  state: GameState,
  difficulty: AutomaDifficulty = DEFAULT_AUTOMA_DIFFICULTY,
  random: () => number = Math.random,
): Move {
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

  // There is no single known best opening, so open at random instead of
  // spending the search on it.
  if (state.board.every((piece) => piece === null)) {
    return pickRandomMove(moves, random);
  }

  // Always take an immediate win.
  for (const move of moves) {
    const next = applyMove(state, move);
    if (next.status === "won" && next.turn === AUTOMA_PLAYER) {
      return move;
    }
  }

  const profile = DIFFICULTY_PROFILES[normalizeAutomaDifficulty(difficulty)];
  if (profileUsesCompleteSearch(state, profile)) {
    return searchComplete(state);
  }

  if (profile.randomMoveChance > 0 && random() < profile.randomMoveChance) {
    return pickRandomMove(moves, random);
  }

  let bestMove = moves[0];
  // The opening position has a wide tree; a full extra ply would exceed the
  // node budget, so only deepen when the board has narrowed enough.
  let maxDepth = profile.maxDepth;
  while (maxDepth > 1 && moves.length ** maxDepth > profile.nodeBudget) {
    maxDepth -= 1;
  }

  // The opening handoff has few moves but a wide tree behind it, so never
  // spend the extra ply there.
  if (maxDepth > 3 && state.currentPiece === null) {
    maxDepth = 3;
  }

  const deadline = Date.now() + profile.timeBudgetMs;

  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const context: SearchContext = {
      nodes: 0,
      budget: profile.nodeBudget,
      deadline,
      aborted: false,
      ordered: false,
    };
    const result = searchRoot(state, depth, context);

    if (context.aborted) {
      break;
    }

    bestMove = result.move;
  }

  return bestMove;
}
