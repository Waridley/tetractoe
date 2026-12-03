import { useEffect, useRef, useState } from "react";

interface DeleteGameDialogProps {
  peerName: string;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}

/**
 * Confirms removal of a finished game from this device's game log. The relay
 * may keep the encrypted game until its retention window ends, so the dialog
 * does not claim that the shared copy is destroyed everywhere.
 */
export function DeleteGameDialog({
  peerName,
  onCancel,
  onConfirm,
}: DeleteGameDialogProps) {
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
      className="delete-dialog"
      aria-labelledby="delete-dialog-title"
      aria-describedby="delete-dialog-description"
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
      <h2 id="delete-dialog-title">Delete game with {peerName}?</h2>
      <p id="delete-dialog-description">
        This removes the finished game from your game history and this device. The relay
        keeps the encrypted game until its retention window ends. You can restore deleted
        games from Settings. It can still appear on another device.
      </p>

      <div className="delete-dialog-actions">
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
          {busy ? "Deleting…" : "Delete game"}
        </button>
      </div>
    </dialog>
  );
}
