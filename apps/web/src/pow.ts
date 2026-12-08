export interface SolvePowOptions {
  signal?: AbortSignal;
  onProgress?: (attempts: number) => void;
}

interface WorkerMessage {
  type: "progress" | "solution" | "error";
  attempts?: number;
  nonce?: string;
  message?: string;
}

/**
 * Runs the server-provided puzzle in a worker so the UI stays responsive.
 * Cancelling terminates the worker instead of leaving a hot loop behind.
 */
export async function solvePow(
  challenge: string,
  difficulty: number,
  options: SolvePowOptions = {},
): Promise<string> {
  if (!Number.isInteger(difficulty) || difficulty < 0) {
    throw new Error("This game cannot be prepared.");
  }
  if (difficulty === 0) {
    return "0";
  }

  const worker = new Worker(new URL("./pow.worker.ts", import.meta.url), {
    type: "module",
  });

  return new Promise<string>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      options.signal?.removeEventListener("abort", onAbort);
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

    options.signal?.addEventListener("abort", onAbort);

    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if (message.type === "progress") {
        options.onProgress?.(message.attempts ?? 0);
        return;
      }
      if (message.type === "solution" && typeof message.nonce === "string") {
        settle(() => resolve(message.nonce as string));
        return;
      }
      settle(() =>
        reject(new Error(message.message ?? "This game cannot be prepared.")),
      );
    };

    worker.onerror = () => {
      settle(() => reject(new Error("This game cannot be prepared.")));
    };

    worker.postMessage({ challenge, difficulty });
  });
}
