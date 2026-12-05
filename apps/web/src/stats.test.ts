import { describe, expect, it } from "vitest";
import { applyMove, createInitialState, type GameState } from "@tetractoe/rules";
import {
  approximateStats,
  normalizeStatsTimestamp,
  opponentStats,
  statsDigest,
  statsFromHistory,
  totalPlayerStats,
  type GameStatsRecord,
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
