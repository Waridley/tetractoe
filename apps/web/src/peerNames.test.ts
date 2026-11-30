import { describe, expect, it } from "vitest";
import { createInitialState } from "@tetralattice/rules";
import { isAutomaticName, resolvePeerNames, type GameWithRemoteName } from "./peerNames";
import type { Contact } from "./storage";

const PEER = "peer-key";

function game(
  id: string,
  updatedAt: string,
  closedAt: string | null,
  status: "active" | "won",
  remoteName: string | null,
): GameWithRemoteName {
  return {
    meta: {
      id,
      playerA: "my-key",
      playerB: PEER,
      gameSalt: "salt",
      genesisHash: "genesis",
      createdAt: updatedAt,
      updatedAt,
      lastSeq: 1,
      lastHash: "hash",
      closedAt,
    },
    state: { ...createInitialState(1), status },
    myIndex: 0,
    peer: PEER,
    peerName: remoteName ?? "Player FALLBACK",
    fingerprint: "FP-1",
    remoteName,
    resultAcknowledgedAt: null,
  };
}

describe("resolvePeerNames", () => {
  it("prefers the active game's current profile over an archived stale one", () => {
    const games = [
      game("old", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "won", "Player OLD"),
      game("current", "2026-02-01T00:00:00Z", null, "active", "Manual Name"),
    ];
    const contacts: Contact[] = [
      { pubkey: PEER, name: "Player OLD", fingerprint: "FP-1" },
    ];

    expect(resolvePeerNames(games, contacts).names.get(PEER)).toBe("Manual Name");
  });

  it("does not flip when the contact is updated between refreshes", () => {
    const games = [
      game("old", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "won", "Player OLD"),
      game("current", "2026-02-01T00:00:00Z", null, "active", "Manual Name"),
    ];

    const first = resolvePeerNames(games, [
      { pubkey: PEER, name: "Player OLD", fingerprint: "FP-1" },
    ]).names.get(PEER);
    const second = resolvePeerNames(games, [
      { pubkey: PEER, name: "Manual Name", fingerprint: "FP-1" },
    ]).names.get(PEER);

    expect(first).toBe("Manual Name");
    expect(second).toBe("Manual Name");
    expect(first).toBe(second);
  });

  it("uses the newest archived game when no game is active", () => {
    const games = [
      game("older", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "won", "Player OLD"),
      game("newer", "2026-03-01T00:00:00Z", "2026-03-02T00:00:00Z", "won", "Manual Name"),
    ];

    expect(resolvePeerNames(games, []).names.get(PEER)).toBe("Manual Name");
  });

  it("falls back to the local contact when a profile is unavailable", () => {
    const games = [
      game("archived", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "won", null),
    ];

    expect(
      resolvePeerNames(games, [{ pubkey: PEER, name: "Known Contact", fingerprint: "FP-1" }]).names.get(PEER),
    ).toBe("Known Contact");
  });

  it("uses an older manual profile when the active game has no profile", () => {
    const games = [
      game("archived", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "won", "Manual Name"),
      game("current", "2026-02-01T00:00:00Z", null, "active", null),
    ];

    expect(
      resolvePeerNames(games, [{ pubkey: PEER, name: "Player FP-1", fingerprint: "FP-1" }]).names.get(PEER),
    ).toBe("Manual Name");
  });

  it("prefers the manual contact over an automatic active profile", () => {
    const games = [
      game("current", "2026-02-01T00:00:00Z", null, "active", "Player FP-1"),
    ];

    expect(
      resolvePeerNames(games, [{ pubkey: PEER, name: "Manual Name", fingerprint: "FP-1" }]).names.get(PEER),
    ).toBe("Manual Name");
  });

  it("uses an archived manual profile over automatic active and contact names", () => {
    const games = [
      game("archived", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "won", "Manual Name"),
      game("current", "2026-02-01T00:00:00Z", null, "active", "Player FP-1"),
    ];

    expect(
      resolvePeerNames(games, [{ pubkey: PEER, name: "Player FP-1", fingerprint: "FP-1" }]).names.get(PEER),
    ).toBe("Manual Name");
  });
});

describe("isAutomaticName", () => {
  it("recognizes the two generated fallbacks", () => {
    expect(isAutomaticName("Player B590-9297", "B590-9297")).toBe(true);
    expect(isAutomaticName("Player B590", "B590-9297")).toBe(true);
    expect(isAutomaticName("Alice", "B590-9297")).toBe(false);
  });
});
