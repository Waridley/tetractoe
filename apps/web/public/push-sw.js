/* eslint-disable no-restricted-globals */
// Imported by the generated Workbox service worker via Workbox's
// `importScripts` option. The relay sends only a game ID and a generic
// message, never board state or player names. Opponent names are looked up in
// a small local index the app fills after decrypting a game profile. When the
// game has ended, the worker decrypts the final move with the identity this
// device already stores, so the notification can show the result without the
// relay learning it.
//
// Accepted residual: a compromised relay can still choose when to send a push
// and can mislabel a nudge as a move, bypassing the local nudge preference.
// That is inherent to Web Push in a blind-relay model. It cannot forge result
// text or arbitrary notification copy, which are derived from signed envelopes
// and local data only.

const NOTIFICATION_DB_NAME = "tetractoe-notifications";
const NOTIFICATION_DB_VERSION = 1;
const NOTIFICATION_STORE = "games";

const APP_DB_NAME = "tetractoe";
const APP_DB_VERSION = 1;
const APP_DB_STORE = "kv";
const APP_IDENTITY_KEY = "identity";
const NOTIFICATION_PREFERENCES_KEY = "notification-preferences";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function openNotificationDatabase() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in self)) {
      resolve(null);
      return;
    }

    const request = indexedDB.open(NOTIFICATION_DB_NAME, NOTIFICATION_DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(NOTIFICATION_STORE)) {
        database.createObjectStore(NOTIFICATION_STORE, { keyPath: "gameId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve(null);
  });
}

function openAppDatabase() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in self)) {
      resolve(null);
      return;
    }

    const request = indexedDB.open(APP_DB_NAME, APP_DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve(null);
  });
}

/** Read the locally cached game label and any stored result, if this device has them. */
async function lookupNotificationGame(gameId) {
  if (typeof gameId !== "string" || !gameId) {
    return { peerName: null, result: null };
  }

  let database = null;
  try {
    database = await openNotificationDatabase();
    if (!database || !database.objectStoreNames.contains(NOTIFICATION_STORE)) {
      return { peerName: null, result: null };
    }

    return await new Promise((resolve) => {
      const transaction = database.transaction(NOTIFICATION_STORE, "readonly");
      const request = transaction.objectStore(NOTIFICATION_STORE).get(gameId);
      request.onsuccess = () => {
        const record = request.result;
        const name =
          record && typeof record.peerName === "string" ? record.peerName.trim() : "";
        const result =
          record && typeof record.result === "string" ? record.result.trim() : "";
        resolve({
          peerName: name && name !== "your opponent" ? name : null,
          result: result || null,
        });
      };
      request.onerror = () => resolve({ peerName: null, result: null });
    });
  } catch {
    return { peerName: null, result: null };
  } finally {
    if (database) {
      database.close();
    }
  }
}

async function lookupNotificationPeerName(gameId) {
  const game = await lookupNotificationGame(gameId);
  return game.peerName;
}

/** Read this device's local nudge preference. Missing values default to on. */
async function lookupNotificationPreferences() {
  let database = null;
  try {
    database = await openAppDatabase();
    if (!database || !database.objectStoreNames.contains(APP_DB_STORE)) {
      return { nudgeNotifications: true };
    }

    return await new Promise((resolve) => {
      const transaction = database.transaction(APP_DB_STORE, "readonly");
      const request = transaction.objectStore(APP_DB_STORE).get(
        NOTIFICATION_PREFERENCES_KEY,
      );
      request.onsuccess = () => {
        const preferences = request.result;
        resolve({
          nudgeNotifications:
            preferences && typeof preferences.nudgeNotifications === "boolean"
              ? preferences.nudgeNotifications
              : true,
        });
      };
      request.onerror = () => resolve({ nudgeNotifications: true });
    });
  } catch {
    return { nudgeNotifications: true };
  } finally {
    if (database) {
      database.close();
    }
  }
}

/** Read the identity this device already keeps for decrypting games. */
async function lookupIdentity() {
  let database = null;
  try {
    database = await openAppDatabase();
    if (!database || !database.objectStoreNames.contains(APP_DB_STORE)) {
      return null;
    }

    return await new Promise((resolve) => {
      const transaction = database.transaction(APP_DB_STORE, "readonly");
      const request = transaction.objectStore(APP_DB_STORE).get(APP_IDENTITY_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    if (database) {
      database.close();
    }
  }
}

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    const source = value;
    const result = {};
    for (const key of Object.keys(source).sort()) {
      result[key] = canonicalize(source[key]);
    }
    return result;
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

async function sha256Base64(text) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return toBase64(new Uint8Array(digest));
}

async function importPrivateJwk(jwk, algorithm, usages) {
  const clean = { ...jwk };
  delete clean.key_ops;
  return crypto.subtle.importKey(
    "jwk",
    clean,
    { name: algorithm, namedCurve: "P-256" },
    false,
    usages,
  );
}

async function importPublicJwk(jwk, algorithm) {
  const clean = { ...jwk };
  delete clean.key_ops;
  return crypto.subtle.importKey(
    "jwk",
    clean,
    { name: algorithm, namedCurve: "P-256" },
    true,
    algorithm === "ECDSA" ? ["verify"] : [],
  );
}

async function deriveSharedSecret(privateJwk, peerJwk) {
  const privateKey = await importPrivateJwk(privateJwk, "ECDH", ["deriveBits"]);
  const publicKey = await importPublicJwk(peerJwk, "ECDH");
  const bits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256,
  );
  return new Uint8Array(bits);
}

async function deriveGameKey(privateJwk, peerJwk, gameSaltBase64, gameId, domain) {
  const shared = await deriveSharedSecret(privateJwk, peerJwk);
  const hkdfKey = await crypto.subtle.importKey("raw", shared, { name: "HKDF" }, false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: fromBase64(gameSaltBase64),
      info: encoder.encode(`${domain}:${gameId}`),
    },
    hkdfKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["decrypt"]);
}

async function decryptState(ciphertext, iv, gameKey, aad) {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv), additionalData: encoder.encode(aad) },
    gameKey,
    fromBase64(ciphertext),
  );
  return JSON.parse(decoder.decode(plaintext));
}

function envelopePayload(envelope) {
  return canonicalJson({
    gameId: envelope.gameId,
    seq: envelope.seq,
    actorPubkey: envelope.actorPubkey,
    ciphertext: envelope.ciphertext,
    iv: envelope.iv,
    prevHash: envelope.prevHash,
  });
}

/** Same check the app performs: the move must carry a valid actor signature. */
async function verifyEnvelope(envelope, actorJwk) {
  try {
    const key = await importPublicJwk(actorJwk, "ECDSA");
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      fromBase64(envelope.signature),
      encoder.encode(envelopePayload(envelope)),
    );
  } catch {
    return false;
  }
}

async function legacyGenesisHash(gameId) {
  return sha256Base64(`tetralattice:genesis:${gameId}`);
}

const ML_KEM_ALGORITHM = "ML-KEM-768";
const HYBRID_KEM_DOMAIN = "tetractoe:v3:kem:mlkem768-ecdh256-v1";
const KEM_WRAP_DOMAIN = "tetractoe:v3:kem-wrap:mlkem768-ecdh256-v1";
const ML_KEM_CIPHERTEXT_BYTES = 1088;
const HYBRID_SECRET_BYTES = 32;

function decodedLength(value) {
  if (typeof value !== "string") {
    return -1;
  }
  try {
    return fromBase64(value).byteLength;
  } catch {
    return -1;
  }
}

function parseHybridKeyShare(value) {
  if (typeof value !== "string") {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  if (parsed.v !== 1 || parsed.suite !== "mlkem768-ecdh256-v1") {
    return null;
  }
  if (typeof parsed.owner !== "string" || !parsed.owner) {
    return null;
  }
  const isWrapped = (wrapped) =>
    wrapped &&
    typeof wrapped === "object" &&
    decodedLength(wrapped.ciphertext) === ML_KEM_CIPHERTEXT_BYTES &&
    decodedLength(wrapped.iv) === 12 &&
    decodedLength(wrapped.wrapped) >= 16;
  if (!isWrapped(parsed.toOwner) || !isWrapped(parsed.toPeer)) {
    return null;
  }
  return parsed;
}

async function importKemPrivateKey(seedBase64) {
  return crypto.subtle.importKey(
    "raw-seed",
    fromBase64(seedBase64),
    { name: ML_KEM_ALGORITHM },
    true,
    ["decapsulateBits"],
  );
}

async function deriveWrapKey(sharedSecret, direction) {
  const hkdfKey = await crypto.subtle.importKey("raw", sharedSecret, { name: "HKDF" }, false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encoder.encode(`${KEM_WRAP_DOMAIN}:${direction}`),
    },
    hkdfKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["decrypt"]);
}

async function unwrapHybridSecret(privateSeed, wrapped, direction) {
  const privateKey = await importKemPrivateKey(privateSeed);
  const shared = await crypto.subtle.decapsulateBits(
    { name: ML_KEM_ALGORITHM },
    privateKey,
    fromBase64(wrapped.ciphertext),
  );
  const key = await deriveWrapKey(shared, direction);
  const secret = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(wrapped.iv),
      additionalData: encoder.encode(`${KEM_WRAP_DOMAIN}:${direction}`),
    },
    key,
    fromBase64(wrapped.wrapped),
  );
  if (new Uint8Array(secret).byteLength !== HYBRID_SECRET_BYTES) {
    throw new Error("unexpected hybrid secret");
  }
  return new Uint8Array(secret);
}

async function deriveHybridGameKey(privateJwk, peerJwk, identity, game, keyShare) {
  const share = parseHybridKeyShare(keyShare);
  if (!share || !identity.kem || typeof identity.kem.privateKey !== "string") {
    throw new Error("hybrid key unavailable");
  }
  const direction = share.owner === identity.publicKeyId ? "owner" : "peer";
  const wrapped = direction === "owner" ? share.toOwner : share.toPeer;
  const secret = await unwrapHybridSecret(identity.kem.privateKey, wrapped, direction);
  const ecdh = await deriveSharedSecret(privateJwk, peerJwk);
  const combined = new Uint8Array(ecdh.byteLength + secret.byteLength);
  combined.set(ecdh, 0);
  combined.set(secret, ecdh.byteLength);

  const hkdfKey = await crypto.subtle.importKey("raw", combined, { name: "HKDF" }, false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: fromBase64(game.gameSalt),
      info: encoder.encode(`${HYBRID_KEM_DOMAIN}:${game.id}`),
    },
    hkdfKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["decrypt"]);
}

async function decryptLatestState(game, identity, peerJwk, move) {
  const aad = canonicalJson({
    gameId: move.gameId,
    seq: move.seq,
    actorPubkey: move.actorPubkey,
    prevHash: move.prevHash,
  });

  if (game.keyShare) {
    const key = await deriveHybridGameKey(
      identity.privateJwk,
      peerJwk,
      identity,
      game,
      game.keyShare,
    );
    return await decryptState(move.ciphertext, move.iv, key, aad);
  }

  const legacy = game.genesisHash === (await legacyGenesisHash(game.id));
  const primaryDomain = legacy ? "tetralattice:v1" : "tetractoe:v1";
  const fallbackDomain = legacy ? "tetractoe:v1" : "tetralattice:v1";

  try {
    const key = await deriveGameKey(
      identity.privateJwk,
      peerJwk,
      game.gameSalt,
      game.id,
      primaryDomain,
    );
    return await decryptState(move.ciphertext, move.iv, key, aad);
  } catch (primaryError) {
    const key = await deriveGameKey(
      identity.privateJwk,
      peerJwk,
      game.gameSalt,
      game.id,
      fallbackDomain,
    );
    return await decryptState(move.ciphertext, move.iv, key, aad);
  }
}

function resultForState(state, myIndex, peerName) {
  if (!state || typeof state !== "object") {
    return null;
  }

  const name = peerName || "Your opponent";

  if (state.status === "forfeit") {
    return state.forfeitBy === myIndex ? `${name} won by forfeit` : "You won by forfeit";
  }
  if (state.status === "won") {
    return state.turn === myIndex ? "You won" : `${name} won`;
  }
  if (state.status === "draw") {
    return "Draw";
  }
  return null;
}

/**
 * Fetch the encrypted game and decrypt only its latest move. The relay never
 * sees the plaintext or the result; this device already holds the game key.
 */
async function lookupRemoteGameResult(gameId, peerName) {
  if (typeof gameId !== "string" || !gameId) {
    return null;
  }

  const identity = await lookupIdentity();
  if (
    !identity ||
    typeof identity.publicKeyId !== "string" ||
    !identity.privateJwk
  ) {
    return null;
  }

  let detail = null;
  try {
    const response = await fetch(`/api/games/${encodeURIComponent(gameId)}`, {
      credentials: "include",
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      return null;
    }
    detail = await response.json();
  } catch {
    return null;
  }

  const game = detail && detail.game;
  const moves = detail && detail.moves;
  if (!game || !Array.isArray(moves) || moves.length === 0) {
    return null;
  }

  const myIndex =
    game.playerA === identity.publicKeyId
      ? 0
      : game.playerB === identity.publicKeyId
        ? 1
        : null;
  if (myIndex === null) {
    return null;
  }

  const peerPubkey = myIndex === 0 ? game.playerB : game.playerA;
  let peerJwk = null;
  try {
    peerJwk = JSON.parse(peerPubkey);
  } catch {
    return null;
  }

  try {
    const latest = moves[moves.length - 1];
    // The relay can replay or splice stored envelopes. Trust a result only for
    // the game's current sequence and only when the move carries a genuine
    // signature from one of the two participants.
    if (
      latest.seq !== game.lastSeq ||
      (latest.actorPubkey !== game.playerA && latest.actorPubkey !== game.playerB)
    ) {
      return null;
    }
    let actorJwk = null;
    try {
      actorJwk = JSON.parse(latest.actorPubkey);
    } catch {
      return null;
    }
    if (!(await verifyEnvelope(latest, actorJwk))) {
      return null;
    }

    const state = await decryptLatestState(game, identity, peerJwk, latest);
    return resultForState(state, myIndex, peerName);
  } catch {
    return null;
  }
}

function shouldDisplayNotification(payload, preferences) {
  return payload.kind !== "nudge" || preferences.nudgeNotifications;
}

function gameUrl(gameId) {
  return gameId
    ? new URL(`/?game=${encodeURIComponent(gameId)}`, self.registration.scope).href
    : new URL("/", self.registration.scope).href;
}

function buildNotificationContent(payload, peerName, result) {
  const isNudge = payload.kind === "nudge";

  if (result) {
    return { title: result, body: "Tap to open the game." };
  }

  if (isNudge) {
    return {
      title: peerName ? `${peerName} is waiting for your move` : "Your opponent is waiting",
      body: "Tap to open the game and take your turn.",
    };
  }

  // Titles and bodies come from local data only. A compromised relay can choose
  // *when* a push arrives and can mislabel a nudge as a move, but it cannot put
  // arbitrary text on this device's notification.
  if (!peerName) {
    return { title: "Tetractoe", body: "Tap to open the game." };
  }

  return {
    title: `${peerName} made a move`,
    body: "Tap to open the game and take your turn.",
  };
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }

  const gameId = typeof payload.gameId === "string" ? payload.gameId : null;

  event.waitUntil(
    (async () => {
      if (payload.kind === "nudge") {
        const preferences = await lookupNotificationPreferences();
        if (!shouldDisplayNotification(payload, preferences)) {
          return;
        }
      }

      const cached = await lookupNotificationGame(gameId);
      const peerName = cached.peerName;
      let result = cached.result;

      if (!result) {
        result = await lookupRemoteGameResult(gameId, peerName);
      }

      const content = buildNotificationContent(payload, peerName, result);
      const target = gameUrl(gameId);

      await self.registration.showNotification(content.title, {
        body: content.body,
        tag: gameId ? `game-${gameId}` : "tetractoe",
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        data: { url: target, gameId, peerName, result },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const gameId = typeof data.gameId === "string" ? data.gameId : null;
  const target = typeof data.url === "string" ? data.url : gameUrl(gameId);
  const peerName = typeof data.peerName === "string" ? data.peerName : null;

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const targetUrl = new URL(target, self.registration.scope);
      const client = windowClients.find(
        (windowClient) => new URL(windowClient.url).origin === self.location.origin,
      );

      if (!client) {
        return self.clients.openWindow(targetUrl.href);
      }

      const currentUrl = new URL(client.url);
      if (
        currentUrl.pathname + currentUrl.search ===
        targetUrl.pathname + targetUrl.search
      ) {
        return client.focus();
      }

      try {
        const navigated = await client.navigate(targetUrl.href);
        if (navigated) {
          return navigated.focus();
        }
      } catch {
        // Fall back to an in-app route change below.
      }

      try {
        client.postMessage({
          type: "tetractoe:navigate",
          url: targetUrl.href,
          gameId,
          peerName,
        });
      } catch {
        // Focusing the existing window is still better than failing the click.
      }
      return client.focus();
    })(),
  );
});
