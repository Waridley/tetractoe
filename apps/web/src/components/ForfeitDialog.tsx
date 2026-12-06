import { useEffect, useRef, useState } from "react";

interface ForfeitDialogProps {
  peerName: string;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}

/**
 * Confirms a forfeit before it is sent. A forfeit is an encrypted terminal
 * state and cannot be undone, so the action needs an explicit second step.
 */
export function ForfeitDialog({ peerName, onCancel, onConfirm }: ForfeitDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmedRef = useRef(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  async function confirm() {
    if (busy) {
      return;
    }

    setBusy(true);
    try {
      await onConfirm();
      confirmedRef.current = true;
      dialogRef.current?.close();
    } catch {
      // Keep the dialog open so the caller can report the failure and the
      // user can try again.
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="forfeit-dialog"
      aria-labelledby="forfeit-dialog-title"
      aria-describedby="forfeit-dialog-description"
      onClose={() => {
        if (!confirmedRef.current) {
          onCancel();
        }
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !busy) {
          dialogRef.current?.close();
        }
      }}
    >
      <h2 id="forfeit-dialog-title">Forfeit Game with {peerName}?</h2>
      <p id="forfeit-dialog-description">
        Forfeiting ends the game immediately and counts as a loss for you. You cannot undo it.
      </p>

      <div className="forfeit-dialog-actions">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => dialogRef.current?.close()}
        >
          Cancel
        </button>
        <button
          type="button"
          className="danger-button"
          disabled={busy}
          onClick={() => void confirm()}
        >
          {busy ? "Forfeiting…" : "Forfeit game"}
        </button>
      </div>
    </dialog>
  );
}
