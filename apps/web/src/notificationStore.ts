import type { CachedGame } from "./storage";

interface NotificationGameRecord {
  gameId: string;
  peerName: string;
  updatedAt: string;
}

const DB_NAME = "tetralattice-notifications";
const DB_VERSION = 1;
const STORE_NAME = "games";

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) {
    return databasePromise;
  }

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "gameId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return databasePromise;
}

/** A name the service worker may display instead of the generic opponent text. */
function usablePeerName(name: string | null | undefined): string | null {
  const trimmed = name?.trim() ?? "";
  if (!trimmed || trimmed === "your opponent") {
    return null;
  }
  return trimmed;
}

/**
 * Keep a small local game-id-to-opponent-name index for the push service
 * worker. The relay never sees these names; the worker only reads what this
 * device already decrypted and cached.
 */
export async function saveNotificationGames(
  games: Array<Pick<CachedGame, "meta" | "peerName">>,
): Promise<void> {
  const records: NotificationGameRecord[] = [];
  const updatedAt = new Date().toISOString();
  for (const game of games) {
    const peerName = usablePeerName(game.peerName);
    if (peerName) {
      records.push({ gameId: game.meta.id, peerName, updatedAt });
    }
  }

  if (records.length === 0) {
    return;
  }

  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    for (const record of records) {
      store.put(record);
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}
