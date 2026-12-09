import type { Identity } from "@tetractoe/crypto";
import type { GameState } from "@tetractoe/rules";
import type { GameMeta } from "./api";
import { mergeHistory } from "./history";
import type { StatsStore } from "./stats";
import { saveNotificationGames } from "./notificationStore";

export interface StoredIdentity extends Identity {
  displayName: string;
  createdAt: string;
}

export interface NotificationPreferences {
  nudgeNotifications: boolean;
}

const NOTIFICATION_PREFERENCES_KEY = "notification-preferences";

export async function loadNotificationPreferences(): Promise<NotificationPreferences> {
  const stored = await getValue<Partial<NotificationPreferences>>(
    NOTIFICATION_PREFERENCES_KEY,
  );
  return {
    nudgeNotifications:
      typeof stored?.nudgeNotifications === "boolean" ? stored.nudgeNotifications : true,
  };
}

export async function saveNotificationPreferences(
  preferences: NotificationPreferences,
): Promise<void> {
  await setValue(NOTIFICATION_PREFERENCES_KEY, preferences);
}

export interface Contact {
  pubkey: string;
  name: string;
  fingerprint: string;
  /** Proof of a two-sided game with this contact, refreshed from game metadata. */
  pairToken?: string | null;
}

export interface CachedGame {
  meta: GameMeta;
  state: GameState;
  /**
   * Every locally known state in the game, oldest first. This is device-only
   * data: move history is never posted to the relay, but it is carried in
   * backups and contact exports so it survives a new device or a relay purge.
   */
  history?: GameState[];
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

interface RemovedContactCache {
  owner: string;
  pubkeys: string[];
  savedAt: string;
}

const DB_NAME = "tetractoe";
const STORE_NAME = "kv";
const IDENTITY_KEY = "identity";
const CONTACTS_KEY = "contacts";
const GAMES_KEY = "games";
const LEGACY_DELETED_GAMES_KEY = "deletedGames";
const LEGACY_DISMISSED_UNREADABLE_GAMES_KEY = "dismissedUnreadableGames";
const REMOVED_CONTACTS_KEY = "removedContacts";
const STATS_KEY = "stats";

let databasePromise: Promise<IDBDatabase> | null = null;
let gamesCacheRevision = 0;

export function getGamesCacheRevision(): number {
  return gamesCacheRevision;
}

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

async function removeValue(key: string): Promise<void> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(key);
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
  gamesCacheRevision += 1;

  try {
    await saveNotificationGames(games);
  } catch {
    // Notification labels are a convenience; never fail the game cache for them.
  }
}

export async function saveCachedGame(owner: string, game: CachedGame): Promise<void> {
  const games = await loadCachedGames(owner);
  const existing = games.find((item) => item.meta.id === game.meta.id);
  const history = mergeHistory(existing?.history, game.history, game.state);
  const next = games.filter((item) => item.meta.id !== game.meta.id);
  next.push(history ? { ...game, history } : game);
  await saveCachedGames(owner, next);
}

export async function loadCachedGame(owner: string, gameId: string): Promise<CachedGame | null> {
  const games = await loadCachedGames(owner);
  return games.find((item) => item.meta.id === gameId) ?? null;
}

/**
 * Removes the pre-server-side deletion marker key. Those markers are not
 * trusted because they could hide the wrong games; games they named come back
 * from the relay unless the relay has purged them.
 */
export async function clearLegacyDeletedGames(): Promise<void> {
  await removeValue(LEGACY_DELETED_GAMES_KEY);
}

/**
 * Older builds let players dismiss the unreadable-games prompt indefinitely.
 * Dismissals now only last until the app is reopened, so discard the old
 * record instead of honoring it.
 */
export async function clearLegacyDismissedUnreadableGames(): Promise<void> {
  await removeValue(LEGACY_DISMISSED_UNREADABLE_GAMES_KEY);
}

/**
 * Player and contact statistics are kept on this device only. They are
 * derived from decrypted games and never sent to the relay.
 */
export async function loadStatsStore(owner: string): Promise<StatsStore> {
  const store = await getValue<StatsStore>(STATS_KEY);
  if (!store || store.owner !== owner) {
    return { owner, games: {}, savedAt: new Date().toISOString() };
  }
  return store;
}

export async function saveStatsStore(owner: string, store: StatsStore): Promise<void> {
  await setValue(STATS_KEY, {
    owner,
    games: store.games,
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
