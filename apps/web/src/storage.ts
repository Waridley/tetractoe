import type { Identity } from "@tetralattice/crypto";

export interface StoredIdentity extends Identity {
  displayName: string;
  createdAt: string;
}

export interface Contact {
  pubkey: string;
  name: string;
  fingerprint: string;
}

const DB_NAME = "tetralattice";
const STORE_NAME = "kv";
const IDENTITY_KEY = "identity";
const CONTACTS_KEY = "contacts";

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

export async function requestPersistentStorage(): Promise<void> {
  if (navigator.storage?.persist) {
    try {
      await navigator.storage.persist();
    } catch {
      // Storage persistence is best-effort.
    }
  }
}
