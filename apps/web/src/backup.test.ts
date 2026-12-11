import { describe, expect, it } from "vitest";
import { applyMove, createInitialState, type GameState } from "@tetractoe/rules";
import { backupFileName, createBackupPayload, parseBackup } from "./backup";
import type { CachedGame, StoredIdentity } from "./storage";

const IDENTITY: StoredIdentity = {
  publicKeyId: "owner",
  publicJwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
  privateJwk: { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" },
  fingerprint: "FP-1",
  displayName: "Alice",
  createdAt: "2026-01-01T00:00:00Z",
};

function history(): GameState[] {
  const states = [createInitialState()];
  states.push(applyMove(states[0], { place: null, handoff: 0 }));
  states.push(applyMove(states[1], { place: 0, handoff: 1 }));
  return states;
}

function game(id: string, status: "active" | "won", closedAt: string | null): CachedGame {
  return {
    meta: {
      id,
      playerA: "owner",
      playerB: "peer",
      gameSalt: "salt",
      genesisHash: "genesis",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-02T00:00:00Z",
      lastSeq: 1,
      lastHash: "hash",
      closedAt,
    },
    state: { ...createInitialState(1), status },
    myIndex: 0,
    peer: "peer",
    peerName: "Bob",
    fingerprint: "FP-2",
    resultAcknowledgedAt: null,
  };
}

describe("identity backup", () => {
  it("names backup files with the display name and export date", () => {
    expect(backupFileName("Alice", new Date("2026-05-06T12:00:00Z"))).toBe(
      "tetractoe-backup-Alice-2026-05-06.json",
    );
  });

  it("sanitizes unsafe characters in the display name", () => {
    expect(backupFileName('  Alice / Bob: "test"  ', new Date("2026-05-06T12:00:00Z"))).toBe(
      "tetractoe-backup-Alice-Bob-test-2026-05-06.json",
    );
    expect(backupFileName("   ", new Date("2026-05-06T12:00:00Z"))).toBe(
      "tetractoe-backup-2026-05-06.json",
    );
  });

  it("carries contacts and only archived local games", () => {
    const payload = createBackupPayload(
      IDENTITY,
      [{ pubkey: "peer", name: "Bob", fingerprint: "FP-2" }],
      [game("active", "active", null), game("archived", "won", "2026-02-01T00:00:00Z")],
    );

    expect(payload.version).toBe(3);
    expect(payload.contacts).toHaveLength(1);
    expect(payload.games?.map((item) => item.meta.id)).toEqual(["archived"]);
  });

  it("carries and restores the local move history", () => {
    const states = history();
    const archived = game("archived", "active", "2026-02-01T00:00:00Z");
    archived.meta.lastSeq = states[states.length - 1].seq;
    archived.state = states[states.length - 1];
    archived.history = states;

    const payload = createBackupPayload(IDENTITY, [], [archived]);
    const parsed = parseBackup(JSON.stringify(payload));

    expect(parsed.games[0]?.history?.map((state) => state.seq)).toEqual([0, 1, 2]);
    expect(parsed.games[0]?.state).toEqual(states[states.length - 1]);
  });

  it("drops a history that does not match the final state", () => {
    const states = history();
    const archived = game("archived", "active", "2026-02-01T00:00:00Z");
    archived.state = states[states.length - 1];
    archived.history = [states[0], states[1], createInitialState(2)];

    const payload = createBackupPayload(IDENTITY, [], [archived]);
    const parsed = parseBackup(JSON.stringify(payload));

    expect(parsed.games[0]?.history).toBeUndefined();
    expect(parsed.games[0]?.state).toEqual(states[states.length - 1]);
  });

  it("accepts version 1 backups without device data", () => {
    const parsed = parseBackup(
      JSON.stringify({
        version: 1,
        publicKeyId: IDENTITY.publicKeyId,
        publicJwk: IDENTITY.publicJwk,
        privateJwk: IDENTITY.privateJwk,
        displayName: IDENTITY.displayName,
      }),
    );

    expect(parsed.displayName).toBe("Alice");
    expect(parsed.contacts).toBeUndefined();
    expect(parsed.games).toEqual([]);
  });

  it("gracefully ignores malformed contacts and games", () => {
    const parsed = parseBackup(
      JSON.stringify({
        version: 2,
        publicKeyId: IDENTITY.publicKeyId,
        publicJwk: IDENTITY.publicJwk,
        privateJwk: IDENTITY.privateJwk,
        displayName: IDENTITY.displayName,
        contacts: [
          { pubkey: "peer", name: "Bob", fingerprint: "FP-2" },
          { pubkey: "", name: "Invalid" },
        ],
        games: [
          game("archived", "active", "2026-02-01T00:00:00Z"),
          {
            ...game("broken", "active", null),
            state: { ...createInitialState(1), board: [] },
          },
          {
            ...game("other-owner", "active", null),
            meta: { ...game("other-owner", "active", null).meta, playerA: "someone-else" },
          },
        ],
      }),
    );

    expect(parsed.contacts).toHaveLength(1);
    expect(parsed.games.map((item) => item.meta.id)).toEqual(["archived"]);
  });

  it("carries the pair token through contacts and game metadata", () => {
    const archived = game("archived", "active", "2026-02-01T00:00:00Z");
    archived.meta.pairToken = "pair-token-value";

    const payload = createBackupPayload(
      IDENTITY,
      [{ pubkey: "peer", name: "Bob", fingerprint: "FP-2", pairToken: "pair-token-value" }],
      [archived],
    );
    const parsed = parseBackup(JSON.stringify(payload));

    expect(parsed.contacts?.[0]?.pairToken).toBe("pair-token-value");
    expect(parsed.games[0]?.meta.pairToken).toBe("pair-token-value");
  });
});

describe("identity v2 backup", () => {
  it("carries the ML-KEM keypair and contact advertisement", async () => {
    const { createIdentity } = await import("@tetractoe/crypto");
    const identity = await createIdentity();
    const payload = createBackupPayload(
      {
        ...identity,
        displayName: "Alice",
        createdAt: "2026-01-01T00:00:00Z",
      },
      [
        {
          pubkey: "peer",
          name: "Bob",
          fingerprint: "FP-2",
          ...(identity.kem ? { kem: identity.kem.publicKey } : {}),
        },
      ],
      [],
    );

    const parsed = parseBackup(JSON.stringify(payload));
    expect(parsed.v).toBe(2);
    expect(parsed.sigSuite).toBe("es256p-v1");
    expect(parsed.kemSuites?.[0]).toBe("mlkem768-ecdh256-v1");
    if (identity.kem) {
      expect(parsed.kem).toEqual(identity.kem);
      expect(parsed.contacts?.[0]?.kem).toBe(identity.kem.publicKey);
    }
  });

  it("drops malformed KEM material without rejecting the backup", () => {
    const payload = createBackupPayload(IDENTITY, [], []);
    const parsed = parseBackup(
      JSON.stringify({
        ...payload,
        v: 2,
        kem: { publicKey: "short", privateKey: "short" },
      }),
    );
    expect(parsed.kem).toBeUndefined();
    expect(parsed.displayName).toBe("Alice");
  });
});
