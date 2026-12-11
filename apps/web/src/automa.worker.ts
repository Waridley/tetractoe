import type { GameState } from "@tetractoe/rules";
import { chooseAutomaMove } from "./automa";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
};

scope.onmessage = (event: MessageEvent) => {
  const data = event.data as { state?: GameState };
  if (!data?.state) {
    scope.postMessage({ type: "error", message: "The Automa could not move." });
    return;
  }

  try {
    const move = chooseAutomaMove(data.state, "perfect");
    scope.postMessage({ type: "move", move });
  } catch (caught) {
    scope.postMessage({
      type: "error",
      message:
        caught instanceof Error ? caught.message : "The Automa could not move.",
    });
  }
};
