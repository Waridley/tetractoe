export interface LegacyKeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

// Browser storage names used before the Tetractoe rename. They only exist to
// migrate data from installs of the old build.
const LEGACY_LOCAL_STORAGE_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["tetralattice-settings", "tetractoe-settings"],
  ["tetralattice-decline-duration", "tetractoe-decline-duration"],
  ["tetralattice-sent-remote-move", "tetractoe-sent-remote-move"],
  ["tetralattice-notification-prompt-handled", "tetractoe-notification-prompt-handled"],
];

/**
 * Copy settings and notification flags from the old names. Existing values
 * under the current names win, so a player who already reconfigured the new
 * build is not overwritten.
 */
export function migrateLegacyLocalStorage(
  storage: LegacyKeyValueStorage = window.localStorage,
): void {
  for (const [legacyKey, currentKey] of LEGACY_LOCAL_STORAGE_KEYS) {
    try {
      if (storage.getItem(currentKey) === null) {
        const value = storage.getItem(legacyKey);
        if (value !== null) {
          storage.setItem(currentKey, value);
          storage.removeItem(legacyKey);
        }
      }
    } catch {
      // Settings are a convenience; never block startup on storage errors.
    }
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openLegacyDatabase(name: string, storeName: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let created = false;
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => {
      created = true;
    };
    request.onsuccess = () => {
      const database = request.result;
      if (created || !database.objectStoreNames.contains(storeName)) {
        database.close();
        if (created) {
          indexedDB.deleteDatabase(name);
        }
        resolve(null);
        return;
      }
      resolve(database);
    };
    request.onerror = () => resolve(null);
  });
}

export interface LegacyDatabaseMigration {
  legacyName: string;
  storeName: string;
  /** Keys whose legacy value should replace an existing current value. */
  preferLegacyKeys?: ReadonlySet<string>;
}

/**
 * Copy records missing from the current database into it. The old database is
 * deleted only when every record was copied; if both builds have data, it is
 * left in place so nothing is lost.
 */
export async function migrateLegacyDatabase(
  current: IDBDatabase,
  { legacyName, storeName, preferLegacyKeys }: LegacyDatabaseMigration,
): Promise<void> {
  const legacy = await openLegacyDatabase(legacyName, storeName);
  if (!legacy) {
    return;
  }

  let copiedEverything = true;
  try {
    const [legacyKeys, currentKeys] = await Promise.all([
      requestResult(legacy.transaction(storeName, "readonly").objectStore(storeName).getAllKeys()),
      requestResult(current.transaction(storeName, "readonly").objectStore(storeName).getAllKeys()),
    ]);
    const existing = new Set(currentKeys.map((key) => String(key)));

    for (const key of legacyKeys) {
      if (existing.has(String(key)) && !preferLegacyKeys?.has(String(key))) {
        copiedEverything = false;
        continue;
      }
      const value = await requestResult(
        legacy.transaction(storeName, "readonly").objectStore(storeName).get(key),
      );
      await new Promise<void>((resolve, reject) => {
        const transaction = current.transaction(storeName, "readwrite");
        const store = transaction.objectStore(storeName);
        if (store.keyPath === null) {
          store.put(value, key);
        } else {
          store.put(value);
        }
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
    }
  } catch {
    copiedEverything = false;
  } finally {
    legacy.close();
  }

  if (copiedEverything) {
    indexedDB.deleteDatabase(legacyName);
  }
}
