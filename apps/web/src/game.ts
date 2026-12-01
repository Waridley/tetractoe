import {
  applyMove,
  createInitialState,
  pieceDescription,
  rematchFirstPlayerIndex,
  squareName,
  validateTransition,
  winningAttributeValue,
  winningLineLocation,
  type GameState,
} from "@tetractoe/rules";
import {
  canonicalJson,
  decryptState,
  deriveGameKey,
  encryptState,
  envelopeAad,
  genesisHash,
  hashEnvelope,
  signEnvelope,
  signText,
  verifyEnvelope,
  verifyText,
  type MoveEnvelope,
} from "@tetractoe/crypto";
import type { GameDetail, GameMeta, ProfileEnvelope } from "./api";
import type { StoredIdentity } from "./storage";

interface GameKeys {
  primary: CryptoKey;
  fallback: CryptoKey;
}

/**
 * Games created before the rename use the legacy key context. Detect that from
 * the genesis hash the relay stored when the game was created, then derive
 * both keys so reads can also handle moves written across the rename boundary.
 */
async function gameKeysFor(
  game: GameMeta,
  identity: StoredIdentity,
  peerJwk: JsonWebKey,
): Promise<GameKeys> {
  const legacy = game.genesisHash === (await genesisHash(game.id, true));
  const [primary, fallback] = await Promise.all([
    deriveGameKey(identity.privateJwk, peerJwk, game.gameSalt, game.id, legacy),
    deriveGameKey(identity.privateJwk, peerJwk, game.gameSalt, game.id, !legacy),
  ]);
  return { primary, fallback };
}

async function decryptWithFallback(
  ciphertext: string,
  iv: string,
  keys: GameKeys,
  aad: string,
): Promise<unknown> {
  try {
    return await decryptState(ciphertext, iv, keys.primary, aad);
  } catch (primaryError) {
    try {
      return await decryptState(ciphertext, iv, keys.fallback, aad);
    } catch {
      throw primaryError;
    }
  }
}

export function peerPubkeyFor(game: GameMeta, myPubkey: string): string {
  if (game.playerA === myPubkey) {
    return game.playerB;
  }
  if (game.playerB === myPubkey) {
    return game.playerA;
  }
  throw new Error("You are not a participant in this game");
}

export function playerIndexFor(game: GameMeta, myPubkey: string): 0 | 1 {
  if (game.playerA === myPubkey) {
    return 0;
  }
  if (game.playerB === myPubkey) {
    return 1;
  }
  throw new Error("You are not a participant in this game");
}

export async function loadGameState(
  detail: GameDetail,
  identity: StoredIdentity,
  peerPubkey: string,
): Promise<{ state: GameState; latestEnvelope: MoveEnvelope | null }> {
  const game = detail.game;

  if (detail.moves.length === 0) {
    return { state: createInitialState(), latestEnvelope: null };
  }

  const peerJwk = JSON.parse(peerPubkey) as JsonWebKey;
  const gameKeys = await gameKeysFor(game, identity, peerJwk);

  let previous = createInitialState();
  let previousHash = game.genesisHash;

  for (const move of detail.moves) {
    if (move.gameId !== game.id) {
      throw new Error("Move belongs to a different game");
    }
    if (move.seq !== previous.seq + 1) {
      throw new Error("Move sequence is out of order");
    }
    if (move.prevHash !== previousHash) {
      throw new Error("Move hash chain is broken");
    }

    const actorJwk = JSON.parse(move.actorPubkey) as JsonWebKey;
    if (!(await verifyEnvelope(move, actorJwk))) {
      throw new Error("Move signature is invalid");
    }

    const decryptedRaw = (await decryptWithFallback(
      move.ciphertext,
      move.iv,
      gameKeys,
      envelopeAad(move),
    )) as GameState;
    const decrypted: GameState = { ...decryptedRaw, forfeitBy: decryptedRaw.forfeitBy ?? null };

    if (!validateTransition(previous, decrypted)) {
      throw new Error("Move is not a valid transition");
    }

    previous = decrypted;
    previousHash = await hashEnvelope(move);
  }

  return {
    state: previous,
    latestEnvelope: detail.moves[detail.moves.length - 1],
  };
}

export async function createMoveEnvelope(
  game: GameMeta,
  nextState: GameState,
  identity: StoredIdentity,
  peerPubkey: string,
  previousHash: string,
): Promise<MoveEnvelope> {
  const peerJwk = JSON.parse(peerPubkey) as JsonWebKey;
  const { primary: gameKey } = await gameKeysFor(game, identity, peerJwk);

  const actorPubkey = identity.publicKeyId;
  const aad = envelopeAad({
    gameId: game.id,
    seq: nextState.seq,
    actorPubkey,
    prevHash: previousHash,
  });

  const { ciphertext, iv } = await encryptState(nextState, gameKey, aad);
  const payload = {
    gameId: game.id,
    seq: nextState.seq,
    actorPubkey,
    ciphertext,
    iv,
    prevHash: previousHash,
  };
  const signature = await signEnvelope(payload, identity.privateJwk);

  return { ...payload, signature };
}

function profileAad(gameId: string, actorPubkey: string): string {
  return canonicalJson({ gameId, actorPubkey, purpose: "display-name" });
}

export async function createProfileEnvelope(
  game: GameMeta,
  identity: StoredIdentity,
  peerPubkey: string,
): Promise<ProfileEnvelope> {
  const peerJwk = JSON.parse(peerPubkey) as JsonWebKey;
  const { primary: gameKey } = await gameKeysFor(game, identity, peerJwk);

  const actorPubkey = identity.publicKeyId;
  const { ciphertext, iv } = await encryptState(
    { displayName: identity.displayName },
    gameKey,
    profileAad(game.id, actorPubkey),
  );
  const payload = { gameId: game.id, actorPubkey, ciphertext, iv };
  const signature = await signText(identity.privateJwk, canonicalJson(payload));

  return { ...payload, signature };
}

export async function loadPeerDisplayName(
  detail: GameDetail,
  identity: StoredIdentity,
  peerPubkey: string,
): Promise<string | null> {
  const profile = detail.profiles.find((item) => item.actorPubkey === peerPubkey);
  if (!profile) {
    return null;
  }
  if (profile.gameId !== detail.game.id) {
    throw new Error("Display name profile belongs to a different game");
  }

  const peerJwk = JSON.parse(peerPubkey) as JsonWebKey;
  const payload = {
    gameId: profile.gameId,
    actorPubkey: profile.actorPubkey,
    ciphertext: profile.ciphertext,
    iv: profile.iv,
  };
  if (!(await verifyText(peerJwk, canonicalJson(payload), profile.signature))) {
    throw new Error("Display name profile signature is invalid");
  }

  const gameKeys = await gameKeysFor(detail.game, identity, peerJwk);
  const decrypted = (await decryptWithFallback(
    profile.ciphertext,
    profile.iv,
    gameKeys,
    profileAad(profile.gameId, profile.actorPubkey),
  )) as { displayName?: unknown };

  if (typeof decrypted.displayName !== "string" || !decrypted.displayName.trim()) {
    throw new Error("Display name profile is invalid");
  }
  return decrypted.displayName.trim();
}

export function applyAction(state: GameState, place: number | null, handoff: number | null): GameState {
  return applyMove(state, { place, handoff });
}

export function rematchFirstPlayer(state: GameState, game: GameMeta): string {
  return rematchFirstPlayerIndex(state) === 0 ? game.playerA : game.playerB;
}

export function statusText(
  state: GameState,
  myIndex: 0 | 1,
  peerName: string,
  pendingPlacement: number | null,
  selectedPiece: number | null,
): string {
  if (state.status === "won") {
    const winner = state.turn === myIndex ? "You" : peerName;
    const verb = state.turn === myIndex ? "win" : "wins";
    const attribute = winningAttributeValue(state) ?? state.winnerAttribute;
    const location = winningLineLocation(state.winnerLine);
    return `Game over. ${winner} ${verb} with a ${attribute} line${location ? ` ${location}` : ""}.`;
  }

  if (state.status === "draw") {
    return "Game over. The board is full and no winning line exists — a draw.";
  }

  if (state.status === "forfeit") {
    return state.forfeitBy === myIndex
      ? `Game over. You forfeited; ${peerName} wins.`
      : `Game over. ${peerName} forfeited; you win.`;
  }

  const myTurn = state.turn === myIndex;

  if (myTurn) {
    if (state.currentPiece === null) {
      if (selectedPiece !== null) {
        return `Your turn. Selected ${pieceDescription(selectedPiece)}. Press the ↑Send button to give it to ${peerName}.`;
      }
      return `Your turn. Select an opening piece for ${peerName}, then press the ↑Send button.`;
    }
    if (pendingPlacement === null) {
      return `Your turn. Place the handed piece on an empty square.`;
    }
    if (selectedPiece !== null) {
      return `Your turn. Piece placed at ${squareName(pendingPlacement)}; you can move it to another empty square. Press the ↑Send button to send ${pieceDescription(selectedPiece)} to ${peerName}.`;
    }
    return `Your turn. Piece placed at ${squareName(pendingPlacement)}; you can move it to another empty square. Select a piece, then press the ↑Send button to send it to ${peerName}.`;
  }

  return `Waiting for ${peerName}.`;
}
