import { createInitialState, validateTransition, type GameState } from "@tetractoe/rules";

/**
 * A complete game is at most 32 moves long, but give imported files some
 * headroom before treating a history as malformed.
 */
export const MAX_HISTORY_STATES = 64;

export function statesEqual(a: GameState, b: GameState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Accepts only a contiguous chain of legal transitions that ends at the
 * game's current state. A history that does not start at the opening state is
 * allowed because a device may have joined an already running game; callers
 * that need every move can check `history[0].seq === 0`.
 */
export function normalizeHistory(
  history: GameState[] | undefined,
  finalState: GameState,
): GameState[] | undefined {
  if (!history || history.length === 0 || history.length > MAX_HISTORY_STATES) {
    return undefined;
  }

  if (!statesEqual(history[history.length - 1], finalState)) {
    return undefined;
  }

  for (let index = 1; index < history.length; index += 1) {
    if (!validateTransition(history[index - 1], history[index])) {
      return undefined;
    }
  }

  if (history[0].seq === 0 && !statesEqual(history[0], createInitialState())) {
    return undefined;
  }

  return history;
}

export function isCompleteHistory(
  history: GameState[] | undefined,
  finalState: GameState,
): history is GameState[] {
  const normalized = normalizeHistory(history, finalState);
  return (
    normalized !== undefined &&
    normalized[0].seq === 0 &&
    normalized[normalized.length - 1].seq === finalState.seq
  );
}

export function appendHistory(
  history: GameState[] | undefined,
  state: GameState,
): GameState[] | undefined {
  if (!history || history.length === 0) {
    return undefined;
  }

  const last = history[history.length - 1];
  if (last.seq === state.seq && statesEqual(last, state)) {
    return history;
  }
  if (last.seq + 1 !== state.seq) {
    return undefined;
  }

  return normalizeHistory([...history, state], state);
}

/**
 * Picks the best valid history for a final state. A chain that starts earlier
 * wins, then a longer chain, so a complete history is never replaced by a
 * partial one and a newer shared history can upgrade a local prefix.
 */
export function mergeHistory(
  local: GameState[] | undefined,
  incoming: GameState[] | undefined,
  finalState: GameState,
): GameState[] | undefined {
  const candidates = [normalizeHistory(local, finalState), normalizeHistory(incoming, finalState)]
    .filter((history): history is GameState[] => history !== undefined)
    .sort((a, b) => a[0].seq - b[0].seq || b.length - a.length);

  return candidates[0];
}
