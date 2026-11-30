/* eslint-disable no-restricted-globals */
// Imported by the generated Workbox service worker via Workbox's
// `importScripts` option. The relay sends only a game ID and a generic
// message, never board state or player names. Opponent names are looked up in
// a small local index the app fills after decrypting a game profile.

const NOTIFICATION_DB_NAME = "tetralattice-notifications";
const NOTIFICATION_DB_VERSION = 1;
const NOTIFICATION_STORE = "games";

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

/** Read the locally cached opponent name for a game, if this device has one. */
async function lookupNotificationPeerName(gameId) {
  if (typeof gameId !== "string" || !gameId) {
    return null;
  }

  let database = null;
  try {
    database = await openNotificationDatabase();
    if (!database || !database.objectStoreNames.contains(NOTIFICATION_STORE)) {
      return null;
    }

    return await new Promise((resolve) => {
      const transaction = database.transaction(NOTIFICATION_STORE, "readonly");
      const request = transaction.objectStore(NOTIFICATION_STORE).get(gameId);
      request.onsuccess = () => {
        const record = request.result;
        const name =
          record && typeof record.peerName === "string" ? record.peerName.trim() : "";
        resolve(name && name !== "your opponent" ? name : null);
      };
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

function gameUrl(gameId) {
  return gameId
    ? new URL(`/?game=${encodeURIComponent(gameId)}`, self.registration.scope).href
    : new URL("/", self.registration.scope).href;
}

function buildNotificationContent(payload, peerName) {
  const fallbackTitle = typeof payload.title === "string" ? payload.title : "Tetralattice";
  const fallbackBody =
    typeof payload.body === "string"
      ? payload.body
      : "Your opponent made a move. Open the game to see the board.";

  if (!peerName) {
    return { title: fallbackTitle, body: fallbackBody };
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
      const peerName = await lookupNotificationPeerName(gameId);
      const content = buildNotificationContent(payload, peerName);
      const target = gameUrl(gameId);

      await self.registration.showNotification(content.title, {
        body: content.body,
        tag: gameId ? `game-${gameId}` : "tetralattice",
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        data: { url: target, gameId, peerName },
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
          type: "tetralattice:navigate",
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
