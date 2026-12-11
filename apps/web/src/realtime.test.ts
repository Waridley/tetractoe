import { describe, expect, it, vi } from "vitest";
import { createRealtimeClient, type EventSourceLike } from "./realtime";

class FakeSource implements EventSourceLike {
  readyState = 0;
  closed = false;
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  close(): void {
    this.closed = true;
    this.readyState = 2;
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {} as MessageEvent);
  }

  message(data: string): void {
    this.emit("game", { data } as MessageEvent);
  }

  error(): void {
    this.emit("error", {} as MessageEvent);
  }

  /** Simulate a non-retryable response such as 401 or 429. */
  giveUp(): void {
    this.readyState = 2;
    this.emit("error", {} as MessageEvent);
  }

  private emit(type: string, event: MessageEvent): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function hintJson(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    kind: "move",
    gameId: "game-1",
    lastSeq: 2,
    updatedAt: "2026-12-09T10:00:00.000Z",
    closedAt: null,
    ...overrides,
  });
}

describe("realtime client", () => {
  it("starts one stream and reports connection status", () => {
    const streams: FakeSource[] = [];
    const client = createRealtimeClient(() => {
      const source = new FakeSource();
      streams.push(source);
      return source;
    });
    const statuses: string[] = [];
    client.onStatus((status) => statuses.push(status));

    expect(client.isConnected()).toBe(false);
    client.start();
    client.start();

    expect(streams).toHaveLength(1);
    streams[0].open();
    expect(client.isConnected()).toBe(true);
    expect(statuses).toEqual(["connected"]);
  });

  it("dispatches parsed game hints and ignores malformed frames", () => {
    const source = new FakeSource();
    const client = createRealtimeClient(() => source);
    const hints: unknown[] = [];
    client.subscribe((hint) => hints.push(hint));

    client.start();
    source.open();
    source.message(hintJson());
    source.message("not json");
    source.message(JSON.stringify({ gameId: "game-1" }));

    expect(hints).toEqual([
      {
        type: "game",
        kind: "move",
        gameId: "game-1",
        lastSeq: 2,
        updatedAt: "2026-12-09T10:00:00.000Z",
        closedAt: null,
      },
    ]);
  });

  it("filters game subscriptions, but still forwards resync hints", () => {
    const source = new FakeSource();
    const client = createRealtimeClient(() => source);
    const hints: string[] = [];

    client.subscribeGame("game-1", (hint) =>
      hints.push(hint.type === "resync" ? "resync" : hint.gameId),
    );

    client.start();
    source.open();
    source.message(hintJson({ gameId: "game-1" }));
    source.message(hintJson({ gameId: "game-2" }));

    // Reconnecting means events may have been missed, so subscribers refresh.
    source.error();
    source.open();

    expect(hints).toEqual(["game-1", "resync"]);
  });

  it("falls back to disconnected when the stream gives up and restarts cleanly", () => {
    const streams: FakeSource[] = [];
    const client = createRealtimeClient(() => {
      const source = new FakeSource();
      streams.push(source);
      return source;
    });
    const statuses: string[] = [];
    client.onStatus((status) => statuses.push(status));

    client.start();
    streams[0].open();
    streams[0].giveUp();
    expect(client.isConnected()).toBe(false);
    expect(client.status()).toBe("backoff");

    // A closed stream is replaced when the session is restored.
    client.start();
    expect(streams).toHaveLength(2);
    streams[1].open();
    expect(client.isConnected()).toBe(true);
    expect(statuses).toEqual(["connected", "backoff", "connected"]);
  });

  it("retries a fatal stream failure with exponential backoff", () => {
    vi.useFakeTimers();
    let client: ReturnType<typeof createRealtimeClient> | null = null;
    try {
      const streams: FakeSource[] = [];
      client = createRealtimeClient(
        () => {
          const source = new FakeSource();
          streams.push(source);
          return source;
        },
        { retryInitialMs: 1000, retryMaxMs: 8000, random: () => 1 },
      );
      const statuses: string[] = [];
      client.onStatus((status) => statuses.push(status));

      client.start();
      streams[0].open();
      streams[0].giveUp();
      expect(client.status()).toBe("backoff");
      expect(streams).toHaveLength(1);

      vi.advanceTimersByTime(999);
      expect(streams).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(streams).toHaveLength(2);

      // The next failure waits twice as long before another attempt.
      streams[1].giveUp();
      vi.advanceTimersByTime(1999);
      expect(streams).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(streams).toHaveLength(3);

      streams[2].open();
      expect(client.status()).toBe("connected");
      expect(statuses).toEqual(["connected", "backoff", "connected"]);
    } finally {
      client?.stop();
      vi.useRealTimers();
    }
  });

  it("cancels a pending retry when stopped", () => {
    vi.useFakeTimers();
    let client: ReturnType<typeof createRealtimeClient> | null = null;
    try {
      const streams: FakeSource[] = [];
      client = createRealtimeClient(
        () => {
          const source = new FakeSource();
          streams.push(source);
          return source;
        },
        { retryInitialMs: 1000, retryMaxMs: 8000, random: () => 1 },
      );

      client.start();
      streams[0].open();
      streams[0].giveUp();
      expect(client.status()).toBe("backoff");

      client.stop();
      vi.advanceTimersByTime(60_000);
      expect(streams).toHaveLength(1);
      expect(client.status()).toBe("disconnected");
    } finally {
      client?.stop();
      vi.useRealTimers();
    }
  });

  it("unsubscribes listeners and closes the stream on stop", () => {
    const source = new FakeSource();
    const client = createRealtimeClient(() => source);
    const hints: unknown[] = [];

    const unsubscribe = client.subscribe((hint) => hints.push(hint));
    client.start();
    source.open();
    source.message(hintJson());
    unsubscribe();
    source.message(hintJson());

    expect(hints).toHaveLength(1);

    client.stop();
    expect(source.closed).toBe(true);
    expect(client.isConnected()).toBe(false);
  });
});
