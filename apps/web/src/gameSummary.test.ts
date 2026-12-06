import { describe, expect, it } from "vitest";
import { createInitialState } from "@tetractoe/rules";
import { compareActiveGames, compareGamesByEndedDesc, gameEndedAt } from "./gameSummary";
import type { CachedGame } from "./storage";

function game(
  id: string,
  updatedAt: string,
  closedAt: string | null,
): CachedGame {
  return {
    meta: {
      id,
      playerA: "owner",
      playerB: "peer",
      gameSalt: "salt",
      genesisHash: "genesis",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt,
      lastSeq: 3,
      lastHash: "hash",
      closedAt,
    },
    state: { ...createInitialState(1), status: "won" },
    myIndex: 0,
    peer: "peer",
    peerName: "Bob",
    fingerprint: "FP-2",
    resultAcknowledgedAt: "2026-01-06T00:00:00Z",
  };
}

describe("finished game ordering", () => {
  it("sorts by when the game ended, not by id or last update", () => {
    const early = game("z-game", "2026-01-05T12:00:00Z", "2026-01-02T12:00:00Z");
    const late = game("a-game", "2026-01-03T12:00:00Z", "2026-01-04T12:00:00Z");

    expect([early, late].sort(compareGamesByEndedDesc).map((item) => item.meta.id)).toEqual([
      "a-game",
      "z-game",
    ]);
  });

  it("falls back to the last update when no close time is stored", () => {
    const early = game("early", "2026-01-02T12:00:00Z", null);
    const late = game("late", "2026-01-04T12:00:00Z", null);

    expect([early, late].sort(compareGamesByEndedDesc).map((item) => item.meta.id)).toEqual([
      "late",
      "early",
    ]);
    expect(gameEndedAt(late)).toBe(Date.parse("2026-01-04T12:00:00Z"));
  });
});

function activeGame(
  id: string,
  updatedAt: string,
  turn: 0 | 1,
  myIndex: 0 | 1 = 0,
): CachedGame {
  return {
    meta: {
      id,
      playerA: "owner",
      playerB: "peer",
      gameSalt: "salt",
      genesisHash: "genesis",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt,
      lastSeq: 1,
      lastHash: "hash",
      closedAt: null,
    },
    state: { ...createInitialState(1), status: "active", turn },
    myIndex,
    peer: "peer",
    peerName: "Bob",
    fingerprint: "FP-2",
    resultAcknowledgedAt: null,
  };
}

describe("active game ordering", () => {
  it("puts games waiting for the local player above games waiting for the opponent", () => {
    const localOlder = activeGame("local-older", "2026-01-02T12:00:00Z", 0);
    const opponentNewer = activeGame("opponent-newer", "2026-01-05T12:00:00Z", 1);
    const localNewer = activeGame("local-newer", "2026-01-04T12:00:00Z", 0);

    expect(
      [localOlder, opponentNewer, localNewer]
        .sort(compareActiveGames)
        .map((item) => item.meta.id),
    ).toEqual(["local-newer", "local-older", "opponent-newer"]);
  });

  it("sorts by the last move time within each turn group", () => {
    const opponentOlder = activeGame("opponent-older", "2026-01-02T12:00:00Z", 1);
    const opponentNewer = activeGame("opponent-newer", "2026-01-04T12:00:00Z", 1);

    expect(
      [opponentOlder, opponentNewer]
        .sort(compareActiveGames)
        .map((item) => item.meta.id),
    ).toEqual(["opponent-newer", "opponent-older"]);
  });
});
