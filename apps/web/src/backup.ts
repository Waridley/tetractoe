import {
  isKemPrivateKey,
  isKemPublicKey,
  isKemSuite,
  isSigSuite,
  publicKeyId,
  type KemKeyPair,
  type KemSuiteId,
  type SigSuiteId,
} from "@tetractoe/crypto";
import { ATTRIBUTES, findWinningLine, type GameState } from "@tetractoe/rules";
import type { GameMeta } from "./api";
import { peerPubkeyFor, playerIndexFor } from "./game";
import { normalizeHistory } from "./history";
import type { CachedGame, Contact, StoredIdentity } from "./storage";

export interface IdentityBackup {
  version: number;
  publicKeyId: string;
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
  fingerprint: string;
  displayName: string;
  createdAt: string;
  v?: 1 | 2;
  sigSuite?: SigSuiteId;
  kemSuites?: KemSuiteId[];
  kem?: KemKeyPair;
  contacts?: Contact[];
  games?: CachedGame[];
}

export interface ParsedBackup {
  publicKeyId?: string;
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
  displayName: string;
  createdAt?: string;
  v?: 1 | 2;
  sigSuite?: SigSuiteId;
  kemSuites?: KemSuiteId[];
  kem?: KemKeyPair;
  contacts?: Contact[];
  games: CachedGame[];
}

function parseKemKeyPair(value: unknown): KemKeyPair | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (!isKemPublicKey(value.publicKey) || !isKemPrivateKey(value.privateKey)) {
    return undefined;
  }
  return { publicKey: value.publicKey, privateKey: value.privateKey };
}

function parseKemSuites(value: unknown): KemSuiteId[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const suites = value.filter(isKemSuite);
  return suites.length > 0 ? suites : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPiece(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 16;
}

export function parseGameState(value: unknown): GameState | null {
  if (!isRecord(value)) {
    return null;
  }

  const board = value.board;
  if (
    !Array.isArray(board) ||
    board.length !== 16 ||
    board.some((piece) => piece !== null && !isPiece(piece))
  ) {
    return null;
  }

  const remaining = value.remaining;
  if (!Array.isArray(remaining) || remaining.some((piece) => !isPiece(piece))) {
    return null;
  }

  const remainingPieces = new Set(remaining);
  if (remainingPieces.size !== remaining.length) {
    return null;
  }

  const currentPiece =
    value.currentPiece === null || value.currentPiece === undefined
      ? null
      : isPiece(value.currentPiece)
        ? value.currentPiece
        : null;
  if (value.currentPiece !== null && value.currentPiece !== undefined && currentPiece === null) {
    return null;
  }

  if (value.turn !== 0 && value.turn !== 1) {
    return null;
  }
  if (
    value.status !== "active" &&
    value.status !== "won" &&
    value.status !== "draw" &&
    value.status !== "forfeit"
  ) {
    return null;
  }

  const winnerLine =
    value.winnerLine === null || value.winnerLine === undefined
      ? null
      : Array.isArray(value.winnerLine) &&
          value.winnerLine.length === 4 &&
          value.winnerLine.every((square) => Number.isInteger(square) && square >= 0 && square < 16)
        ? (value.winnerLine as number[])
        : null;
  if (value.winnerLine !== null && value.winnerLine !== undefined && winnerLine === null) {
    return null;
  }

  const winnerAttribute =
    value.winnerAttribute === null || value.winnerAttribute === undefined
      ? null
      : ATTRIBUTES.includes(value.winnerAttribute as (typeof ATTRIBUTES)[number])
        ? (value.winnerAttribute as (typeof ATTRIBUTES)[number])
        : null;
  if (
    value.winnerAttribute !== null &&
    value.winnerAttribute !== undefined &&
    winnerAttribute === null
  ) {
    return null;
  }

  const forfeitBy =
    value.forfeitBy === null || value.forfeitBy === undefined
      ? null
      : value.forfeitBy === 0 || value.forfeitBy === 1
        ? value.forfeitBy
        : null;
  if (value.forfeitBy !== null && value.forfeitBy !== undefined && forfeitBy === null) {
    return null;
  }

  if (typeof value.seq !== "number" || !Number.isInteger(value.seq) || value.seq < 0) {
    return null;
  }

  const boardPieces = board.filter((piece): piece is number => piece !== null);
  const allKnownPieces = [...boardPieces, ...remaining, ...(currentPiece === null ? [] : [currentPiece])];
  if (new Set(allKnownPieces).size !== allKnownPieces.length) {
    return null;
  }

  if (value.status === "forfeit") {
    // A forfeit before the opening handoff still has all 16 pieces, while a
    // forfeit during play drops the piece that was waiting to be placed.
    if (allKnownPieces.length !== 15 && allKnownPieces.length !== 16) {
      return null;
    }
  } else if (allKnownPieces.length !== 16) {
    return null;
  }

  const winning = findWinningLine(board);
  if (value.status === "won") {
    if (
      !winning ||
      !winnerLine ||
      JSON.stringify(winnerLine) !== JSON.stringify(winning.line) ||
      winnerAttribute !== winning.attribute
    ) {
      return null;
    }
  } else if (winning || winnerLine !== null || winnerAttribute !== null) {
    return null;
  }

  if (value.status === "draw" && board.some((piece) => piece === null)) {
    return null;
  }
  if (value.status === "forfeit" && forfeitBy === null) {
    return null;
  }
  if (value.status !== "forfeit" && forfeitBy !== null) {
    return null;
  }

  return {
    board: board as Array<number | null>,
    remaining: remaining as number[],
    currentPiece,
    turn: value.turn as 0 | 1,
    status: value.status as GameState["status"],
    winnerLine,
    winnerAttribute,
    forfeitBy,
    seq: value.seq,
  };
}

export function parseGameMeta(value: unknown): GameMeta | null {
  if (!isRecord(value)) {
    return null;
  }

  if (!isNonEmptyString(value.id)) {
    return null;
  }
  if (!isNonEmptyString(value.playerA) || !isNonEmptyString(value.playerB)) {
    return null;
  }
  if (!isNonEmptyString(value.gameSalt) || !isNonEmptyString(value.genesisHash)) {
    return null;
  }
  if (!isNonEmptyString(value.createdAt) || !isNonEmptyString(value.updatedAt)) {
    return null;
  }
  if (typeof value.lastSeq !== "number" || !Number.isInteger(value.lastSeq) || value.lastSeq < 0) {
    return null;
  }
  if (!isNonEmptyString(value.lastHash)) {
    return null;
  }
  if (value.closedAt !== null && value.closedAt !== undefined && !isNonEmptyString(value.closedAt)) {
    return null;
  }
  if (
    value.keyShare !== null &&
    value.keyShare !== undefined &&
    !isNonEmptyString(value.keyShare)
  ) {
    return null;
  }

  return {
    id: value.id,
    playerA: value.playerA,
    playerB: value.playerB,
    gameSalt: value.gameSalt,
    genesisHash: value.genesisHash,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    lastSeq: value.lastSeq,
    lastHash: value.lastHash,
    closedAt: value.closedAt ?? null,
    keyShare: isNonEmptyString(value.keyShare) ? value.keyShare : null,
    pairToken: isNonEmptyString(value.pairToken) ? value.pairToken : null,
  };
}

function parseContact(value: unknown): Contact | null {
  if (!isRecord(value)) {
    return null;
  }
  if (!isNonEmptyString(value.pubkey) || !isNonEmptyString(value.name)) {
    return null;
  }

  return {
    pubkey: value.pubkey,
    name: value.name.trim(),
    fingerprint: isNonEmptyString(value.fingerprint) ? value.fingerprint : "",
    ...(isKemPublicKey(value.kem) ? { kem: value.kem } : {}),
    ...(isNonEmptyString(value.pairToken) ? { pairToken: value.pairToken } : {}),
  };
}

export function parseCachedHistory(
  value: unknown,
  state: GameState,
): GameState[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }

  const history: GameState[] = [];
  for (const item of value) {
    const parsed = parseGameState(item);
    if (!parsed) {
      return undefined;
    }
    history.push(parsed);
  }

  return normalizeHistory(history, state);
}

function parseCachedGame(value: unknown, owner: string): CachedGame | null {
  if (!isRecord(value)) {
    return null;
  }

  const meta = parseGameMeta(value.meta);
  if (!meta) {
    return null;
  }
  if (meta.playerA !== owner && meta.playerB !== owner) {
    return null;
  }

  const state = parseGameState(value.state);
  if (!state) {
    return null;
  }
  const history = parseCachedHistory(value.history, state);

  const peer = peerPubkeyFor(meta, owner);
  const myIndex = playerIndexFor(meta, owner);
  if (value.peer !== undefined && value.peer !== peer) {
    return null;
  }
  if (value.myIndex !== undefined && value.myIndex !== myIndex) {
    return null;
  }
  if (!isNonEmptyString(value.peerName)) {
    return null;
  }

  const resultAcknowledgedAt =
    typeof value.resultAcknowledgedAt === "string" && value.resultAcknowledgedAt.trim()
      ? value.resultAcknowledgedAt
      : null;

  return {
    meta,
    state,
    ...(history ? { history } : {}),
    myIndex,
    peer,
    peerName: value.peerName.trim(),
    fingerprint: isNonEmptyString(value.fingerprint) ? value.fingerprint : "",
    resultAcknowledgedAt,
  };
}

export function createBackupPayload(
  identity: StoredIdentity,
  contacts: Contact[],
  games: CachedGame[],
): IdentityBackup {
  return {
    version: 3,
    publicKeyId: identity.publicKeyId,
    publicJwk: identity.publicJwk,
    privateJwk: identity.privateJwk,
    fingerprint: identity.fingerprint,
    displayName: identity.displayName,
    createdAt: identity.createdAt,
    v: identity.v,
    sigSuite: identity.sigSuite,
    kemSuites: identity.kemSuites,
    kem: identity.kem,
    contacts,
    // Active games can be restored from the relay. Device-only archives are
    // carried in the backup so they can be copied to another device.
    games: games.filter((game) => game.state.status !== "active" || Boolean(game.meta.closedAt)),
  };
}

export function backupFileName(displayName: string, now = new Date()): string {
  const label = displayName
    .normalize("NFKC")
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.\s]+|[-.\s]+$/g, "")
    .slice(0, 48)
    .replace(/[-.\s]+$/g, "");
  return `tetractoe-backup-${label ? `${label}-` : ""}${now.toISOString().slice(0, 10)}.json`;
}

export function parseBackup(input: string): ParsedBackup {
  const parsed = JSON.parse(input) as unknown;
  if (!isRecord(parsed)) {
    throw new Error("Backup must be a JSON object.");
  }

  if (!isRecord(parsed.publicJwk) || !isRecord(parsed.privateJwk)) {
    throw new Error("Backup is missing required fields.");
  }
  if (typeof parsed.displayName !== "string" || !parsed.displayName.trim()) {
    throw new Error("Backup is missing a display name.");
  }

  const publicJwk = parsed.publicJwk as JsonWebKey;
  const privateJwk = parsed.privateJwk as JsonWebKey;
  const owner =
    typeof parsed.publicKeyId === "string" && parsed.publicKeyId.trim()
      ? parsed.publicKeyId
      : publicKeyId(publicJwk);

  const contacts = Array.isArray(parsed.contacts)
    ? parsed.contacts
        .map(parseContact)
        .filter((contact): contact is Contact => contact !== null)
    : undefined;

  const games = Array.isArray(parsed.games)
    ? parsed.games
        .map((game) => parseCachedGame(game, owner))
        .filter((game): game is CachedGame => game !== null)
    : [];

  return {
    publicKeyId: typeof parsed.publicKeyId === "string" ? parsed.publicKeyId : undefined,
    publicJwk,
    privateJwk,
    displayName: parsed.displayName.trim(),
    createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : undefined,
    v: parsed.v === 2 ? 2 : parsed.v === 1 ? 1 : undefined,
    sigSuite: isSigSuite(parsed.sigSuite) ? parsed.sigSuite : undefined,
    kemSuites: parseKemSuites(parsed.kemSuites),
    kem: parseKemKeyPair(parsed.kem),
    contacts,
    games,
  };
}
