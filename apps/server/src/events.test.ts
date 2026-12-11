import { describe, expect, it } from "vitest";
import {
  DEFAULT_RETRY_MS,
  EventHub,
  formatGameEvent,
  formatHeartbeat,
  formatRetry,
  type GameEventHint,
} from "./events";

const HINT: GameEventHint = {
  kind: "move",
  gameId: "game-1",
  lastSeq: 3,
  updatedAt: "2026-12-09T10:00:00.000Z",
  closedAt: null,
};

function connection() {
  const chunks: string[] = [];
  let closed = false;
  return {
    chunks,
    isClosed: () => closed,
    send: (chunk: string) => {
      if (closed) {
        throw new Error("stream already closed");
      }
      chunks.push(chunk);
    },
    close: () => {
      closed = true;
    },
  };
}

describe("SSE formatting", () => {
  it("serializes hints as JSON in a named game event", () => {
    expect(formatGameEvent(HINT)).toBe(`event: game\ndata: ${JSON.stringify(HINT)}\n\n`);
  });

  it("emits heartbeats and a retry preamble", () => {
    expect(formatHeartbeat()).toBe(": ping\n\n");
    expect(formatRetry()).toBe(`retry: ${DEFAULT_RETRY_MS}\n\n`);
    expect(formatRetry(5000)).toBe("retry: 5000\n\n");
  });
});

describe("event hub", () => {
  it("caps concurrent streams per identity", () => {
    const hub = new EventHub({ maxPerPubkey: 2 });
    const first = connection();
    const second = connection();
    const third = connection();

    expect(hub.add("alice", "token", first.send, first.close)).not.toBeNull();
    expect(hub.add("alice", "token", second.send, second.close)).not.toBeNull();
    expect(hub.add("alice", "token", third.send, third.close)).toBeNull();
    expect(hub.count("alice")).toBe(2);

    // A different identity has its own budget.
    expect(hub.add("bob", "token", third.send, third.close)).not.toBeNull();
  });

  it("caps total streams without dropping streams that are already open", () => {
    const hub = new EventHub({ maxPerPubkey: 10, maxConnections: 2 });
    const alice = connection();
    const bob = connection();
    const carol = connection();

    const first = hub.add("alice", "token", alice.send, alice.close);
    const second = hub.add("bob", "token", bob.send, bob.close);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(hub.total()).toBe(2);
    expect(hub.atCapacity()).toBe(true);
    expect(hub.add("carol", "token", carol.send, carol.close)).toBeNull();

    // Removing one established stream frees exactly one slot.
    hub.remove(first!);
    expect(hub.atCapacity()).toBe(false);
    expect(hub.add("carol", "token", carol.send, carol.close)).not.toBeNull();
    expect(hub.total()).toBe(2);
    expect(hub.count("alice")).toBe(0);
  });

  it("delivers a hint to every stream of both participants and ignores others", () => {
    const hub = new EventHub();
    const alice = connection();
    const bob = connection();
    const carol = connection();

    hub.add("alice", "token", alice.send, alice.close);
    hub.add("bob", "token", bob.send, bob.close);
    hub.add("carol", "token", carol.send, carol.close);

    expect(hub.emit(["alice", "bob"], HINT)).toBe(2);

    const payload = formatGameEvent(HINT);
    expect(alice.chunks).toEqual([payload]);
    expect(bob.chunks).toEqual([payload]);
    expect(carol.chunks).toEqual([]);
  });

  it("drops a stream that fails to write", () => {
    const hub = new EventHub();
    const broken = connection();
    hub.add("alice", "token", broken.send, broken.close);

    // Pretend the socket went away between registration and delivery.
    broken.close();

    expect(hub.emit(["alice"], HINT)).toBe(0);
    expect(hub.count("alice")).toBe(0);
  });

  it("sends heartbeats to valid sessions and closes expired ones", () => {
    const hub = new EventHub();
    const valid = connection();
    const expired = connection();

    hub.add("alice", "valid-token", valid.send, valid.close);
    hub.add("bob", "expired-token", expired.send, expired.close);

    hub.heartbeat((token) => token === "valid-token");

    expect(valid.chunks).toEqual([formatHeartbeat()]);
    expect(expired.isClosed()).toBe(true);
    expect(hub.count("alice")).toBe(1);
    expect(hub.count("bob")).toBe(0);
  });

  it("removes streams without leaving empty identity buckets", () => {
    const hub = new EventHub();
    const stream = connection();
    const registered = hub.add("alice", "token", stream.send, stream.close);
    expect(registered).not.toBeNull();

    hub.remove(registered!);
    expect(hub.count("alice")).toBe(0);

    // Removing twice is harmless.
    hub.remove(registered!);
    expect(hub.count("alice")).toBe(0);
  });

  it("closes every stream on shutdown", () => {
    const hub = new EventHub();
    const alice = connection();
    const bob = connection();
    hub.add("alice", "token", alice.send, alice.close);
    hub.add("bob", "token", bob.send, bob.close);

    hub.closeAll();
    expect(alice.isClosed()).toBe(true);
    expect(bob.isClosed()).toBe(true);
    expect(hub.count("alice")).toBe(0);
  });
});
