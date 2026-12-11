import { describe, expect, it } from "vitest";
import {
  createHybridKeyShare,
  createIdentity,
  deriveGameKey,
  deriveHybridGameKey,
  encryptState,
  envelopeAad,
  genesisHash,
  hashEnvelope,
  randomBase64,
  signEnvelope,
  type MoveEnvelope,
} from "@tetractoe/crypto";
import {
  applyMove,
  createInitialState,
  type GameState,
  type Move,
} from "@tetractoe/rules";
import type { GameDetail, GameMeta } from "./api";
import { loadGameState } from "./game";
import type { StoredIdentity } from "./storage";

async function makeIdentity(name: string): Promise<StoredIdentity> {
  const identity = await createIdentity();
  return {
    ...identity,
    displayName: name,
    createdAt: "2026-01-01T00:00:00Z",
  };
}

async function makeGame(alice: StoredIdentity, bob: StoredIdentity): Promise<GameMeta> {
  const id = `game-${randomBase64(6)}`;
  return {
    id,
    playerA: alice.publicKeyId,
    playerB: bob.publicKeyId,
    gameSalt: randomBase64(32),
    genesisHash: await genesisHash(id),
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    lastSeq: 0,
    lastHash: "unused",
    closedAt: null,
  };
}

/**
 * Encrypts and signs a state exactly as the client does when it sends a move.
 * The game key is ECDH(actor private, peer public), so the recipient derives
 * the same key from the opposite pair.
 */
async function makeEnvelope(
  game: GameMeta,
  actor: StoredIdentity,
  peer: StoredIdentity,
  state: GameState,
  prevHash: string,
): Promise<MoveEnvelope> {
  const payloadBase = {
    gameId: game.id,
    seq: state.seq,
    actorPubkey: actor.publicKeyId,
    prevHash,
  };
  const aad = envelopeAad(payloadBase);
  const key = await deriveGameKey(
    actor.privateJwk,
    peer.publicJwk,
    game.gameSalt,
    game.id,
  );
  const { ciphertext, iv } = await encryptState(
    { ...state, nudgeNotifications: true },
    key,
    aad,
  );
  const payload = { ...payloadBase, ciphertext, iv };
  const signature = await signEnvelope(payload, actor.privateJwk);
  return { ...payload, signature };
}

interface Step {
  actor: StoredIdentity;
  move: Move;
}

/** Builds the full envelope chain for a list of moves, starting at seq 0. */
async function buildChain(
  game: GameMeta,
  alice: StoredIdentity,
  bob: StoredIdentity,
  steps: Step[],
): Promise<{ moves: MoveEnvelope[]; states: GameState[] }> {
  const moves: MoveEnvelope[] = [];
  const states: GameState[] = [createInitialState()];
  let prevHash = game.genesisHash;

  for (const step of steps) {
    const previous = states[states.length - 1];
    const next = applyMove(previous, step.move);
    const peer = step.actor.publicKeyId === alice.publicKeyId ? bob : alice;
    const envelope = await makeEnvelope(game, step.actor, peer, next, prevHash);
    moves.push(envelope);
    states.push(next);
    prevHash = await hashEnvelope(envelope);
  }

  return { moves, states };
}

function detailFor(game: GameMeta, moves: MoveEnvelope[]): GameDetail {
  return { game, moves, profiles: [] };
}

describe("loadGameState integrity", () => {
  it("accepts an honest alternating game", async () => {
    const alice = await makeIdentity("Alice");
    const bob = await makeIdentity("Bob");
    const game = await makeGame(alice, bob);
    const { moves, states } = await buildChain(game, alice, bob, [
      { actor: alice, move: { place: null, handoff: 0 } },
      { actor: bob, move: { place: 0, handoff: 1 } },
      { actor: alice, move: { place: 1, handoff: 2 } },
    ]);
    game.lastSeq = 3;

    const loaded = await loadGameState(detailFor(game, moves), alice, bob.publicKeyId);

    expect(loaded.state.seq).toBe(3);
    expect(loaded.state.board).toEqual(states[3].board);
    expect(loaded.history.map((state) => state.seq)).toEqual([0, 1, 2, 3]);
  });

  it("rejects a normal move sent by the wrong player", async () => {
    const alice = await makeIdentity("Alice");
    const bob = await makeIdentity("Bob");
    const game = await makeGame(alice, bob);
    const { moves } = await buildChain(game, alice, bob, [
      { actor: alice, move: { place: null, handoff: 0 } },
      { actor: bob, move: { place: 0, handoff: 1 } },
    ]);
    game.lastSeq = 2;

    // Bob's move re-signed by Alice: a valid signature for the wrong actor,
    // carrying the correct chain link so only the actor binding can catch it.
    const forged = await makeEnvelope(
      game,
      alice,
      bob,
      applyMove(applyMove(createInitialState(), { place: null, handoff: 0 }), {
        place: 0,
        handoff: 1,
      }),
      await hashEnvelope(moves[0]),
    );
    const chain = [moves[0], forged];

    await expect(
      loadGameState(detailFor(game, chain), alice, bob.publicKeyId),
    ).rejects.toThrow("wrong player");
  });

  it("rejects a forfeit that names the opponent", async () => {
    const alice = await makeIdentity("Alice");
    const bob = await makeIdentity("Bob");
    const game = await makeGame(alice, bob);
    const { moves } = await buildChain(game, alice, bob, [
      { actor: alice, move: { place: null, handoff: null, forfeitBy: 1 } },
    ]);
    game.lastSeq = 1;

    await expect(
      loadGameState(detailFor(game, moves), alice, bob.publicKeyId),
    ).rejects.toThrow("wrong player");
  });

  it("accepts a forfeit that names the sender, even out of turn", async () => {
    const alice = await makeIdentity("Alice");
    const bob = await makeIdentity("Bob");
    const game = await makeGame(alice, bob);
    // Bob resigns as the second player, before his turn arrives.
    const { moves } = await buildChain(game, alice, bob, [
      { actor: bob, move: { place: null, handoff: null, forfeitBy: 1 } },
    ]);
    game.lastSeq = 1;

    const loaded = await loadGameState(
      detailFor(game, moves),
      alice,
      bob.publicKeyId,
    );

    expect(loaded.state.status).toBe("forfeit");
    expect(loaded.state.forfeitBy).toBe(1);
  });

  it("rejects a rolled-back tail that is older than local history", async () => {
    const alice = await makeIdentity("Alice");
    const bob = await makeIdentity("Bob");
    const game = await makeGame(alice, bob);
    const { moves, states } = await buildChain(game, alice, bob, [
      { actor: alice, move: { place: null, handoff: 0 } },
      { actor: bob, move: { place: 0, handoff: 1 } },
      { actor: alice, move: { place: 1, handoff: 2 } },
    ]);
    // The relay now claims the game is still at move 1.
    game.lastSeq = 1;

    await expect(
      loadGameState(detailFor(game, [moves[0]]), alice, bob.publicKeyId, states),
    ).rejects.toThrow("out of sync");
  });

  it("rejects an empty move list for a started game", async () => {
    const alice = await makeIdentity("Alice");
    const bob = await makeIdentity("Bob");
    const game = await makeGame(alice, bob);
    game.lastSeq = 3;

    await expect(
      loadGameState(detailFor(game, []), alice, bob.publicKeyId),
    ).rejects.toThrow("out of sync");
  });

  it("rejects a tail that does not reach the relay's last sequence", async () => {
    const alice = await makeIdentity("Alice");
    const bob = await makeIdentity("Bob");
    const game = await makeGame(alice, bob);
    const { moves } = await buildChain(game, alice, bob, [
      { actor: alice, move: { place: null, handoff: 0 } },
      { actor: bob, move: { place: 0, handoff: 1 } },
    ]);
    game.lastSeq = 2;

    await expect(
      loadGameState(detailFor(game, [moves[0]]), alice, bob.publicKeyId),
    ).rejects.toThrow("out of sync");
  });

  it("skips the entitlement check for the first fetched move only", async () => {
    const alice = await makeIdentity("Alice");
    const bob = await makeIdentity("Bob");
    const game = await makeGame(alice, bob);
    const { moves, states } = await buildChain(game, alice, bob, [
      { actor: alice, move: { place: null, handoff: 0 } },
      { actor: bob, move: { place: 0, handoff: 1 } },
      { actor: alice, move: { place: 1, handoff: 2 } },
    ]);
    game.lastSeq = 3;

    // A device with no local prefix receives only the newest two moves.
    const loaded = await loadGameState(
      detailFor(game, [moves[1], moves[2]]),
      alice,
      bob.publicKeyId,
    );

    expect(loaded.state.seq).toBe(3);
    expect(loaded.state.board).toEqual(states[3].board);
  });
});

describe("hybrid game keys", () => {
  async function hybridEnvelope(
    game: GameMeta,
    actor: StoredIdentity,
    peer: StoredIdentity,
    state: GameState,
    prevHash: string,
  ): Promise<MoveEnvelope> {
    const payloadBase = {
      gameId: game.id,
      seq: state.seq,
      actorPubkey: actor.publicKeyId,
      prevHash,
    };
    const aad = envelopeAad(payloadBase);
    const key = await deriveHybridGameKey(
      actor,
      peer.publicJwk,
      game.keyShare!,
      game.gameSalt,
      game.id,
    );
    const { ciphertext, iv } = await encryptState(
      { ...state, nudgeNotifications: true },
      key,
      aad,
    );
    const payload = { ...payloadBase, ciphertext, iv };
    const signature = await signEnvelope(payload, actor.privateJwk);
    return { ...payload, signature };
  }

  async function hybridGame() {
    const alice = await makeIdentity("Alice");
    const bob = await makeIdentity("Bob");
    if (!alice.kem || !bob.kem) {
      return null;
    }
    const base = await makeGame(alice, bob);
    const keyShare = await createHybridKeyShare(alice, bob.kem.publicKey);
    if (!keyShare) {
      return null;
    }
    return { alice, bob, game: { ...base, keyShare } };
  }

  it("decrypts a hybrid chain for both participants", async () => {
    const setup = await hybridGame();
    if (!setup) {
      return;
    }
    const { alice, bob, game } = setup;
    const first = applyMove(createInitialState(), { place: null, handoff: 0 });
    const firstEnvelope = await hybridEnvelope(game, alice, bob, first, game.genesisHash);
    const second = applyMove(first, { place: 0, handoff: 1 });
    const secondEnvelope = await hybridEnvelope(
      game,
      bob,
      alice,
      second,
      await hashEnvelope(firstEnvelope),
    );
    game.lastSeq = 2;

    const loaded = await loadGameState(
      { game, moves: [firstEnvelope, secondEnvelope], profiles: [] },
      bob,
      alice.publicKeyId,
    );
    expect(loaded.state.seq).toBe(2);
    expect(loaded.state.board).toEqual(second.board);
  });

  it("fails closed when the stored key share is tampered with", async () => {
    const setup = await hybridGame();
    if (!setup) {
      return;
    }
    const { alice, bob, game } = setup;
    const first = applyMove(createInitialState(), { place: null, handoff: 0 });
    const firstEnvelope = await hybridEnvelope(game, alice, bob, first, game.genesisHash);
    game.lastSeq = 1;

    const share = JSON.parse(game.keyShare!) as {
      toPeer: { ciphertext: string };
    };
    const bytes = Buffer.from(share.toPeer.ciphertext, "base64");
    bytes[0] ^= 1;
    game.keyShare = JSON.stringify({
      ...share,
      toPeer: { ...share.toPeer, ciphertext: bytes.toString("base64") },
    });

    await expect(
      loadGameState(
        { game, moves: [firstEnvelope], profiles: [] },
        bob,
        alice.publicKeyId,
      ),
    ).rejects.toThrow();
  });
});
