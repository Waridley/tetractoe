import { ATTRIBUTES, PIECE_COUNT, type Attribute, type GameState } from "@tetractoe/rules";
import { canonicalJson, sha256Base64 } from "@tetractoe/crypto";
import { loadStatsStore, saveStatsStore } from "./storage";

export interface PlayerStats {
  /** Games seen for this player, including games still in progress. */
  gamesPlayed: number;
  completedGames: number;
  wins: number;
  losses: number;
  draws: number;
  forfeitWins: number;
  forfeitLosses: number;
  /** Pieces placed by this player. */
  moves: number;
  /** Pieces this player chose and handed to the opponent. */
  handoffs: number;
  /** Games where this player made the opening handoff. */
  openings: number;
  /** Times this player chose/handed each piece. */
  chosenPieces: number[];
  /** Times each piece was handed to this player. */
  receivedPieces: number[];
  /** Times this player placed each piece. */
  placedPieces: number[];
  /** Times this player placed a piece in each square. */
  placedSquares: number[];
  /** Times this player made a placement move in each square. */
  movesBySquare: number[];
  /** Times this player placed each piece in each square. */
  pieceSquare: number[][];
  winsByAttribute: Record<Attribute, number>;
}

export interface GameStatsRecord {
  gameId: string;
  peer: string;
  myIndex: 0 | 1;
  seq: number;
  /** True when the record was built from the complete move history. */
  exact: boolean;
  /**
   * When this record's data was last recomputed, normalized to UTC. Sourced
   * from the relay-recorded game activity time where available, so it is
   * network-validated rather than taken from the local clock.
   */
  savedAt: string;
  /** Stats for the two player indices, from each player's perspective. */
  players: [PlayerStats, PlayerStats];
}

export interface StatsStore {
  owner: string;
  games: Record<string, GameStatsRecord>;
  savedAt: string;
}

export interface GameStatsInput {
  gameId: string;
  peer: string;
  myIndex: 0 | 1;
  state: GameState;
  history?: GameState[];
  /** Relay-recorded game activity time; the network-validated write time. */
  savedAt: string;
}

/** Maps cached games to the statistics writer's input without repeating fields. */
export function statsInputsForCachedGames(
  games: readonly {
    meta: { id: string; updatedAt: string };
    peer: string;
    myIndex: 0 | 1;
    state: GameState;
    history?: GameState[];
  }[],
): GameStatsInput[] {
  return games.map((game) => ({
    gameId: game.meta.id,
    peer: game.peer,
    myIndex: game.myIndex,
    state: game.state,
    ...(game.history ? { history: game.history } : {}),
    savedAt: game.meta.updatedAt,
  }));
}

function zeroPieces(): number[] {
  return Array.from({ length: PIECE_COUNT }, () => 0);
}

function zeroSquares(): number[] {
  return Array.from({ length: 16 }, () => 0);
}

export function emptyPlayerStats(): PlayerStats {
  return {
    gamesPlayed: 0,
    completedGames: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    forfeitWins: 0,
    forfeitLosses: 0,
    moves: 0,
    handoffs: 0,
    openings: 0,
    chosenPieces: zeroPieces(),
    receivedPieces: zeroPieces(),
    placedPieces: zeroPieces(),
    placedSquares: zeroSquares(),
    movesBySquare: zeroSquares(),
    pieceSquare: Array.from({ length: PIECE_COUNT }, zeroPieces),
    winsByAttribute: {
      color: 0,
      size: 0,
      shape: 0,
      fill: 0,
    },
  };
}

function addInto(target: PlayerStats, source: PlayerStats): void {
  target.gamesPlayed += source.gamesPlayed;
  target.completedGames += source.completedGames;
  target.wins += source.wins;
  target.losses += source.losses;
  target.draws += source.draws;
  target.forfeitWins += source.forfeitWins;
  target.forfeitLosses += source.forfeitLosses;
  target.moves += source.moves;
  target.handoffs += source.handoffs;
  target.openings += source.openings;

  for (let index = 0; index < PIECE_COUNT; index += 1) {
    target.chosenPieces[index] += source.chosenPieces[index];
    target.receivedPieces[index] += source.receivedPieces[index];
    target.placedPieces[index] += source.placedPieces[index];
  }
  for (let index = 0; index < 16; index += 1) {
    target.placedSquares[index] += source.placedSquares[index];
    target.movesBySquare[index] += source.movesBySquare[index];
  }
  for (let piece = 0; piece < PIECE_COUNT; piece += 1) {
    for (let square = 0; square < 16; square += 1) {
      target.pieceSquare[piece][square] += source.pieceSquare[piece][square];
    }
  }
  for (const attribute of ATTRIBUTES) {
    target.winsByAttribute[attribute] += source.winsByAttribute[attribute];
  }
}

export function totalPlayerStats(records: GameStatsRecord[]): PlayerStats {
  const total = emptyPlayerStats();
  for (const record of records) {
    addInto(total, record.players[record.myIndex]);
  }
  return total;
}

export function opponentStats(records: GameStatsRecord[]): PlayerStats {
  const total = emptyPlayerStats();
  for (const record of records) {
    addInto(total, record.players[record.myIndex === 0 ? 1 : 0]);
  }
  return total;
}

export function recordsForPeer(store: StatsStore, peer: string): GameStatsRecord[] {
  return Object.values(store.games).filter((record) => record.peer === peer);
}

function otherPlayer(index: 0 | 1): 0 | 1 {
  return index === 0 ? 1 : 0;
}

function changedSquare(previous: GameState, next: GameState): number {
  for (let index = 0; index < 16; index += 1) {
    if (previous.board[index] !== next.board[index]) {
      return index;
    }
  }
  return -1;
}

function recordResult(players: [PlayerStats, PlayerStats], state: GameState): void {
  players[0].completedGames += 1;
  players[1].completedGames += 1;

  if (state.status === "won") {
    const winner = state.turn;
    const loser = otherPlayer(winner);
    players[winner].wins += 1;
    players[loser].losses += 1;
    if (state.winnerAttribute) {
      players[winner].winsByAttribute[state.winnerAttribute] += 1;
    }
    return;
  }

  if (state.status === "draw") {
    players[0].draws += 1;
    players[1].draws += 1;
    return;
  }

  if (state.status === "forfeit" && state.forfeitBy !== null) {
    const loser = state.forfeitBy;
    const winner = otherPlayer(loser);
    players[winner].wins += 1;
    players[winner].forfeitWins += 1;
    players[loser].losses += 1;
    players[loser].forfeitLosses += 1;
  }
}

function recordTransition(
  players: [PlayerStats, PlayerStats],
  previous: GameState,
  next: GameState,
): void {
  if (next.status === "forfeit") {
    recordResult(players, next);
    return;
  }

  const mover = previous.turn;
  const opponent = otherPlayer(mover);

  if (previous.currentPiece === null) {
    const piece = next.currentPiece;
    if (piece !== null) {
      players[mover].handoffs += 1;
      players[mover].openings += 1;
      players[mover].chosenPieces[piece] += 1;
      players[opponent].receivedPieces[piece] += 1;
    }
    return;
  }

  const square = changedSquare(previous, next);
  const piece = previous.currentPiece;
  if (square >= 0 && piece !== null) {
    players[mover].moves += 1;
    players[mover].placedPieces[piece] += 1;
    players[mover].placedSquares[square] += 1;
    players[mover].movesBySquare[square] += 1;
    players[mover].pieceSquare[piece][square] += 1;
  }

  if (next.status === "active" && next.currentPiece !== null) {
    players[mover].handoffs += 1;
    players[mover].chosenPieces[next.currentPiece] += 1;
    players[opponent].receivedPieces[next.currentPiece] += 1;
  }

  if (next.status !== "active") {
    recordResult(players, next);
  }
}

export function statsFromHistory(history: GameState[]): [PlayerStats, PlayerStats] {
  const players: [PlayerStats, PlayerStats] = [emptyPlayerStats(), emptyPlayerStats()];
  players[0].gamesPlayed += 1;
  players[1].gamesPlayed += 1;

  for (let index = 1; index < history.length; index += 1) {
    recordTransition(players, history[index - 1], history[index]);
  }
  return players;
}

/**
 * Recover as much as a final state allows when the move history is not
 * available, for example an old game that was only cached as its last state.
 * Results are exact; move and handoff totals are recoverable from the sequence
 * number and board occupancy. Which player placed which piece cannot be
 * recovered from a final state alone, so piece-specific counters stay zero.
 */
export function approximateStats(state: GameState): [PlayerStats, PlayerStats] {
  const players: [PlayerStats, PlayerStats] = [emptyPlayerStats(), emptyPlayerStats()];
  players[0].gamesPlayed += 1;
  players[1].gamesPlayed += 1;

  const placements = state.board.filter((piece) => piece !== null).length;
  // Every handed piece leaves `remaining`; a final winning/drawing placement
  // adds no further handoff. This recovers the handoff count exactly.
  const handoffs = Math.max(0, PIECE_COUNT - state.remaining.length);

  players[0].moves += Math.floor(placements / 2);
  players[1].moves += Math.ceil(placements / 2);
  players[0].handoffs += Math.ceil(handoffs / 2);
  players[1].handoffs += Math.floor(handoffs / 2);
  if (handoffs > 0) {
    players[0].openings += 1;
  }

  if (state.status !== "active") {
    recordResult(players, state);
  }
  return players;
}

/**
 * Normalizes a timestamp to a UTC ISO string so timestamps from different
 * sources compare reliably. Invalid values become the empty string, which
 * sorts oldest.
 */
export function normalizeStatsTimestamp(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : "";
}

let statsUpdate: Promise<void> = Promise.resolve();

async function withStatsLock<T>(operation: () => Promise<T>): Promise<T> {
  const previous = statsUpdate;
  let release!: () => void;
  statsUpdate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
}

function historyIsComplete(history: GameState[] | undefined, state: GameState): boolean {
  return (
    history !== undefined &&
    history.length > 0 &&
    history[0].seq === 0 &&
    history[history.length - 1].seq === state.seq
  );
}

/**
 * True when the history is a complete chain that can bridge a record from
 * `fromSeq` to `toSeq`, so only the missing transitions need to be counted.
 */
function historyCoversRange(
  history: GameState[] | undefined,
  fromSeq: number,
  toSeq: number,
): boolean {
  return (
    history !== undefined &&
    history.length === toSeq + 1 &&
    history[0].seq === 0 &&
    history[fromSeq]?.seq === fromSeq &&
    history[toSeq]?.seq === toSeq
  );
}

function clonePlayerStats(player: PlayerStats): PlayerStats {
  return {
    ...player,
    chosenPieces: [...player.chosenPieces],
    receivedPieces: [...player.receivedPieces],
    placedPieces: [...player.placedPieces],
    placedSquares: [...player.placedSquares],
    movesBySquare: [...player.movesBySquare],
    pieceSquare: player.pieceSquare.map((row) => [...row]),
    winsByAttribute: { ...player.winsByAttribute },
  };
}

function clonePlayers(players: [PlayerStats, PlayerStats]): [PlayerStats, PlayerStats] {
  return [clonePlayerStats(players[0]), clonePlayerStats(players[1])];
}

/**
 * Merges game states into the stats store without reading or writing storage.
 *
 * Statistics are a ledger that increments as games are played, not a value
 * recomputed from the game list:
 *
 * - A game without a record is counted once, from its complete move history
 *   when available or approximately from its current state otherwise. This is
 *   only needed for games played before statistics counting existed, games
 *   restored without history, and imports without records.
 * - An existing record is only advanced by the transitions it has not counted
 *   yet. A gap that cannot be bridged from the supplied history keeps its
 *   counters but is flagged inexact so peer-digest repair can rebuild it.
 * - An existing exact record is never recomputed, so repairing, deleting, or
 *   re-sharing games cannot change counted results.
 */
export function applyStatsInputs(store: StatsStore, inputs: GameStatsInput[]): boolean {
  let changed = false;

  for (const input of inputs) {
    const existing = store.games[input.gameId];
    const savedAt = normalizeStatsTimestamp(input.savedAt);

    if (!existing) {
      const complete = historyIsComplete(input.history, input.state);
      store.games[input.gameId] = {
        gameId: input.gameId,
        peer: input.peer,
        myIndex: input.myIndex,
        seq: input.state.seq,
        exact: complete,
        savedAt,
        players: complete
          ? statsFromHistory(input.history as GameState[])
          : approximateStats(input.state),
      };
      changed = true;
      continue;
    }

    if (input.state.seq < existing.seq) {
      continue;
    }

    if (input.state.seq === existing.seq) {
      if (!existing.exact && historyIsComplete(input.history, input.state)) {
        store.games[input.gameId] = {
          ...existing,
          peer: input.peer,
          myIndex: input.myIndex,
          seq: input.state.seq,
          exact: true,
          savedAt,
          players: statsFromHistory(input.history as GameState[]),
        };
        changed = true;
      } else if (savedAt > existing.savedAt) {
        // Keep the network-validated write time current without recomputing an
        // exact record. This lets later history imports compare freshness
        // correctly even when the local record predates the latest activity.
        store.games[input.gameId] = { ...existing, savedAt };
        changed = true;
      }
      continue;
    }

    if (historyCoversRange(input.history, existing.seq, input.state.seq)) {
      const history = input.history as GameState[];
      const players = clonePlayers(existing.players);
      for (let seq = existing.seq + 1; seq <= input.state.seq; seq += 1) {
        recordTransition(players, history[seq - 1], history[seq]);
      }
      store.games[input.gameId] = {
        ...existing,
        peer: input.peer,
        myIndex: input.myIndex,
        seq: input.state.seq,
        savedAt,
        players,
      };
      changed = true;
    } else if (existing.exact || existing.savedAt !== savedAt) {
      store.games[input.gameId] = { ...existing, exact: false, savedAt };
      changed = true;
    }
  }

  return changed;
}

/**
 * Records one or more games in the persistent stats store. See
 * {@link applyStatsInputs} for the merge rules.
 */
export async function recordGames(
  owner: string,
  inputs: GameStatsInput[],
): Promise<StatsStore> {
  return withStatsLock(async () => {
    const store = await loadStatsStore(owner);
    const changed = applyStatsInputs(store, inputs);

    if (changed) {
      await saveStatsStore(owner, store);
    }
    return store;
  });
}

export async function loadPlayerStats(owner: string): Promise<StatsStore> {
  return loadStatsStore(owner);
}

/**
 * A short checksum over one peer's records. Only perspective-independent
 * fields participate, so both players compute the same digest for the same
 * shared games and a mismatch means one side's records drifted.
 */
export async function statsDigest(records: GameStatsRecord[]): Promise<string> {
  const normalized = records
    .map((record) => ({
      gameId: record.gameId,
      seq: record.seq,
      exact: record.exact,
      players: record.players,
    }))
    .sort((a, b) => (a.gameId < b.gameId ? -1 : a.gameId > b.gameId ? 1 : 0));
  return sha256Base64(canonicalJson(normalized));
}

export async function peerStatsDigest(owner: string, peer: string): Promise<string> {
  const store = await loadStatsStore(owner);
  return statsDigest(recordsForPeer(store, peer));
}

