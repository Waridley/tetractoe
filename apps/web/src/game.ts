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
  createHybridKeyShare,
  decryptState,
  deriveGameKey,
  deriveHybridGameKey,
  deriveLegacyGameKey,
  encryptState,
  envelopeAad,
  hashEnvelope,
  isKemPublicKey,
  legacyGenesisHash,
  signEnvelope,
  signProfile,
  verifyEnvelope,
  verifyProfile,
  type MoveEnvelope,
} from "@tetractoe/crypto";
import {
  getGame,
  postProfile,
  type GameDetail,
  type GameMeta,
  type ProfileEnvelope,
} from "./api";
import { normalizeHistory } from "./history";
import { peerStatsDigest } from "./stats";
import { loadCachedGames, type StoredIdentity } from "./storage";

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

function participantIndex(game: GameMeta, pubkey: string): 0 | 1 | null {
  if (game.playerA === pubkey) {
    return 0;
  }
  if (game.playerB === pubkey) {
    return 1;
  }
  return null;
}

function latestLocalSeq(localHistory: GameState[] | undefined): number {
  let latest = -1;
  for (const state of localHistory ?? []) {
    latest = Math.max(latest, state.seq);
  }
  return latest;
}

interface GameKey {
  key: CryptoKey;
  legacy: boolean;
  hybrid: boolean;
}

/**
 * Active games may predate the rename, or contain moves written by a client
 * that still used the old key domain. A game with a `keyShare` is always
 * hybrid and must not silently downgrade; otherwise pick the key from the
 * stored genesis hash.
 */
async function gameKeyFor(
  game: GameMeta,
  identity: StoredIdentity,
  peerJwk: JsonWebKey,
): Promise<GameKey> {
  if (game.keyShare) {
    return {
      key: await deriveHybridGameKey(
        identity,
        peerJwk,
        game.keyShare,
        game.gameSalt,
        game.id,
      ),
      legacy: false,
      hybrid: true,
    };
  }

  const legacy = game.genesisHash === (await legacyGenesisHash(game.id));
  const key = legacy
    ? await deriveLegacyGameKey(identity.privateJwk, peerJwk, game.gameSalt, game.id)
    : await deriveGameKey(identity.privateJwk, peerJwk, game.gameSalt, game.id);
  return { key, legacy, hybrid: false };
}

/**
 * Builds the opaque metadata for a hybrid game when both sides advertise
 * ML-KEM. Returns null when the browser or peer does not support it, in which
 * case the game falls back to the classical suite.
 */
export async function createGameKeyShare(
  identity: StoredIdentity,
  peerKemPublicKey: string | null | undefined,
): Promise<string | null> {
  if (!peerKemPublicKey || !identity.kem || !isKemPublicKey(peerKemPublicKey)) {
    return null;
  }
  try {
    return await createHybridKeyShare(identity, peerKemPublicKey);
  } catch {
    return null;
  }
}

/**
 * Resolves the peer's advertised KEM key and negotiates the key share used by
 * a new game. Every game-creation path uses this so a change to key agreement
 * happens in one place.
 */
export async function prepareGameKeys(
  identity: StoredIdentity,
  peerPubkey: string,
  knownKem?: string | null,
): Promise<{ peerKem: string | null; keyShare: string | null }> {
  const peerKem = await peerKemFor(identity, peerPubkey, knownKem);
  const keyShare = await createGameKeyShare(identity, peerKem);
  return { peerKem, keyShare };
}

/**
 * Finds the peer's advertised ML-KEM key from a known contact or, for older
 * contacts, from a recent signed profile. Returns null when the peer has not
 * advertised one, in which case a new game stays on the classical suite.
 */
export async function peerKemFor(
  identity: StoredIdentity,
  peerPubkey: string,
  knownKem?: string | null,
): Promise<string | null> {
  if (isKemPublicKey(knownKem)) {
    return knownKem;
  }

  let cached;
  try {
    cached = await loadCachedGames(identity.publicKeyId);
  } catch {
    return null;
  }

  const recent = cached
    .filter((game) => game.peer === peerPubkey)
    .sort((a, b) => b.meta.updatedAt.localeCompare(a.meta.updatedAt))
    .slice(0, 3);

  for (const game of recent) {
    try {
      const detail = await getGame(game.meta.id);
      const profile = await loadPeerProfile(detail, identity, peerPubkey);
      if (isKemPublicKey(profile.kem)) {
        return profile.kem;
      }
    } catch {
      // Try the next representative game.
    }
  }
  return null;
}

type GameDecryptor = (
  ciphertext: string,
  iv: string,
  aad: string,
) => Promise<unknown>;

type MoveState = GameState & { nudgeNotifications?: unknown };

async function gameDecryptor(
  game: GameMeta,
  identity: StoredIdentity,
  peerJwk: JsonWebKey,
): Promise<GameDecryptor> {
  const primary = await gameKeyFor(game, identity, peerJwk);
  let fallback: Promise<CryptoKey> | null = null;

  return async (ciphertext, iv, aad) => {
    try {
      return await decryptState(ciphertext, iv, primary.key, aad);
    } catch (primaryError) {
      // A hybrid key is authoritative for its game. Trying a classical key
      // here would hide a tampered or stripped key share, so fail closed.
      if (primary.hybrid) {
        throw primaryError;
      }
      fallback ??= primary.legacy
        ? deriveGameKey(identity.privateJwk, peerJwk, game.gameSalt, game.id)
        : deriveLegacyGameKey(identity.privateJwk, peerJwk, game.gameSalt, game.id);
      try {
        return await decryptState(ciphertext, iv, await fallback, aad);
      } catch {
        throw primaryError;
      }
    }
  };
}

export async function loadGameState(
  detail: GameDetail,
  identity: StoredIdentity,
  peerPubkey: string,
  localHistory?: GameState[],
): Promise<{
  state: GameState;
  latestEnvelope: MoveEnvelope | null;
  history: GameState[];
  peerNudgeNotifications: boolean | null;
}> {
  const game = detail.game;

  if (detail.moves.length === 0) {
    // The relay only omits moves for a game that has none. A non-zero lastSeq
    // with no moves is a rollback or a stripped response; keep the saved copy.
    if (game.lastSeq > 0) {
      throw new Error("This game copy is out of sync. Showing your saved copy.");
    }
    const initial = createInitialState();
    return {
      state: initial,
      latestEnvelope: null,
      history: [initial],
      peerNudgeNotifications: null,
    };
  }

  const peerJwk = JSON.parse(peerPubkey) as JsonWebKey;
  const decrypt = await gameDecryptor(game, identity, peerJwk);

  const firstMove = detail.moves[0];
  const statesBySeq = new Map((localHistory ?? []).map((state) => [state.seq, state]));
  const savedPrevious =
    firstMove.seq === 1 ? createInitialState() : statesBySeq.get(firstMove.seq - 1) ?? null;

  let previous: GameState | null = savedPrevious;
  let history: GameState[];
  let peerNudgeNotifications: boolean | null = null;
  if (savedPrevious) {
    const prefix = (localHistory ?? []).filter((state) => state.seq <= savedPrevious.seq);
    history = normalizeHistory(prefix, savedPrevious) ?? [savedPrevious];
  } else {
    history = [];
  }

  // A full response starts at the genesis hash. When the relay returns only
  // the newest snapshots, the local prefix supplies the previous state but not
  // its envelope hash, so that one link is trusted until the next move.
  let previousHash: string | null = firstMove.seq === 1 ? game.genesisHash : null;

  for (const move of detail.moves) {
    if (move.gameId !== game.id) {
      throw new Error("Move belongs to a different game");
    }
    if (previous) {
      if (move.seq !== previous.seq + 1) {
        throw new Error("Move sequence is out of order");
      }
      if (previousHash !== null && move.prevHash !== previousHash) {
        throw new Error("Move hash chain is broken");
      }
    }

    const actorJwk = JSON.parse(move.actorPubkey) as JsonWebKey;
    if (!(await verifyEnvelope(move, actorJwk))) {
      throw new Error("Move signature is invalid");
    }

    const actorIndex = participantIndex(game, move.actorPubkey);
    if (actorIndex === null) {
      throw new Error("Move was sent by a player outside this game");
    }

    const decryptedRaw = (await decrypt(
      move.ciphertext,
      move.iv,
      envelopeAad(move),
    )) as MoveState;
    if (
      move.actorPubkey === peerPubkey &&
      typeof decryptedRaw.nudgeNotifications === "boolean"
    ) {
      peerNudgeNotifications = decryptedRaw.nudgeNotifications;
    }
    const decrypted: GameState = { ...decryptedRaw, forfeitBy: decryptedRaw.forfeitBy ?? null };

    if (decrypted.status === "forfeit") {
      // Resigning is legal at any turn, but the forfeit must name the player who
      // actually sent the move. Otherwise either player could sign a loss onto
      // the other's record.
      if (decrypted.forfeitBy !== actorIndex) {
        throw new Error("Move was sent by the wrong player");
      }
    } else if (previous) {
      // The relay is blind, so the client binds the authenticated actor to the
      // turn the rules expect. A device with no local prefix cannot check the
      // one link it joins at (same caveat as prevHash); the check closes from
      // the next move onward.
      const entitled = move.seq === 1 ? 0 : previous.turn;
      if (actorIndex !== entitled) {
        throw new Error("Move was sent by the wrong player");
      }
    }

    if (previous) {
      if (!validateTransition(previous, decrypted)) {
        throw new Error("Move is not a valid transition");
      }
    } else if (decrypted.seq !== move.seq) {
      throw new Error("Move state does not match its sequence");
    }

    previous = decrypted;
    history.push(decrypted);
    previousHash = await hashEnvelope(move);
  }

  const state = previous as GameState;

  // The relay returns the newest snapshot plus the game's own lastSeq. Honest
  // responses agree with local history; a shorter or mismatched tail means the
  // relay rolled back or spliced state, so the saved copy stays authoritative.
  if (state.seq < latestLocalSeq(localHistory) || state.seq !== game.lastSeq) {
    throw new Error("This game copy is out of sync. Showing your saved copy.");
  }

  return {
    state,
    latestEnvelope: detail.moves[detail.moves.length - 1],
    history: normalizeHistory(history, state) ?? [state],
    peerNudgeNotifications,
  };
}

export async function createMoveEnvelope(
  game: GameMeta,
  nextState: GameState,
  identity: StoredIdentity,
  peerPubkey: string,
  previousHash: string,
  nudgeNotifications: boolean,
): Promise<MoveEnvelope> {
  const peerJwk = JSON.parse(peerPubkey) as JsonWebKey;
  const { key: gameKey } = await gameKeyFor(game, identity, peerJwk);

  const actorPubkey = identity.publicKeyId;
  const aad = envelopeAad({
    gameId: game.id,
    seq: nextState.seq,
    actorPubkey,
    prevHash: previousHash,
  });

  const { ciphertext, iv } = await encryptState(
    { ...nextState, nudgeNotifications },
    gameKey,
    aad,
  );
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
  const { key: gameKey } = await gameKeyFor(game, identity, peerJwk);

  const actorPubkey = identity.publicKeyId;
  // The digest lets the peer detect drifted local statistics and repair them.
  // An empty digest is published when local statistics cannot be read; the
  // peer treats it as a mismatch and repairs from their own data.
  const statsDigest = await peerStatsDigest(identity.publicKeyId, peerPubkey).catch(() => "");
  const { ciphertext, iv } = await encryptState(
    {
      displayName: identity.displayName,
      statsDigest,
      // Public key material only; the profile is already end-to-end encrypted.
      kem: identity.kem?.publicKey ?? null,
    },
    gameKey,
    profileAad(game.id, actorPubkey),
  );
  const payload = { gameId: game.id, actorPubkey, ciphertext, iv };
  const signature = await signProfile(payload, identity.privateJwk);

  return { ...payload, signature };
}

export interface PeerProfile {
  displayName: string | null;
  statsDigest: string | null;
  /** Advertised ML-KEM-768 public key, when the peer supports it. */
  kem: string | null;
}

export async function loadPeerProfile(
  detail: GameDetail,
  identity: StoredIdentity,
  peerPubkey: string,
): Promise<PeerProfile> {
  const profile = detail.profiles.find((item) => item.actorPubkey === peerPubkey);
  if (!profile) {
    return { displayName: null, statsDigest: null, kem: null };
  }
  if (profile.gameId !== detail.game.id) {
    throw new Error("Display name profile belongs to a different game");
  }

  const peerJwk = JSON.parse(peerPubkey) as JsonWebKey;
  if (!(await verifyProfile(profile, peerJwk))) {
    throw new Error("Display name profile signature is invalid");
  }

  const decrypt = await gameDecryptor(detail.game, identity, peerJwk);
  const decrypted = (await decrypt(
    profile.ciphertext,
    profile.iv,
    profileAad(profile.gameId, profile.actorPubkey),
  )) as { displayName?: unknown; statsDigest?: unknown; kem?: unknown };

  if (typeof decrypted.displayName !== "string" || !decrypted.displayName.trim()) {
    throw new Error("Display name profile is invalid");
  }
  return {
    displayName: decrypted.displayName.trim(),
    statsDigest:
      typeof decrypted.statsDigest === "string" && decrypted.statsDigest
        ? decrypted.statsDigest
        : null,
    kem: isKemPublicKey(decrypted.kem) ? decrypted.kem : null,
  };
}

export async function publishProfile(
  game: GameMeta,
  identity: StoredIdentity,
  peerPubkey: string,
): Promise<void> {
  const profile = await createProfileEnvelope(game, identity, peerPubkey);
  await postProfile(game.id, profile);
}

export function applyAction(state: GameState, place: number | null, handoff: number | null): GameState {
  return applyMove(state, { place, handoff });
}

export function rematchFirstPlayer(
  state: GameState,
  game: Pick<GameMeta, "playerA" | "playerB">,
): string {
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
