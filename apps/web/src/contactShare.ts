import {
  decryptContactShare,
  encryptContactShare,
  fingerprintFromJwk,
  isKemPublicKey,
  publicKeyId,
  type ContactShareEnvelope,
} from "@tetractoe/crypto";
import { ATTRIBUTES } from "@tetractoe/rules";
import { parseCachedHistory, parseGameMeta, parseGameState } from "./backup";
import { peerPubkeyFor, playerIndexFor } from "./game";
import { mergeHistory } from "./history";
import {
  normalizeStatsTimestamp,
  recordGames,
  type GameStatsRecord,
  type PlayerStats,
  type StatsStore,
} from "./stats";
import {
  loadCachedGames,
  loadContacts,
  loadRemovedContacts,
  loadStatsStore,
  saveCachedGames,
  saveContacts,
  saveRemovedContacts,
  saveStatsStore,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "./storage";

export interface ContactShareSummary {
  publicKeyId: string;
  displayName: string;
  fingerprint: string;
  /** Public key material only; the payload is already end-to-end encrypted. */
  kem?: string;
}

export interface ContactSharePayload {
  version: 1;
  kind: "tetractoe-contact-export";
  sharedAt: string;
  sender: ContactShareSummary;
  contact: ContactShareSummary;
  games: CachedGame[];
  stats: GameStatsRecord[];
  /** Proof of the pair relationship, so a restored device can play without a new invite. */
  pairToken?: string;
}

export interface ReadContactShare {
  encrypted: boolean;
  payload: ContactSharePayload;
}

export interface AppliedContactShare {
  sender: ContactShareSummary;
  contacts: Contact[];
  importedGames: number;
  importedStats: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseCountArray(value: unknown, length: number): number[] | null {
  if (!Array.isArray(value) || value.length !== length) {
    return null;
  }
  if (!value.every(isCount)) {
    return null;
  }
  return value as number[];
}

function parsePlayerStats(value: unknown): PlayerStats | null {
  if (!isRecord(value)) {
    return null;
  }

  const scalarKeys = [
    "gamesPlayed",
    "completedGames",
    "wins",
    "losses",
    "draws",
    "forfeitWins",
    "forfeitLosses",
    "moves",
    "handoffs",
    "openings",
  ] as const;
  for (const key of scalarKeys) {
    if (!isCount(value[key])) {
      return null;
    }
  }

  const chosenPieces = parseCountArray(value.chosenPieces, 16);
  const receivedPieces = parseCountArray(value.receivedPieces, 16);
  const placedPieces = parseCountArray(value.placedPieces, 16);
  const placedSquares = parseCountArray(value.placedSquares, 16);
  const movesBySquare = parseCountArray(value.movesBySquare, 16);
  if (
    !chosenPieces ||
    !receivedPieces ||
    !placedPieces ||
    !placedSquares ||
    !movesBySquare
  ) {
    return null;
  }

  if (!Array.isArray(value.pieceSquare) || value.pieceSquare.length !== 16) {
    return null;
  }
  const pieceSquare: number[][] = [];
  for (const row of value.pieceSquare) {
    const parsed = parseCountArray(row, 16);
    if (!parsed) {
      return null;
    }
    pieceSquare.push(parsed);
  }

  if (!isRecord(value.winsByAttribute)) {
    return null;
  }
  const winsByAttribute = {
    color: value.winsByAttribute.color,
    size: value.winsByAttribute.size,
    shape: value.winsByAttribute.shape,
    fill: value.winsByAttribute.fill,
  };
  for (const attribute of ATTRIBUTES) {
    if (!isCount(winsByAttribute[attribute])) {
      return null;
    }
  }

  return {
    gamesPlayed: value.gamesPlayed as number,
    completedGames: value.completedGames as number,
    wins: value.wins as number,
    losses: value.losses as number,
    draws: value.draws as number,
    forfeitWins: value.forfeitWins as number,
    forfeitLosses: value.forfeitLosses as number,
    moves: value.moves as number,
    handoffs: value.handoffs as number,
    openings: value.openings as number,
    chosenPieces,
    receivedPieces,
    placedPieces,
    placedSquares,
    movesBySquare,
    pieceSquare,
    winsByAttribute: winsByAttribute as PlayerStats["winsByAttribute"],
  };
}

function parseStatsRecord(value: unknown): GameStatsRecord | null {
  if (!isRecord(value)) {
    return null;
  }
  if (!isNonEmptyString(value.gameId) || !isNonEmptyString(value.peer)) {
    return null;
  }
  if (value.myIndex !== 0 && value.myIndex !== 1) {
    return null;
  }
  if (!isCount(value.seq) || typeof value.exact !== "boolean") {
    return null;
  }
  if (!Array.isArray(value.players) || value.players.length !== 2) {
    return null;
  }
  const first = parsePlayerStats(value.players[0]);
  const second = parsePlayerStats(value.players[1]);
  if (!first || !second) {
    return null;
  }

  return {
    gameId: value.gameId,
    peer: value.peer,
    myIndex: value.myIndex,
    seq: value.seq,
    exact: value.exact,
    savedAt: normalizeStatsTimestamp(value.savedAt),
    players: [first, second],
  };
}

async function parseSummary(value: unknown): Promise<ContactShareSummary | null> {
  if (!isRecord(value)) {
    return null;
  }
  if (!isNonEmptyString(value.publicKeyId) || !isNonEmptyString(value.displayName)) {
    return null;
  }

  let publicJwk: JsonWebKey;
  try {
    publicJwk = JSON.parse(value.publicKeyId) as JsonWebKey;
  } catch {
    return null;
  }
  if (!isRecord(publicJwk) || publicKeyId(publicJwk) !== value.publicKeyId) {
    return null;
  }

  const fingerprint = isNonEmptyString(value.fingerprint)
    ? value.fingerprint.trim()
    : await fingerprintFromJwk(publicJwk);

  return {
    publicKeyId: value.publicKeyId,
    displayName: value.displayName.trim(),
    fingerprint,
    ...(isKemPublicKey(value.kem) ? { kem: value.kem } : {}),
  };
}

async function parseContactSharePayload(value: unknown): Promise<ContactSharePayload> {
  if (!isRecord(value) || value.version !== 1 || value.kind !== "tetractoe-contact-export") {
    throw new Error("This is not a game history file.");
  }

  const sender = await parseSummary(value.sender);
  const contact = await parseSummary(value.contact);
  if (!sender || !contact || sender.publicKeyId === contact.publicKeyId) {
    throw new Error("This game history file is not valid.");
  }

  if (!Array.isArray(value.games) || !Array.isArray(value.stats)) {
    throw new Error("This game history file is not valid.");
  }

  const gamesById = new Map<string, CachedGame>();
  for (const raw of value.games) {
    if (!isRecord(raw)) {
      continue;
    }
    const meta = parseGameMeta(raw.meta);
    const state = parseGameState(raw.state);
    if (!meta || !state) {
      continue;
    }
    const history = parseCachedHistory(raw.history, state);

    const isSenderPlayer =
      meta.playerA === sender.publicKeyId || meta.playerB === sender.publicKeyId;
    const isContactPlayer =
      meta.playerA === contact.publicKeyId || meta.playerB === contact.publicKeyId;
    if (!isSenderPlayer || !isContactPlayer) {
      continue;
    }
    if (state.seq !== meta.lastSeq) {
      continue;
    }

    const myIndex = playerIndexFor(meta, sender.publicKeyId);
    const existing = gamesById.get(meta.id);
    if (existing && existing.state.seq > state.seq) {
      continue;
    }

    const mergedHistory = mergeHistory(existing?.history, history, state);
    gamesById.set(meta.id, {
      meta,
      state,
      ...(mergedHistory ? { history: mergedHistory } : {}),
      myIndex,
      peer: contact.publicKeyId,
      peerName: contact.displayName,
      fingerprint: contact.fingerprint,
      resultAcknowledgedAt:
        typeof raw.resultAcknowledgedAt === "string" && raw.resultAcknowledgedAt.trim()
          ? raw.resultAcknowledgedAt
          : meta.reviewedAt ?? null,
    });
  }

  const games = [...gamesById.values()];
  const stats: GameStatsRecord[] = [];
  for (const raw of value.stats) {
    const record = parseStatsRecord(raw);
    if (!record) {
      continue;
    }
    const game = gamesById.get(record.gameId);
    if (!game) {
      continue;
    }
    if (record.peer !== contact.publicKeyId) {
      continue;
    }
    if (record.myIndex !== game.myIndex || record.seq !== game.state.seq) {
      continue;
    }
    stats.push(record);
  }

  return {
    version: 1,
    kind: "tetractoe-contact-export",
    sharedAt: isNonEmptyString(value.sharedAt) ? value.sharedAt : new Date().toISOString(),
    sender,
    contact,
    games,
    stats,
    ...(isNonEmptyString(value.pairToken) ? { pairToken: value.pairToken } : {}),
  };
}

function sanitizeFileLabel(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.\s]+|[-.\s]+$/g, "")
    .slice(0, 48)
    .replace(/[-.\s]+$/g, "");
}

export function contactShareFileName(
  senderName: string,
  contactName: string,
  now = new Date(),
): string {
  const sender = sanitizeFileLabel(senderName);
  const contact = sanitizeFileLabel(contactName);
  const label = [sender, contact].filter(Boolean).join("-with-");
  return `tetractoe-games-${label ? `${label}-` : ""}${now.toISOString().slice(0, 10)}.json`;
}

export function sharedContactShareFileName(
  senderName: string,
  contactName: string,
  now = new Date(),
): string {
  return contactShareFileName(senderName, contactName, now).replace(
    "tetractoe-games-",
    "tetractoe-shared-games-",
  );
}

export async function buildContactSharePayload(
  identity: StoredIdentity,
  contact: Contact,
  games: CachedGame[],
  statsStore: StatsStore,
): Promise<ContactSharePayload> {
  const contactFingerprint =
    contact.fingerprint || (await fingerprintFromJwk(JSON.parse(contact.pubkey) as JsonWebKey));

  const exportedGames = games
    .filter(
      (game) =>
        game.peer === contact.pubkey &&
        (game.meta.playerA === contact.pubkey || game.meta.playerB === contact.pubkey),
    )
    .map((game) => ({ ...game, peerName: contact.name, fingerprint: contactFingerprint }));

  const exportedIds = new Set(exportedGames.map((game) => game.meta.id));
  const exportedStats = Object.values(statsStore.games).filter(
    (record) => record.peer === contact.pubkey && exportedIds.has(record.gameId),
  );

  return {
    version: 1,
    kind: "tetractoe-contact-export",
    sharedAt: new Date().toISOString(),
    sender: {
      publicKeyId: identity.publicKeyId,
      displayName: identity.displayName,
      fingerprint: identity.fingerprint,
      ...(identity.kem ? { kem: identity.kem.publicKey } : {}),
    },
    contact: {
      publicKeyId: contact.pubkey,
      displayName: contact.name,
      fingerprint: contactFingerprint,
    },
    games: exportedGames,
    stats: exportedStats,
    ...(contact.pairToken ? { pairToken: contact.pairToken } : {}),
  };
}

export async function createContactShareEnvelope(
  identity: StoredIdentity,
  contact: Contact,
  payload: ContactSharePayload,
): Promise<ContactShareEnvelope> {
  return encryptContactShare(
    identity.privateJwk,
    identity.publicKeyId,
    identity.displayName,
    contact.pubkey,
    JSON.parse(contact.pubkey) as JsonWebKey,
    payload,
    contact.kem,
  );
}

export async function readContactShareFile(
  text: string,
  identity: StoredIdentity,
): Promise<ReadContactShare> {
  const raw = JSON.parse(text) as unknown;
  if (!isRecord(raw)) {
    throw new Error("This is not a game history file.");
  }

  if (raw.kind === "tetractoe-contact-share") {
    const envelope = raw as unknown as ContactShareEnvelope;
    if (envelope.recipientPubkey !== identity.publicKeyId) {
      throw new Error("This game history was sent to a different player.");
    }

    let senderPublicJwk: JsonWebKey;
    try {
      senderPublicJwk = JSON.parse(envelope.senderPubkey) as JsonWebKey;
    } catch {
      throw new Error("This game history file is not valid.");
    }

    const decrypted = await decryptContactShare(
      envelope,
      identity.privateJwk,
      identity.publicKeyId,
      senderPublicJwk,
      identity.kem,
    );
    const payload = await parseContactSharePayload(decrypted);
    if (payload.sender.publicKeyId !== envelope.senderPubkey) {
      throw new Error("This game history file is not valid.");
    }
    return { encrypted: true, payload };
  }

  return {
    encrypted: false,
    payload: await parseContactSharePayload(raw),
  };
}

export async function applyContactShare(
  payload: ContactSharePayload,
  identity: StoredIdentity,
): Promise<AppliedContactShare> {
  if (payload.sender.publicKeyId === identity.publicKeyId) {
    throw new Error("This game history was sent by you, not by another player.");
  }

  const existingGames = await loadCachedGames(identity.publicKeyId);
  const byId = new Map(existingGames.map((game) => [game.meta.id, game]));
  let importedGames = 0;
  let gamesChanged = false;

  for (const source of payload.games) {
    const meta = source.meta;
    const participants =
      (meta.playerA === payload.sender.publicKeyId && meta.playerB === identity.publicKeyId) ||
      (meta.playerB === payload.sender.publicKeyId && meta.playerA === identity.publicKeyId);
    if (!participants) {
      continue;
    }

    const local = byId.get(meta.id);
    if (local && local.state.seq === source.state.seq) {
      // An equally current local copy can still gain history it was missing,
      // for example when this device restored only the final state.
      const history = mergeHistory(local.history, source.history, source.state);
      if (history && history !== local.history) {
        byId.set(meta.id, { ...local, history });
        gamesChanged = true;
      }
      continue;
    }
    if (local && local.state.seq > source.state.seq) {
      continue;
    }

    const history = mergeHistory(local?.history, source.history, source.state);
    byId.set(meta.id, {
      meta,
      state: source.state,
      ...(history ? { history } : {}),
      myIndex: playerIndexFor(meta, identity.publicKeyId),
      peer: peerPubkeyFor(meta, identity.publicKeyId),
      peerName: payload.sender.displayName,
      fingerprint: payload.sender.fingerprint,
      resultAcknowledgedAt:
        source.resultAcknowledgedAt ?? meta.reviewedAt ?? null,
    });
    importedGames += 1;
    gamesChanged = true;
  }

  if (gamesChanged) {
    await saveCachedGames(identity.publicKeyId, [...byId.values()]);
  }

  const statsStore = await loadStatsStore(identity.publicKeyId);
  let importedStats = 0;
  for (const record of payload.stats) {
    const game = byId.get(record.gameId);
    if (!game) {
      continue;
    }

    const myIndex = playerIndexFor(game.meta, identity.publicKeyId);
    // The write time is clamped to the relay-recorded game activity time so a
    // file cannot carry a forged future timestamp.
    const metaSavedAt = normalizeStatsTimestamp(game.meta.updatedAt);
    const savedAt =
      record.savedAt && metaSavedAt && record.savedAt <= metaSavedAt
        ? record.savedAt
        : metaSavedAt || record.savedAt;
    const target: GameStatsRecord = {
      ...record,
      savedAt,
      peer: payload.sender.publicKeyId,
      myIndex,
    };
    const existing = statsStore.games[record.gameId];
    const existingSavedAt = existing?.savedAt ?? "";
    // Import overwrites the local record for a shared game instead of adding
    // to it, so repeated imports and pre-existing records cannot inflate
    // statistics. Stale exports (older sequence) never regress local data.
    const canOverwrite =
      !existing ||
      target.seq > existing.seq ||
      (target.seq === existing.seq &&
        (target.savedAt >= existingSavedAt || (target.exact && !existing.exact)));
    if (!canOverwrite) {
      continue;
    }
    statsStore.games[record.gameId] = target;
    importedStats += 1;
  }

  // Save the imported records before recalculating, so exact imported
  // statistics are not downgraded to approximations.
  if (importedStats > 0) {
    await saveStatsStore(identity.publicKeyId, statsStore);
  }

  // Games without an exported statistics record still get a local
  // approximation from their final state, upgraded to exact when the shared
  // move history is complete.
  if (gamesChanged) {
    const entries = payload.games.flatMap((game) => {
      const local = byId.get(game.meta.id);
      if (!local) {
        return [];
      }
      return [{
        gameId: local.meta.id,
        peer: payload.sender.publicKeyId,
        myIndex: playerIndexFor(local.meta, identity.publicKeyId),
        state: local.state,
        ...(local.history ? { history: local.history } : {}),
        savedAt: local.meta.updatedAt,
      }];
    });
    await recordGames(identity.publicKeyId, entries);
  }

  const contacts = await loadContacts(identity.publicKeyId);
  const existingContact = contacts.find(
    (item) => item.pubkey === payload.sender.publicKeyId,
  );
  const nextContacts = existingContact
    ? contacts.map((item) =>
        item.pubkey === payload.sender.publicKeyId
          ? {
              ...item,
              name: payload.sender.displayName,
              fingerprint: payload.sender.fingerprint,
              ...(payload.sender.kem ? { kem: payload.sender.kem } : {}),
              pairToken: payload.pairToken ?? item.pairToken ?? null,
            }
          : item,
      )
    : [
        ...contacts,
        {
          pubkey: payload.sender.publicKeyId,
          name: payload.sender.displayName,
          fingerprint: payload.sender.fingerprint,
          ...(payload.sender.kem ? { kem: payload.sender.kem } : {}),
          ...(payload.pairToken ? { pairToken: payload.pairToken } : {}),
        },
      ];
  await saveContacts(identity.publicKeyId, nextContacts);

  try {
    const removed = await loadRemovedContacts(identity.publicKeyId);
    if (removed.some((entry) => entry.pubkey === payload.sender.publicKeyId)) {
      await saveRemovedContacts(
        identity.publicKeyId,
        removed.filter((entry) => entry.pubkey !== payload.sender.publicKeyId),
      );
    }
  } catch {
    // Re-adding the contact already succeeded; the removal guard is best-effort.
  }

  return {
    sender: payload.sender,
    contacts: nextContacts,
    importedGames,
    importedStats,
  };
}
