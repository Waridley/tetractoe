import { useCallback, useSyncExternalStore } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

declare global {
  interface Window {
    __tetralatticeInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

const CHANGE_EVENT = "tetralattice:install-prompt-change";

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

function currentDeferred(): BeforeInstallPromptEvent | null {
  return window.__tetralatticeInstallPrompt ?? null;
}

let state: InstallPromptState = {
  deferred: typeof window === "undefined" ? null : currentDeferred(),
  installed: typeof window === "undefined" ? false : isStandalone(),
};

const listeners = new Set<() => void>();

function setState(next: InstallPromptState): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

function syncFromWindow(): void {
  setState({ deferred: currentDeferred(), installed: isStandalone() });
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
  // The public install-prompt.js script normally catches the event first. These
  // listeners are a fallback in case that script has not run.
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    window.__tetralatticeInstallPrompt = event as BeforeInstallPromptEvent;
    syncFromWindow();
  });

  window.addEventListener(CHANGE_EVENT, syncFromWindow);

  window.addEventListener("appinstalled", () => {
    window.__tetralatticeInstallPrompt = null;
    syncFromWindow();
  });

  const displayMode = window.matchMedia("(display-mode: standalone)");
  displayMode.addEventListener("change", syncFromWindow);
}

export function useInstallPrompt(): {
  canInstall: boolean;
  installed: boolean;
  promptInstall: () => Promise<"accepted" | "dismissed" | "unavailable">;
} {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const promptInstall = useCallback(async () => {
    const deferred = state.deferred ?? currentDeferred();
    if (!deferred) {
      return "unavailable";
    }

    // A deferred prompt can only be used once, so clear it before showing it.
    setState({ deferred: null, installed: state.installed });
    window.__tetralatticeInstallPrompt = null;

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
