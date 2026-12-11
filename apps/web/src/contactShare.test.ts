import { describe, expect, it } from "vitest";
import { createIdentity } from "@tetractoe/crypto";
import { createInitialState } from "@tetractoe/rules";
import type { GameMeta } from "./api";
import {
  buildContactSharePayload,
  contactShareFileName,
  createContactShareEnvelope,
  readContactShareFile,
  sharedContactShareFileName,
} from "./contactShare";
import { emptyPlayerStats, type GameStatsRecord, type StatsStore } from "./stats";import type { CachedGame, Contact, StoredIdentity } from "./storage";

async function identities() {
  const alice = await createIdentity();
  const bob = await createIdentity();
  const aliceIdentity: StoredIdentity = {
    ...alice,
    displayName: "Alice",
    createdAt: "2026-01-01T00:00:00Z",
  };
  const bobIdentity: StoredIdentity = {
    ...bob,
    displayName: "Bob",
    createdAt: "2026-01-01T00:00:00Z",
  };
  const aliceContact: Contact = {
    pubkey: alice.publicKeyId,
    name: "Alice",
    fingerprint: alice.fingerprint,
    ...(alice.kem ? { kem: alice.kem.publicKey } : {}),
  };
  const bobContact: Contact = {
    pubkey: bob.publicKeyId,
    name: "Bob",
    fingerprint: bob.fingerprint,
    ...(bob.kem ? { kem: bob.kem.publicKey } : {}),
  };
  return { alice, bob, aliceIdentity, bobIdentity, aliceContact, bobContact };
}

function gameMeta(id: string, playerA: string, playerB: string): GameMeta {
  return {
    id,
    playerA,
    playerB,
    gameSalt: "salt",
    genesisHash: "genesis",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    lastSeq: 0,
    lastHash: "hash",
    closedAt: null,
  };
}

describe("contact sharing", () => {
  it("names exported files from the sender and contact", () => {
    expect(
      contactShareFileName("Alice / Bob", "Bob: Smith", new Date("2026-05-06T12:00:00Z")),
    ).toBe("tetractoe-games-Alice-Bob-with-Bob-Smith-2026-05-06.json");
    expect(
      sharedContactShareFileName("Alice", "Bob", new Date("2026-05-06T12:00:00Z")),
    ).toBe("tetractoe-shared-games-Alice-with-Bob-2026-05-06.json");
  });

  it("exports only games and statistics for the chosen contact", async () => {
    const { alice, bob, aliceIdentity, bobContact } = await identities();
    const meta = gameMeta("game-1", alice.publicKeyId, bob.publicKeyId);
    const otherMeta = gameMeta("game-2", alice.publicKeyId, "someone-else");
    const cachedGame: CachedGame = {
      meta,
      state: createInitialState(0),
      history: [createInitialState(0)],
      myIndex: 0,
      peer: bob.publicKeyId,
      peerName: "Bob",
      fingerprint: bob.fingerprint,
      resultAcknowledgedAt: null,
    };
    const otherGame: CachedGame = {
      meta: otherMeta,
      state: createInitialState(0),
      myIndex: 0,
      peer: "someone-else",
      peerName: "Someone",
      fingerprint: "",
      resultAcknowledgedAt: null,
    };
    const record: GameStatsRecord = {
      gameId: meta.id,
      peer: bob.publicKeyId,
      myIndex: 0,
      seq: 0,
      exact: true,
      savedAt: "2026-01-02T00:00:00.000Z",
      players: [emptyPlayerStats(), emptyPlayerStats()],
    };
    const statsStore: StatsStore = {
      owner: alice.publicKeyId,
      games: { [record.gameId]: record },
      savedAt: "2026-01-01T00:00:00Z",
    };

    const payload = await buildContactSharePayload(
      aliceIdentity,
      bobContact,
      [cachedGame, otherGame],
      statsStore,
    );

    expect(payload.games.map((game) => game.meta.id)).toEqual(["game-1"]);
    expect(payload.games[0]?.history?.map((state) => state.seq)).toEqual([0]);
    expect(payload.stats.map((item) => item.gameId)).toEqual(["game-1"]);
    expect(payload.stats[0]?.savedAt).toBe("2026-01-02T00:00:00.000Z");
    expect(payload.sender).toEqual({
      publicKeyId: alice.publicKeyId,
      displayName: "Alice",
      fingerprint: alice.fingerprint,
      ...(aliceIdentity.kem ? { kem: aliceIdentity.kem.publicKey } : {}),
    });
  });

  it("opens an encrypted share as the addressed player", async () => {
    const { alice, bob, aliceIdentity, bobIdentity, bobContact } = await identities();
    const meta = gameMeta("game-1", alice.publicKeyId, bob.publicKeyId);
    const cachedGame: CachedGame = {
      meta,
      state: createInitialState(0),
      history: [createInitialState(0)],
      myIndex: 0,
      peer: bob.publicKeyId,
      peerName: "Bob",
      fingerprint: bob.fingerprint,
      resultAcknowledgedAt: null,
    };
    const payload = await buildContactSharePayload(
      aliceIdentity,
      bobContact,
      [cachedGame],
      { owner: alice.publicKeyId, games: {}, savedAt: "2026-01-01T00:00:00Z" },
    );
    const envelope = await createContactShareEnvelope(aliceIdentity, bobContact, payload);

    if (alice.kem && bob.kem) {
      expect(envelope.version).toBe(2);
      expect(envelope.suite).toBe("mlkem768-ecdh256-v1");
    }

    const read = await readContactShareFile(JSON.stringify(envelope), bobIdentity);
    expect(read.encrypted).toBe(true);
    expect(read.payload.sender.publicKeyId).toBe(alice.publicKeyId);
    expect(read.payload.games[0]?.myIndex).toBe(0);
    expect(read.payload.games[0]?.history?.map((state) => state.seq)).toEqual([0]);
    expect(JSON.stringify(envelope)).not.toContain('"game-1"');
  });

  it("accepts a plain share and drops malformed statistics", async () => {
    const { alice, bob, bobIdentity, aliceIdentity, bobContact } = await identities();
    const meta = gameMeta("game-1", alice.publicKeyId, bob.publicKeyId);
    const cachedGame: CachedGame = {
      meta,
      state: createInitialState(0),
      myIndex: 0,
      peer: bob.publicKeyId,
      peerName: "Bob",
      fingerprint: bob.fingerprint,
      resultAcknowledgedAt: null,
    };
    const payload = await buildContactSharePayload(
      aliceIdentity,
      bobContact,
      [cachedGame],
      { owner: alice.publicKeyId, games: {}, savedAt: "2026-01-01T00:00:00Z" },
    );

    const plain = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    plain.stats = [
      {
        gameId: "game-1",
        peer: bob.publicKeyId,
        myIndex: 0,
        seq: 0,
        exact: true,
        savedAt: "2026-05-06T12:00:00Z",
        players: [emptyPlayerStats(), emptyPlayerStats()],
      },
      {
        gameId: "game-1",
        peer: bob.publicKeyId,
        myIndex: 0,
        seq: 0,
        exact: true,
        savedAt: "not a time",
        players: [{ wins: 1 }, {}],
      },
    ];

    const read = await readContactShareFile(JSON.stringify(plain), bobIdentity);
    expect(read.encrypted).toBe(false);
    expect(read.payload.stats).toHaveLength(1);
    expect(read.payload.stats[0]?.savedAt).toBe("2026-05-06T12:00:00.000Z");
  });

  it("carries the pair token inside the encrypted history", async () => {
    const { alice, bob, aliceIdentity, bobIdentity, bobContact } = await identities();
    const contactWithToken: Contact = { ...bobContact, pairToken: "pair-token-value" };
    const meta = gameMeta("game-1", alice.publicKeyId, bob.publicKeyId);
    const cachedGame: CachedGame = {
      meta,
      state: createInitialState(0),
      myIndex: 0,
      peer: bob.publicKeyId,
      peerName: "Bob",
      fingerprint: bob.fingerprint,
      resultAcknowledgedAt: null,
    };

    const payload = await buildContactSharePayload(
      aliceIdentity,
      contactWithToken,
      [cachedGame],
      { owner: alice.publicKeyId, games: {}, savedAt: "2026-01-01T00:00:00Z" },
    );
    expect(payload.pairToken).toBe("pair-token-value");

    const envelope = await createContactShareEnvelope(aliceIdentity, contactWithToken, payload);
    expect(JSON.stringify(envelope)).not.toContain("pair-token-value");

    const read = await readContactShareFile(JSON.stringify(envelope), bobIdentity);
    expect(read.encrypted).toBe(true);
    expect(read.payload.pairToken).toBe("pair-token-value");
  });
});
