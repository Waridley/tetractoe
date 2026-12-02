import type { Identity } from "@tetractoe/crypto";
import type { GameState } from "@tetractoe/rules";
import type { GameMeta } from "./api";
import { migrateLegacyDatabase } from "./legacy";
import { saveNotificationGames } from "./notificationStore";

export interface StoredIdentity extends Identity {
  displayName: string;
  createdAt: string;
}

export interface Contact {
  pubkey: string;
  name: string;
  fingerprint: string;
}

export interface CachedGame {
  meta: GameMeta;
  state: GameState;
  myIndex: 0 | 1;
  peer: string;
  peerName: string;
  fingerprint: string;
  resultAcknowledgedAt?: string | null;
}

interface GameCache {
  owner: string;
  games: CachedGame[];
  savedAt: string;
}

interface DeletedGameCache {
  owner: string;
  ids: string[];
  savedAt: string;
}

interface RemovedContactCache {
  owner: string;
  pubkeys: string[];
  savedAt: string;
}

const DB_NAME = "tetractoe";
const LEGACY_DB_NAME = "tetralattice";
const STORE_NAME = "kv";
const IDENTITY_KEY = "identity";
const CONTACTS_KEY = "contacts";
const GAMES_KEY = "games";
const DELETED_GAMES_KEY = "deletedGames";
const REMOVED_CONTACTS_KEY = "removedContacts";

let databasePromise: Promise<IDBDatabase> | null = null;

function openCurrentDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readValueFrom<T>(database: IDBDatabase, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

function openDatabase(): Promise<IDBDatabase> {
  if (!databasePromise) {
    databasePromise = (async () => {
      const database = await openCurrentDatabase();
      try {
        const currentIdentity = await readValueFrom<StoredIdentity>(database, IDENTITY_KEY);
        const cachedGames = await readValueFrom<GameCache>(database, GAMES_KEY);
        const currentHasGames = Boolean(
          currentIdentity &&
            cachedGames?.owner === currentIdentity.publicKeyId &&
            cachedGames.games.length > 0,
        );
        await migrateLegacyDatabase(database, {
          legacyName: LEGACY_DB_NAME,
          storeName: STORE_NAME,
          // A fresh identity created by the renamed build should not hide the
          // player's real identity. If the new identity already has games,
          // leave it alone and keep the legacy database for recovery.
          preferLegacyKeys:
            currentIdentity && !currentHasGames ? new Set([IDENTITY_KEY]) : undefined,
        });
      } catch {
        // Keep the current data usable even if the legacy copy fails.
      }
      return database;
    })();
  }

  return databasePromise;
}

async function getValue<T>(key: string): Promise<T | undefined> {
  const database = await openDatabase();
  return readValueFrom<T>(database, key);
}

async function setValue(key: string, value: unknown): Promise<void> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(value, key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function loadIdentity(): Promise<StoredIdentity | undefined> {
  return getValue<StoredIdentity>(IDENTITY_KEY);
}

export async function saveIdentity(identity: StoredIdentity): Promise<void> {
  await setValue(IDENTITY_KEY, identity);
}

export async function loadContacts(): Promise<Contact[]> {
  return (await getValue<Contact[]>(CONTACTS_KEY)) ?? [];
}

export async function saveContacts(contacts: Contact[]): Promise<void> {
  await setValue(CONTACTS_KEY, contacts);
}

export async function loadCachedGames(owner: string): Promise<CachedGame[]> {
  const cache = await getValue<GameCache>(GAMES_KEY);
  if (!cache || cache.owner !== owner) {
    return [];
  }
  return cache.games ?? [];
}

export async function saveCachedGames(owner: string, games: CachedGame[]): Promise<void> {
  await setValue(GAMES_KEY, {
    owner,
    games,
    savedAt: new Date().toISOString(),
  });

  try {
    await saveNotificationGames(games);
  } catch {
    // Notification labels are a convenience; never fail the game cache for them.
  }
}

export async function saveCachedGame(owner: string, game: CachedGame): Promise<void> {
  const games = await loadCachedGames(owner);
  const next = games.filter((item) => item.meta.id !== game.meta.id);
  next.push(game);
  await saveCachedGames(owner, next);
}

export async function loadCachedGame(owner: string, gameId: string): Promise<CachedGame | null> {
  const games = await loadCachedGames(owner);
  return games.find((item) => item.meta.id === gameId) ?? null;
}

export async function loadDeletedGameIds(owner: string): Promise<string[]> {
  const cache = await getValue<DeletedGameCache>(DELETED_GAMES_KEY);
  if (!cache || cache.owner !== owner) {
    return [];
  }
  return cache.ids ?? [];
}

export async function saveDeletedGameIds(owner: string, ids: string[]): Promise<void> {
  await setValue(DELETED_GAMES_KEY, {
    owner,
    ids,
    savedAt: new Date().toISOString(),
  });
}

/**
 * Contacts are normally rebuilt from game participants on every refresh. A
 * deleted contact is remembered here so the contact book does not silently
 * re-add that player while their games are still listed.
 */
export async function loadRemovedContacts(owner: string): Promise<string[]> {
  const cache = await getValue<RemovedContactCache>(REMOVED_CONTACTS_KEY);
  if (!cache || cache.owner !== owner) {
    return [];
  }
  return cache.pubkeys ?? [];
}

export async function saveRemovedContacts(owner: string, pubkeys: string[]): Promise<void> {
  await setValue(REMOVED_CONTACTS_KEY, {
    owner,
    pubkeys,
    savedAt: new Date().toISOString(),
  });
}

export async function requestPersistentStorage(): Promise<void> {
  if (navigator.storage?.persist) {
    try {
      await navigator.storage.persist();
    } catch {
      // Storage persistence is best-effort.
    }
  }
}
