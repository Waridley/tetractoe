/**
 * Optional live update channel.
 *
 * The server sends small metadata hints over Server-Sent Events. The client
 * turns each hint into the normal refresh request, so the encrypted game state
 * still comes from the regular API. Screens fall back to polling whenever the
 * stream is not connected or gives up (for example after a session expiry).
 */

export type GameHintKind = "move" | "offers" | "meta";

export interface GameHint {
  type: "game";
  kind: GameHintKind;
  gameId: string;
  lastSeq: number;
  updatedAt: string;
  closedAt: string | null;
}

export interface ResyncHint {
  type: "resync";
}

export type RealtimeHint = GameHint | ResyncHint;
export type RealtimeStatus = "connected" | "disconnected";

/** The small part of EventSource the client uses, so tests can supply a fake. */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
}

export type EventSourceFactory = (url: string) => EventSourceLike;

const CLOSED = 2;
const EVENT_URL = "/api/events";
const GAME_KINDS: GameHintKind[] = ["move", "offers", "meta"];

function parseHint(data: unknown): GameHint | null {
  if (typeof data !== "string") {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object") {
    return null;
  }

  const hint = parsed as Record<string, unknown>;
  if (typeof hint.gameId !== "string" || hint.gameId.length === 0) {
    return null;
  }
  if (typeof hint.kind !== "string" || !GAME_KINDS.includes(hint.kind as GameHintKind)) {
    return null;
  }
  if (typeof hint.lastSeq !== "number" || !Number.isFinite(hint.lastSeq)) {
    return null;
  }
  if (typeof hint.updatedAt !== "string") {
    return null;
  }
  const closedAt =
    hint.closedAt === null || typeof hint.closedAt === "string" ? hint.closedAt : null;

  return {
    type: "game",
    kind: hint.kind as GameHintKind,
    gameId: hint.gameId,
    lastSeq: hint.lastSeq,
    updatedAt: hint.updatedAt,
    closedAt,
  };
}

export interface RealtimeClient {
  start(): void;
  stop(): void;
  isConnected(): boolean;
  subscribe(listener: (hint: RealtimeHint) => void): () => void;
  subscribeGame(gameId: string, listener: (hint: RealtimeHint) => void): () => void;
  onStatus(listener: (status: RealtimeStatus) => void): () => void;
}

export function createRealtimeClient(
  factory: EventSourceFactory = (url) => new EventSource(url),
): RealtimeClient {
  const listeners = new Set<(hint: RealtimeHint) => void>();
  const statusListeners = new Set<(status: RealtimeStatus) => void>();
  let source: EventSourceLike | null = null;
  let connected = false;
  // The browser reconnects on its own. The first open is a normal load; later
  // opens mean events may have been missed, so subscribers refresh once.
  let opened = false;

  function setStatus(next: RealtimeStatus) {
    if (connected === (next === "connected")) {
      return;
    }
    connected = next === "connected";
    for (const listener of [...statusListeners]) {
      try {
        listener(next);
      } catch {
        // A status listener must not break the stream.
      }
    }
  }

  function dispatch(hint: RealtimeHint) {
    for (const listener of [...listeners]) {
      try {
        listener(hint);
      } catch {
        // A subscriber must not break the stream.
      }
    }
  }

  function start() {
    // Keep an existing stream. A stream that has given up (a closed readyState)
    // is replaced when the session is restored.
    if (source && source.readyState !== CLOSED) {
      return;
    }
    if (source) {
      source.close();
      source = null;
    }

    const stream = factory(EVENT_URL);
    source = stream;

    stream.addEventListener("open", () => {
      const reconnect = opened;
      opened = true;
      setStatus("connected");
      if (reconnect) {
        dispatch({ type: "resync" });
      }
    });

    stream.addEventListener("error", () => {
      setStatus("disconnected");
    });

    stream.addEventListener("game", (event) => {
      const hint = parseHint((event as MessageEvent).data);
      if (hint) {
        dispatch(hint);
      }
    });
  }

  function stop() {
    if (source) {
      source.close();
      source = null;
    }
    setStatus("disconnected");
  }

  function subscribe(listener: (hint: RealtimeHint) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function subscribeGame(gameId: string, listener: (hint: RealtimeHint) => void): () => void {
    const wrapped = (hint: RealtimeHint) => {
      if (hint.type === "resync" || hint.gameId === gameId) {
        listener(hint);
      }
    };
    listeners.add(wrapped);
    return () => listeners.delete(wrapped);
  }

  function onStatus(listener: (status: RealtimeStatus) => void): () => void {
    statusListeners.add(listener);
    return () => statusListeners.delete(listener);
  }

  return {
    start,
    stop,
    isConnected: () => connected,
    subscribe,
    subscribeGame,
    onStatus,
  };
}

/** One shared stream per app tab; screens subscribe and unsubscribe. */
export const realtime = createRealtimeClient();
