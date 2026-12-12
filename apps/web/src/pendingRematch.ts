import { genesisHash, randomBase64 } from "@tetractoe/crypto";
import { createInitialState } from "@tetractoe/rules";
import type { GameMeta, InviteProof } from "./api";
import type { CachedGame } from "./storage";

async function buildPendingGame(input: {
  myPubkey: string;
  peerPubkey: string;
  peerName: string;
  peerFingerprint: string;
  pairToken?: string | null;
  previousGameId?: string;
  inviteProof?: InviteProof;
  now?: string;
}): Promise<CachedGame> {
  const {
    myPubkey,
    peerPubkey,
    peerName,
    peerFingerprint,
    pairToken,
    previousGameId,
    inviteProof,
  } = input;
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
    pairToken: pairToken ?? null,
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
    ...(previousGameId ? { pendingRematchOf: previousGameId } : {}),
    ...(previousGameId ? {} : { pendingMatch: inviteProof ? { inviteProof } : {} }),
  };
}

/** A rematch the player opens; the relay sees it only at the first handoff. */
export function buildPendingRematchGame(input: {
  oldGameId: string;
  myPubkey: string;
  peerPubkey: string;
  peerName: string;
  peerFingerprint: string;
  now?: string;
}): Promise<CachedGame> {
  return buildPendingGame({
    myPubkey: input.myPubkey,
    peerPubkey: input.peerPubkey,
    peerName: input.peerName,
    peerFingerprint: input.peerFingerprint,
    previousGameId: input.oldGameId,
    now: input.now,
  });
}

/** A new game the player opens; the relay sees it only at the first handoff. */
export function buildPendingMatchGame(input: {
  myPubkey: string;
  peerPubkey: string;
  peerName: string;
  peerFingerprint: string;
  pairToken?: string | null;
  inviteProof?: InviteProof;
  now?: string;
}): Promise<CachedGame> {
  // The creator opens, so the local board is always safe to prepare. If the
  // opener is later chosen randomly, use this path only when the local player
  // is the opener; otherwise the game must be created for the opponent to open.
  return buildPendingGame(input);
}
