import { describe, expect, it } from "vitest";
import { applyMove, createInitialState, type GameState } from "@tetractoe/rules";
import {
  applyStatsInputs,
  approximateStats,
  normalizeStatsTimestamp,
  opponentStats,
  statsDigest,
  statsFromHistory,
  totalPlayerStats,
  type GameStatsInput,
  type GameStatsRecord,
  type StatsStore,
} from "./stats";

function historyForWin(): GameState[] {
  const history: GameState[] = [createInitialState()];
  let state = history[0];

  // Player 0 hands piece 0; player 1 places it and hands piece 2.
  state = applyMove(state, { place: null, handoff: 0 });
  history.push(state);
  state = applyMove(state, { place: 0, handoff: 2 });
  history.push(state);

  // Player 0 places piece 2 and hands piece 4; player 1 places it and hands 6.
  state = applyMove(state, { place: 1, handoff: 4 });
  history.push(state);
  state = applyMove(state, { place: 2, handoff: 6 });
  history.push(state);

  // Player 0 places piece 6 on A4. Pieces 0, 2, 4, and 6 are all Light.
  state = applyMove(state, { place: 3, handoff: null });
  history.push(state);
  return history;
}

function record(players: [GameStatsRecord["players"][0], GameStatsRecord["players"][1]]): GameStatsRecord {
  return {
    gameId: "game",
    peer: "peer",
    myIndex: 0,
    seq: 5,
    exact: true,
    savedAt: "2026-01-02T00:00:00.000Z",
    players,
  };
}

describe("local statistics", () => {
  it("builds exact results and move counters from a complete history", () => {
    const history = historyForWin();
    const [player0, player1] = statsFromHistory(history);

    expect(history[history.length - 1].status).toBe("won");
    expect(player0).toMatchObject({
      gamesPlayed: 1,
      completedGames: 1,
      wins: 1,
      losses: 0,
      draws: 0,
      moves: 2,
      handoffs: 2,
      openings: 1,
    });
    expect(player0.chosenPieces[0]).toBe(1);
    expect(player0.chosenPieces[4]).toBe(1);
    expect(player0.receivedPieces[2]).toBe(1);
    expect(player0.receivedPieces[6]).toBe(1);
    expect(player0.placedPieces[2]).toBe(1);
    expect(player0.placedPieces[6]).toBe(1);
    expect(player0.placedSquares[1]).toBe(1);
    expect(player0.placedSquares[3]).toBe(1);
    expect(player0.movesBySquare[1]).toBe(1);
    expect(player0.movesBySquare[3]).toBe(1);
    expect(player0.pieceSquare[2][1]).toBe(1);
    expect(player0.pieceSquare[6][3]).toBe(1);
    expect(player0.winsByAttribute.color).toBe(1);

    expect(player1).toMatchObject({
      gamesPlayed: 1,
      completedGames: 1,
      wins: 0,
      losses: 1,
      draws: 0,
      moves: 2,
      handoffs: 2,
      openings: 0,
    });
    expect(player1.chosenPieces[2]).toBe(1);
    expect(player1.chosenPieces[6]).toBe(1);
    expect(player1.receivedPieces[0]).toBe(1);
    expect(player1.receivedPieces[4]).toBe(1);
    expect(player1.placedPieces[0]).toBe(1);
    expect(player1.placedPieces[4]).toBe(1);
    expect(player1.placedSquares[0]).toBe(1);
    expect(player1.placedSquares[2]).toBe(1);
  });

  it("recovers exact results and aggregate move totals from a final state", () => {
    const final = historyForWin()[5];
    const [player0, player1] = approximateStats(final);

    expect(player0.completedGames).toBe(1);
    expect(player0.wins).toBe(1);
    expect(player1.losses).toBe(1);
    expect(player0.moves).toBe(2);
    expect(player1.moves).toBe(2);
    expect(player0.handoffs).toBe(2);
    expect(player1.handoffs).toBe(2);
    expect(player0.openings).toBe(1);
  });

  it("aggregates the player's and opponent's records separately", () => {
    const [player0, player1] = statsFromHistory(historyForWin());
    const storeRecord = record([player0, player1]);

    expect(totalPlayerStats([storeRecord])).toMatchObject({
      completedGames: 1,
      wins: 1,
      losses: 0,
      draws: 0,
    });
    expect(opponentStats([storeRecord])).toMatchObject({
      completedGames: 1,
      wins: 0,
      losses: 1,
      draws: 0,
    });
  });

  it("counts draws and forfeits as completed games", () => {    const draw = createInitialState();
    draw.board = Array.from({ length: 16 }, (_, index) => index);
    draw.remaining = [];
    draw.status = "draw";
    draw.seq = 16;

    const [drawA, drawB] = approximateStats(draw);
    expect(drawA).toMatchObject({ completedGames: 1, wins: 0, losses: 0, draws: 1 });
    expect(drawB).toMatchObject({ completedGames: 1, wins: 0, losses: 0, draws: 1 });

    const forfeit: GameState = {
      ...createInitialState(1),
      status: "forfeit",
      forfeitBy: 0,
    };
    const [forfeitA, forfeitB] = approximateStats(forfeit);
    expect(forfeitA).toMatchObject({
      completedGames: 1,
      wins: 0,
      losses: 1,
      forfeitLosses: 1,
    });
    expect(forfeitB).toMatchObject({
      completedGames: 1,
      wins: 1,
      losses: 0,
      forfeitWins: 1,
    });
  });
});

describe("statistics timestamps and digests", () => {
  it("normalizes timestamps to UTC and rejects invalid values", () => {
    expect(normalizeStatsTimestamp("2026-05-06T12:00:00Z")).toBe(
      "2026-05-06T12:00:00.000Z",
    );
    expect(normalizeStatsTimestamp("not a time")).toBe("");
    expect(normalizeStatsTimestamp(5)).toBe("");
  });

  it("computes the same digest for both players of the same games", async () => {
    const [player0, player1] = statsFromHistory(historyForWin());
    const aliceView: GameStatsRecord = {
      ...record([player0, player1]),
      peer: "bob",
      myIndex: 0,
    };
    const bobView: GameStatsRecord = {
      ...record([player0, player1]),
      peer: "alice",
      myIndex: 1,
      savedAt: "2026-01-03T00:00:00.000Z",
    };

    // Perspective fields (peer, myIndex, savedAt) do not participate.
    expect(await statsDigest([aliceView])).toBe(await statsDigest([bobView]));
    // Record order does not matter.
    expect(await statsDigest([aliceView, bobView])).toBe(
      await statsDigest([bobView, aliceView]),
    );
  });

  it("changes the digest when records drift", async () => {
    const [player0, player1] = statsFromHistory(historyForWin());
    const base = record([player0, player1]);
    const drifted: GameStatsRecord = {
      ...base,
      seq: base.seq + 1,
      exact: false,
    };

    expect(await statsDigest([base])).not.toBe(await statsDigest([drifted]));
    expect(await statsDigest([])).toBe(await statsDigest([]));
  });
});

describe("statistics ledger rules", () => {
  const SAVED_AT = "2026-05-06T12:00:00.000Z";

  function input(
    state: GameState,
    history?: GameState[],
    overrides: Partial<GameStatsInput> = {},
  ): GameStatsInput {
    return {
      gameId: "game",
      peer: "peer",
      myIndex: 0,
      state,
      history,
      savedAt: SAVED_AT,
      ...overrides,
    };
  }

  function emptyStore(): StatsStore {
    return { owner: "owner", games: {}, savedAt: "2026-01-01T00:00:00Z" };
  }

  it("backfills a missing record exactly from complete history", () => {
    const history = historyForWin();
    const store = emptyStore();

    applyStatsInputs(store, [input(history[history.length - 1], history)]);

    const [recorded] = Object.values(store.games);
    expect(recorded).toMatchObject({ seq: 5, exact: true, savedAt: SAVED_AT });
    expect(recorded.players).toEqual(statsFromHistory(history));
  });

  it("backfills a missing record approximately from a final state alone", () => {
    const store = emptyStore();
    const final = historyForWin()[5];

    applyStatsInputs(store, [input(final)]);

    const [recorded] = Object.values(store.games);
    expect(recorded).toMatchObject({ seq: 5, exact: false });
    expect(recorded.players[0]).toMatchObject({ completedGames: 1, wins: 1, moves: 2 });
  });

  it("never recomputes an existing exact record from the game list", () => {
    const history = historyForWin();
    const store = emptyStore();
    const [drifted0, drifted1] = statsFromHistory(history);
    drifted0.moves = 99;
    store.games["game"] = {
      gameId: "game",
      peer: "peer",
      myIndex: 0,
      seq: 5,
      exact: true,
      savedAt: "2026-01-02T00:00:00.000Z",
      players: [drifted0, drifted1],
    };

    applyStatsInputs(store, [input(history[history.length - 1], history)]);

    expect(store.games["game"]?.players[0].moves).toBe(99);
  });

  it("increments an existing record with only the new transitions", () => {
    const history = historyForWin();
    const store = emptyStore();

    // Count the opening and the first full move (seq 0..2), then catch up.
    applyStatsInputs(store, [input(history[2], history.slice(0, 3))]);
    applyStatsInputs(store, [input(history[5], history)]);

    const [recorded] = Object.values(store.games);
    expect(recorded).toMatchObject({ seq: 5, exact: true });
    expect(recorded.players).toEqual(statsFromHistory(history));
  });

  it("flags a record inexact when a gap cannot be counted", () => {
    const history = historyForWin();
    const store = emptyStore();
    applyStatsInputs(store, [input(history[2], history.slice(0, 3))]);
    const counted = { ...store.games["game"]! };

    applyStatsInputs(store, [input(history[5])]);

    expect(store.games["game"]).toMatchObject({ seq: counted.seq, exact: false });
    expect(store.games["game"]?.players).toEqual(counted.players);
  });

  it("upgrades an inexact record to exact at the same sequence", () => {
    const history = historyForWin();
    const store = emptyStore();
    applyStatsInputs(store, [input(history[5])]);
    expect(store.games["game"]?.exact).toBe(false);

    applyStatsInputs(store, [input(history[5], history)]);

    const [recorded] = Object.values(store.games);
    expect(recorded).toMatchObject({ seq: 5, exact: true });
    expect(recorded.players).toEqual(statsFromHistory(history));
  });

  it("ignores inputs older than the existing record", () => {
    const history = historyForWin();
    const store = emptyStore();
    applyStatsInputs(store, [input(history[5], history)]);
    const before = { ...store.games["game"]! };

    applyStatsInputs(store, [input(history[3], history.slice(0, 4))]);

    expect(store.games["game"]).toEqual(before);
  });
});
