import { genesisHash, randomBase64 } from "@tetractoe/crypto";
import { createInitialState } from "@tetractoe/rules";
import type { GameMeta } from "./api";
import type { CachedGame } from "./storage";

/**
 * Builds the empty board for a rematch the player opens. Nothing is sent to the
 * relay yet: the game is created only when the opening handoff is made. Backing
 * out discards this local entry, so the player can request the rematch again.
 */
export async function buildPendingRematchGame(input: {
  oldGameId: string;
  myPubkey: string;
  peerPubkey: string;
  peerName: string;
  peerFingerprint: string;
  now?: string;
}): Promise<CachedGame> {
  const { oldGameId, myPubkey, peerPubkey, peerName, peerFingerprint } = input;
  const id = crypto.randomUUID();
  const gameSalt = randomBase64(32);
  const genesis = await genesisHash(id);
  const now = input.now ?? new Date().toISOString();
  const state = createInitialState();
  const meta: GameMeta = {
    id,
    playerA: myPubkey,
    playerB: peerPubkey,
    gameSalt,
    genesisHash: genesis,
    createdAt: now,
    updatedAt: now,
    lastSeq: 0,
    lastHash: genesis,
    closedAt: null,
    keyShare: null,
    reviewedAt: null,
    pairToken: null,
  };

  return {
    meta,
    state,
    history: [state],
    myIndex: 0,
    peer: peerPubkey,
    peerName,
    fingerprint: peerFingerprint,
    resultAcknowledgedAt: null,
    pendingRematchOf: oldGameId,
  };
}
