import type { GameState } from "@tetractoe/rules";
import type { MoveEnvelope } from "@tetractoe/crypto";
import {
  postRematch,
  postRematchWithOpening,
  type GameMeta,
  type RematchStatus,
} from "./api";
import {
  createMoveEnvelope,
  prepareGameKeys,
  rematchFirstPlayer,
} from "./game";
import { buildPendingRematchGame } from "./pendingRematch";
import { saveCachedGame, type CachedGame, type StoredIdentity } from "./storage";

export type RematchStart =
  | { kind: "pending"; game: CachedGame }
  | { kind: "requested"; rematch: RematchStatus; newGameId: string | null };

interface RematchInput {
  identity: StoredIdentity;
  game: Pick<GameMeta, "id" | "playerA" | "playerB">;
  state: GameState;
  peerPubkey: string;
  peerName: string;
  peerFingerprint: string;
  knownKem?: string | null;
}

export function rematchOpener(
  state: GameState,
  game: Pick<GameMeta, "playerA" | "playerB">,
  pubkey: string,
): boolean {
  return rematchFirstPlayer(state, game) === pubkey;
}

/**
 * Starts a rematch for either side. The loser opens a local board that is only
 * published when they send their first handoff; the winner asks the relay to
 * create the game so the loser can accept by playing.
 */
export async function startRematch(input: RematchInput): Promise<RematchStart> {
  const firstPlayer = rematchFirstPlayer(input.state, input.game);
  if (firstPlayer === input.identity.publicKeyId) {
    const pending = await buildPendingRematchGame({
      oldGameId: input.game.id,
      myPubkey: input.identity.publicKeyId,
      peerPubkey: input.peerPubkey,
      peerName: input.peerName,
      peerFingerprint: input.peerFingerprint,
    });
    await saveCachedGame(input.identity.publicKeyId, pending);
    return { kind: "pending", game: pending };
  }

  const { keyShare } = await prepareGameKeys(
    input.identity,
    input.peerPubkey,
    input.knownKem,
  );
  const rematch = await postRematch(
    input.game.id,
    "accept",
    firstPlayer,
    undefined,
    keyShare ?? undefined,
  );
  return { kind: "requested", rematch, newGameId: rematch.newGameId };
}

interface PendingRematchOpeningInput {
  identity: StoredIdentity;
  pendingFrom: string;
  game: GameMeta;
  nextState: GameState;
  peerPubkey: string;
  nudgeNotifications: boolean;
  knownKem?: string | null;
}

/**
 * Sends the opener's first handoff for a locally prepared rematch. The relay
 * creates the game and stores the handoff as its first move in one request.
 */
export async function openPendingRematch(
  input: PendingRematchOpeningInput,
): Promise<{ game: GameMeta; rematch: RematchStatus; envelope: MoveEnvelope }> {
  const { keyShare } = await prepareGameKeys(
    input.identity,
    input.peerPubkey,
    input.knownKem,
  );
  const game: GameMeta = { ...input.game, keyShare: keyShare ?? null };
  const envelope = await createMoveEnvelope(
    game,
    input.nextState,
    input.identity,
    input.peerPubkey,
    game.genesisHash,
    input.nudgeNotifications,
  );
  const started = await postRematchWithOpening(input.pendingFrom, {
    firstPlayer: input.identity.publicKeyId,
    gameId: game.id,
    gameSalt: game.gameSalt,
    envelope,
    keyShare,
  });
  return { game: started.game, rematch: started.rematch, envelope };
}
