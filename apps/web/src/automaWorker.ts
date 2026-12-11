import { applyMove, legalMoves, type GameState, type Move } from "@tetractoe/rules";

interface PerfectTask {
  id: number;
  state: GameState;
  move: Move;
}

interface WorkerMessage {
  type: "result" | "error";
  id?: number;
  move?: Move;
  score?: number;
  message?: string;
}

/**
 * Runs the unlimited perfect search in a small worker pool. Each worker takes
 * one root move at a time and searches it to the end of the game, so the result
 * is still exact while the UI stays responsive and branches run in parallel.
 * Cancelling terminates the pool instead of leaving hot loops behind.
 */
export async function choosePerfectMove(
  state: GameState,
  signal?: AbortSignal,
): Promise<Move> {
  const moves = legalMoves(state);
  if (moves.length === 0) {
    throw new Error("The Automa has no legal move");
  }

  // An immediate win is already optimal; do not start a search for it.
  for (const move of moves) {
    const next = applyMove(state, move);
    if (next.status === "won" && next.turn === state.turn) {
      return move;
    }
  }

  const cores =
    typeof navigator === "undefined" ? 2 : (navigator.hardwareConcurrency ?? 2);
  const workerCount = Math.max(1, Math.min(8, cores - 1, moves.length));
  const workers = Array.from(
    { length: workerCount },
    () =>
      new Worker(new URL("./automa.worker.ts", import.meta.url), {
        type: "module",
      }),
  );

  return new Promise<Move>((resolve, reject) => {
    let settled = false;
    let nextIndex = 0;
    let active = 0;
    let bestMove = moves[0];
    let bestScore = Number.NEGATIVE_INFINITY;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      for (const worker of workers) {
        worker.terminate();
      }
    };

    const settle = (outcome: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      outcome();
    };

    const onAbort = () => {
      settle(() => reject(new DOMException("Aborted", "AbortError")));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort);

    const assign = (worker: Worker, index: number) => {
      const task: PerfectTask = { id: index, state, move: moves[index] };
      active += 1;
      worker.postMessage(task);
    };

    for (const worker of workers) {
      worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
        if (settled) {
          return;
        }

        const message = event.data;
        if (
          message.type !== "result" ||
          !message.move ||
          typeof message.score !== "number"
        ) {
          settle(() =>
            reject(new Error(message.message ?? "The Automa could not move.")),
          );
          return;
        }

        if (message.score > bestScore) {
          bestScore = message.score;
          bestMove = message.move;
        }

        active -= 1;
        if (nextIndex < moves.length) {
          const index = nextIndex;
          nextIndex += 1;
          assign(worker, index);
        } else if (active === 0) {
          settle(() => resolve(bestMove));
        }
      };

      worker.onerror = () => {
        settle(() => reject(new Error("The Automa could not move.")));
      };

      if (nextIndex < moves.length) {
        const index = nextIndex;
        nextIndex += 1;
        assign(worker, index);
      }
    }
  });
}
