import type { GameState, Move } from "@tetractoe/rules";
import { scorePerfectRootMove } from "./automa";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
};

scope.onmessage = (event: MessageEvent) => {
  const data = event.data as {
    id?: unknown;
    state?: GameState;
    move?: Move;
  };
  if (
    typeof data?.id !== "number" ||
    !data.state ||
    !data.move
  ) {
    scope.postMessage({ type: "error", message: "The Automa could not move." });
    return;
  }

  try {
    const result = scorePerfectRootMove(data.state, data.move);
    scope.postMessage({ type: "result", id: data.id, ...result });
  } catch (caught) {
    scope.postMessage({
      type: "error",
      id: data.id,
      message:
        caught instanceof Error ? caught.message : "The Automa could not move.",
    });
  }
};
