import { isKemPublicKey, type Identity } from "@tetractoe/crypto";
import type { GameState } from "@tetractoe/rules";
import type { GameMeta, InviteProof } from "./api";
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
  /** Advertised ML-KEM-768 public key, when the contact's browser supports it. */
  kem?: string;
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
  /**
   * Set on a locally prepared rematch game until the opener's first handoff
   * creates it on the relay. Holds the finished game it replaces.
   */
  pendingRematchOf?: string;
  /**
   * Set on a locally prepared new game until the opener's first handoff. The
   * invite proof is retained when the game began from an invite link.
   */
  pendingMatch?: {
    inviteProof?: InviteProof;
  };
}

interface GameCache {
  owner: string;
  games: CachedGame[];
  savedAt: string;
}

interface ContactCache {
  owner: string;
  contacts: Contact[];
  savedAt: string;
}

export interface RemovedContactEntry {
  pubkey: string;
  removedAt: string;
}

interface RemovedContactCache {
  owner: string;
  entries: RemovedContactEntry[];
  savedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Normalizes a stored contact list, dropping malformed entries. The returned
 * value is independent of the storage format so it can be unit-tested without
 * IndexedDB.
 */
export function parseContactList(value: unknown): Contact[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const contacts: Contact[] = [];
  for (const item of value) {
    if (!isRecord(item) || !isNonEmptyString(item.pubkey) || !isNonEmptyString(item.name)) {
      continue;
    }
    contacts.push({
      pubkey: item.pubkey,
      name: item.name.trim(),
      fingerprint: typeof item.fingerprint === "string" ? item.fingerprint : "",
      ...(isKemPublicKey(item.kem) ? { kem: item.kem } : {}),
      ...(isNonEmptyString(item.pairToken) ? { pairToken: item.pairToken } : {}),
    });
  }
  return contacts;
}

/**
 * Contacts are scoped to the identity that produced them. A raw array is the
 * legacy unscoped format and is never adopted implicitly; boot calls
 * `migrateLegacyContacts` for the stored identity instead.
 */
export function contactsForOwner(value: unknown, owner: string): Contact[] {
  if (!owner || !isRecord(value) || value.owner !== owner) {
    return [];
  }
  return parseContactList(value.contacts);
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

export async function loadContacts(owner: string): Promise<Contact[]> {
  return contactsForOwner(await getValue<unknown>(CONTACTS_KEY), owner);
}

export async function saveContacts(owner: string, contacts: Contact[]): Promise<void> {
  await setValue(CONTACTS_KEY, {
    owner,
    contacts,
    savedAt: new Date().toISOString(),
  } satisfies ContactCache);
}

/**
 * Rewrites the legacy unscoped contact array once, assigning it to the stored
 * identity. If the value is already scoped or missing, this does nothing.
 */
export async function migrateLegacyContacts(owner: string): Promise<void> {
  if (!owner) {
    return;
  }
  const stored = await getValue<unknown>(CONTACTS_KEY);
  if (!Array.isArray(stored)) {
    return;
  }
  await saveContacts(owner, parseContactList(stored));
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

export async function removeCachedGame(owner: string, gameId: string): Promise<void> {
  const games = await loadCachedGames(owner);
  const next = games.filter((item) => item.meta.id !== gameId);
  if (next.length !== games.length) {
    await saveCachedGames(owner, next);
  }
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
 * Removed contacts are tracked per identity with a removal time. A game created
 * after the removal re-adds the contact; an older game does not.
 *
 * Older builds stored a plain `pubkeys` array. Those entries are migrated using
 * the cache's `savedAt` (or the current time when it is missing).
 */
export function removedEntriesForOwner(
  value: unknown,
  owner: string,
  now: Date = new Date(),
): RemovedContactEntry[] {
  if (!owner || !isRecord(value) || value.owner !== owner) {
    return [];
  }

  if (Array.isArray(value.entries)) {
    const entries: RemovedContactEntry[] = [];
    for (const item of value.entries) {
      if (!isRecord(item) || !isNonEmptyString(item.pubkey)) {
        continue;
      }
      entries.push({
        pubkey: item.pubkey,
        removedAt: isNonEmptyString(item.removedAt) ? item.removedAt : now.toISOString(),
      });
    }
    return entries;
  }

  if (Array.isArray(value.pubkeys)) {
    const removedAt = isNonEmptyString(value.savedAt) ? value.savedAt : now.toISOString();
    return value.pubkeys
      .filter(isNonEmptyString)
      .map((pubkey) => ({ pubkey, removedAt }));
  }

  return [];
}

export async function loadRemovedContacts(owner: string): Promise<RemovedContactEntry[]> {
  return removedEntriesForOwner(await getValue<unknown>(REMOVED_CONTACTS_KEY), owner);
}

export async function saveRemovedContacts(
  owner: string,
  entries: RemovedContactEntry[],
): Promise<void> {
  await setValue(REMOVED_CONTACTS_KEY, {
    owner,
    entries,
    savedAt: new Date().toISOString(),
  } satisfies RemovedContactCache);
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
