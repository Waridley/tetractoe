import { useEffect, useRef, useState } from "react";
import { enableNotifications, markNotificationPromptHandled } from "../notifications";

interface NotificationPromptProps {
  peerName: string;
  onClose: () => void;
  onEnabled: (message: string) => void;
}

/**
 * Offers move notifications after the player's first remote move. Enabling it
 * requests browser permission and stores the push subscription, which the
 * settings panel picks up through the notifications-changed event.
 */
export function NotificationPrompt({ peerName, onClose, onEnabled }: NotificationPromptProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  function dismiss() {
    markNotificationPromptHandled();
    dialogRef.current?.close();
  }

  async function enable() {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const message = await enableNotifications();
      markNotificationPromptHandled();
      onEnabled(message);
      dialogRef.current?.close();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not enable move notifications on this device.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="notification-prompt"
      aria-labelledby="notification-prompt-title"
      aria-describedby="notification-prompt-description"
      onCancel={(event) => {
        if (busy) {
          event.preventDefault();
        }
      }}
      onClose={() => {
        markNotificationPromptHandled();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !busy) {
          dismiss();
        }
      }}
    >
      <h2 id="notification-prompt-title">Enable move notifications?</h2>
      <p id="notification-prompt-description">
        You just sent your first move to {peerName}. Get a notification when they make a move. The
        relay sends only a game ID and a generic message through your browser&apos;s push service;
        it never sends board state.
      </p>
      <p className="hint">
        Enabling asks your browser for permission to show notifications for this site, then turns
        on the move notifications setting.
      </p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="notification-prompt-actions">
        <button type="button" className="secondary" disabled={busy} onClick={dismiss}>
          Not now
        </button>
        <button type="button" disabled={busy} onClick={() => void enable()}>
          {busy ? "Enabling…" : "Enable notifications"}
        </button>
      </div>
    </dialog>
  );
}
