import type { GameState, Move } from "@tetractoe/rules";

interface WorkerMessage {
  type: "move" | "error";
  move?: Move;
  message?: string;
}

/**
 * Runs the unlimited perfect search in a worker so the board and controls stay
 * responsive while it looks for a move. Cancelling terminates the worker
 * instead of leaving a hot loop behind.
 */
export async function choosePerfectMove(
  state: GameState,
  signal?: AbortSignal,
): Promise<Move> {
  const worker = new Worker(new URL("./automa.worker.ts", import.meta.url), {
    type: "module",
  });

  return new Promise<Move>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      worker.terminate();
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

    signal?.addEventListener("abort", onAbort);

    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if (message.type === "move" && message.move) {
        settle(() => resolve(message.move as Move));
        return;
      }
      settle(() =>
        reject(new Error(message.message ?? "The Automa could not move.")),
      );
    };

    worker.onerror = () => {
      settle(() => reject(new Error("The Automa could not move.")));
    };

    worker.postMessage({ state });
  });
}
