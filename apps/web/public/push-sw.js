/* eslint-disable no-restricted-globals */
// Imported by the generated Workbox service worker via Workbox's
// `importScripts` option. The relay sends only a game ID and a generic
// message, never board state or player names.

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }

  const gameId = typeof payload.gameId === "string" ? payload.gameId : null;
  const title = typeof payload.title === "string" ? payload.title : "Tetralattice";
  const body =
    typeof payload.body === "string"
      ? payload.body
      : "Your opponent made a move. Open the game to see the board.";
  const tag = gameId ? `game-${gameId}` : "tetralattice";
  const target = gameId ? `/?game=${encodeURIComponent(gameId)}` : "/";

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data: { url: target },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target =
    event.notification.data && typeof event.notification.data.url === "string"
      ? event.notification.data.url
      : "/";

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      for (const client of clients) {
        if (new URL(client.url).origin === self.location.origin) {
          try {
            await client.navigate(target);
          } catch {
            // Fall back to focusing the existing client.
          }
          return client.focus();
        }
      }

      return self.clients.openWindow(target);
    })(),
  );
});
