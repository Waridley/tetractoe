import { genesisHash } from "@tetractoe/crypto";
import { createInitialState } from "@tetractoe/rules";
import type { GameMeta, RematchStatus } from "./api";
import type { CachedGame } from "./storage";

/**
 * True when the requester opens the rematch. The relay reserves the next game's
 * identity but does not create the game until the opener hands over the first
 * piece, so the client prepares the empty board locally.
 */
export function isPendingRematch(status: RematchStatus): boolean {
  return Boolean(
    status.status === "requested" &&
      status.pendingGameSalt &&
      status.newGameId &&
      status.firstPlayer === status.requestedBy,
  );
}

export async function buildPendingRematchGame(input: {
  status: RematchStatus;
  myPubkey: string;
  peerPubkey: string;
  peerName: string;
  peerFingerprint: string;
  keyShare?: string | null;
  now?: string;
}): Promise<CachedGame | null> {
  const { status, myPubkey, peerPubkey, peerName, peerFingerprint, keyShare } = input;
  if (!isPendingRematch(status) || !status.newGameId || !status.pendingGameSalt) {
    return null;
  }
  if (status.firstPlayer !== myPubkey) {
    return null;
  }

  const id = status.newGameId;
  const state = createInitialState();
  const genesis = await genesisHash(id);
  const now = input.now ?? status.updatedAt;
  const meta: GameMeta = {
    id,
    playerA: myPubkey,
    playerB: peerPubkey,
    gameSalt: status.pendingGameSalt,
    genesisHash: genesis,
    createdAt: now,
    updatedAt: now,
    lastSeq: 0,
    lastHash: genesis,
    closedAt: null,
    keyShare: keyShare ?? null,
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
    pendingRematchOf: status.gameId,
  };
}
