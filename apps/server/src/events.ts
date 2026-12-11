/**
 * Server-Sent Events fan-out for live game updates.
 *
 * The relay only ever sends metadata hints (a game id plus its sequence and
 * closed state). A client uses the hint to pull the encrypted snapshot over the
 * normal API, so the relay still cannot read game state. Polling remains the
 * fallback when a stream cannot be held open.
 */

export type GameEventKind = "move" | "offers" | "meta";

export interface GameEventHint {
  kind: GameEventKind;
  gameId: string;
  lastSeq: number;
  updatedAt: string;
  closedAt: string | null;
}

export interface SseConnection {
  pubkey: string;
  /** The session token this stream was opened with. */
  token: string;
  send: (chunk: string) => void;
  close: () => void;
}

export interface EventHubOptions {
  /** Maximum concurrent streams per identity. */
  maxPerPubkey?: number;
  /** Maximum concurrent streams across all identities. */
  maxConnections?: number;
}

const DEFAULT_MAX_PER_PUBKEY = 5;
export const DEFAULT_MAX_CONNECTIONS = 2000;
export const DEFAULT_RETRY_MS = 3000;

export function formatGameEvent(hint: GameEventHint): string {
  return `event: game\ndata: ${JSON.stringify(hint)}\n\n`;
}

export function formatHeartbeat(): string {
  return ": ping\n\n";
}

export function formatRetry(retryMs: number = DEFAULT_RETRY_MS): string {
  return `retry: ${retryMs}\n\n`;
}

export class EventHub {
  private readonly connections = new Map<string, Set<SseConnection>>();
  private readonly maxPerPubkey: number;
  private readonly maxConnections: number;
  private totalConnections = 0;

  constructor(options: EventHubOptions = {}) {
    this.maxPerPubkey = options.maxPerPubkey ?? DEFAULT_MAX_PER_PUBKEY;
    this.maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
  }

  /**
   * Register a stream. Returns null when the identity or the relay has reached
   * its stream limit. Existing streams are never dropped to make room.
   */
  add(
    pubkey: string,
    token: string,
    send: (chunk: string) => void,
    close: () => void,
  ): SseConnection | null {
    if (this.atCapacity()) {
      return null;
    }

    const existing = this.connections.get(pubkey);
    if (existing && existing.size >= this.maxPerPubkey) {
      return null;
    }

    const connection: SseConnection = { pubkey, token, send, close };
    if (existing) {
      existing.add(connection);
    } else {
      this.connections.set(pubkey, new Set([connection]));
    }
    this.totalConnections += 1;
    return connection;
  }

  remove(connection: SseConnection): void {
    const existing = this.connections.get(connection.pubkey);
    if (!existing) {
      return;
    }
    if (!existing.delete(connection)) {
      return;
    }
    this.totalConnections -= 1;
    if (existing.size === 0) {
      this.connections.delete(connection.pubkey);
    }
  }

  count(pubkey: string): number {
    return this.connections.get(pubkey)?.size ?? 0;
  }

  total(): number {
    return this.totalConnections;
  }

  atCapacity(): boolean {
    return this.totalConnections >= this.maxConnections;
  }

  /**
   * Deliver a hint to every stream of the given identities. A stream that fails
   * to write is dropped; its client reconnects and re-syncs.
   */
  emit(pubkeys: Iterable<string>, hint: GameEventHint): number {
    const payload = formatGameEvent(hint);
    let delivered = 0;
    for (const pubkey of new Set(pubkeys)) {
      const connections = this.connections.get(pubkey);
      if (!connections) {
        continue;
      }
      for (const connection of [...connections]) {
        try {
          connection.send(payload);
          delivered += 1;
        } catch {
          this.remove(connection);
        }
      }
    }
    return delivered;
  }

  /**
   * Keep streams alive and drop streams whose session is no longer valid.
   * The validator is injected so the hub stays independent of the database.
   */
  heartbeat(validSession: (token: string, pubkey: string) => boolean): void {
    for (const connections of [...this.connections.values()]) {
      for (const connection of [...connections]) {
        if (!validSession(connection.token, connection.pubkey)) {
          try {
            connection.close();
          } catch {
            // The socket is already gone; removal still happens below.
          }
          this.remove(connection);
          continue;
        }
        try {
          connection.send(formatHeartbeat());
        } catch {
          this.remove(connection);
        }
      }
    }
  }

  closeAll(): void {
    for (const connections of [...this.connections.values()]) {
      for (const connection of [...connections]) {
        try {
          connection.close();
        } catch {
          // Ignore already-closed sockets.
        }
      }
    }
    this.connections.clear();
    this.totalConnections = 0;
  }
}
