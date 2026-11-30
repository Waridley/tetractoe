import { useCallback, useSyncExternalStore } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface InstallPromptState {
  deferred: BeforeInstallPromptEvent | null;
  installed: boolean;
}

function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

let state: InstallPromptState = {
  deferred: null,
  installed: typeof window === "undefined" ? false : isStandalone(),
};

const listeners = new Set<() => void>();

function setState(next: InstallPromptState): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): InstallPromptState {
  return state;
}

if (typeof window !== "undefined") {
  // Chromium fires this event when the app becomes installable. Preventing the
  // default keeps the browser's own banner out of the way until the player
  // chooses to install from the main menu.
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    setState({ deferred: event as BeforeInstallPromptEvent, installed: false });
  });

  window.addEventListener("appinstalled", () => {
    setState({ deferred: null, installed: true });
  });

  const displayMode = window.matchMedia("(display-mode: standalone)");
  displayMode.addEventListener("change", (event) => {
    setState({ deferred: event.matches ? null : state.deferred, installed: event.matches });
  });
}

export function useInstallPrompt(): {
  canInstall: boolean;
  installed: boolean;
  promptInstall: () => Promise<"accepted" | "dismissed" | "unavailable">;
} {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const promptInstall = useCallback(async () => {
    const deferred = state.deferred;
    if (!deferred) {
      return "unavailable";
    }

    // A deferred prompt can only be used once, so clear it before showing it.
    setState({ ...state, deferred: null });
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      return choice.outcome;
    } catch {
      return "unavailable";
    }
  }, []);

  return {
    canInstall: snapshot.deferred !== null,
    installed: snapshot.installed,
    promptInstall,
  };
}
