import { afterEach, describe, expect, it } from "vitest";
import type { GameState, Move } from "@tetractoe/rules";
import { choosePerfectMove } from "./automaWorker";

const state: GameState = {
  board: [2, 0, 8, 5, 15, 14, 1, 10, 4, 6, 9, 13, 12, 11, null, null],
  remaining: [3],
  currentPiece: 7,
  turn: 1,
  status: "active",
  winnerLine: null,
  winnerAttribute: null,
  forfeitBy: null,
  seq: 33,
};

interface Task {
  id: number;
  move: Move;
}

class FakeWorker {
  static instances: FakeWorker[] = [];

  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(task: Task) {
    queueMicrotask(() => {
      if (this.terminated) {
        return;
      }
      this.onmessage?.({
        data: {
          type: "result",
          id: task.id,
          move: task.move,
          score: task.move.place === 14 ? 0 : -1_000_000,
        },
      } as MessageEvent);
    });
  }

  terminate() {
    this.terminated = true;
  }
}

const originalWorker = globalThis.Worker;
const originalCores = Object.getOwnPropertyDescriptor(
  globalThis.navigator,
  "hardwareConcurrency",
);

function useFakeWorkers(cores: number) {
  FakeWorker.instances = [];
  Object.defineProperty(globalThis.navigator, "hardwareConcurrency", {
    value: cores,
    configurable: true,
  });
  (globalThis as { Worker: typeof Worker }).Worker =
    FakeWorker as unknown as typeof Worker;
}

afterEach(() => {
  (globalThis as { Worker: typeof Worker }).Worker = originalWorker;
  if (originalCores) {
    Object.defineProperty(
      globalThis.navigator,
      "hardwareConcurrency",
      originalCores,
    );
  } else {
    delete (globalThis.navigator as { hardwareConcurrency?: number })
      .hardwareConcurrency;
  }
});

describe("parallel perfect search", () => {
  it("combines root scores from the worker pool", async () => {
    useFakeWorkers(4);

    await expect(choosePerfectMove(state)).resolves.toEqual({
      place: 14,
      handoff: 3,
    });
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances.every((worker) => worker.terminated)).toBe(true);
  });

  it("terminates every worker when the search is cancelled", async () => {
    useFakeWorkers(4);
    const controller = new AbortController();

    const search = choosePerfectMove(state, controller.signal);
    controller.abort();

    await expect(search).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances.every((worker) => worker.terminated)).toBe(true);
  });
});
