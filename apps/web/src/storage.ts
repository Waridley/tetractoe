import type { Identity } from "@tetralattice/crypto";
import type { GameState } from "@tetralattice/rules";
import type { GameMeta } from "./api";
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

const DB_NAME = "tetralattice";
const STORE_NAME = "kv";
const IDENTITY_KEY = "identity";
const CONTACTS_KEY = "contacts";
const GAMES_KEY = "games";

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) {
    return databasePromise;
  }

  databasePromise = new Promise((resolve, reject) => {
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

  return databasePromise;
}

async function getValue<T>(key: string): Promise<T | undefined> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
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

export async function requestPersistentStorage(): Promise<void> {
  if (navigator.storage?.persist) {
    try {
      await navigator.storage.persist();
    } catch {
      // Storage persistence is best-effort.
    }
  }
}
