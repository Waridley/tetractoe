import { solveWork } from "@tetractoe/pow";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
};

scope.onmessage = (event: MessageEvent) => {
  const data = event.data as { challenge?: unknown; difficulty?: unknown };
  if (typeof data.challenge !== "string" || typeof data.difficulty !== "number") {
    scope.postMessage({ type: "error", message: "This game cannot be prepared." });
    return;
  }

  try {
    const nonce = solveWork(data.challenge, data.difficulty, {
      onProgress: (attempts) => scope.postMessage({ type: "progress", attempts }),
    });
    scope.postMessage({ type: "solution", nonce });
  } catch (caught) {
    scope.postMessage({
      type: "error",
      message: caught instanceof Error ? caught.message : "This game cannot be prepared.",
    });
  }
};
