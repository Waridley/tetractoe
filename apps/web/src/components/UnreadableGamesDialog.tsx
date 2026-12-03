import { useEffect, useRef, useState } from "react";

interface UnreadableGamesDialogProps {
  count: number;
  onKeep: () => void;
  onDelete: () => Promise<void>;
}

/**
 * Offers to clean up games that can no longer be opened on this device. They
 * were created before the rename, so their encrypted state cannot be read.
 */
export function UnreadableGamesDialog({
  count,
  onKeep,
  onDelete,
}: UnreadableGamesDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const handledRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  function keep() {
    if (busy || handledRef.current) {
      return;
    }
    handledRef.current = true;
    dialogRef.current?.close();
    onKeep();
  }

  async function remove() {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await onDelete();
      handledRef.current = true;
      dialogRef.current?.close();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete the games.");
    } finally {
      setBusy(false);
    }
  }

  const gameWord = count === 1 ? "game" : "games";

  return (
    <dialog
      ref={dialogRef}
      className="delete-dialog"
      aria-labelledby="unreadable-games-title"
      aria-describedby="unreadable-games-description"
      onClose={() => {
        if (!handledRef.current) {
          handledRef.current = true;
          onKeep();
        }
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !busy) {
          keep();
        }
      }}
    >
      <h2 id="unreadable-games-title">
        Delete {count} {gameWord} that could not be opened?
      </h2>
      <p id="unreadable-games-description">
        These {gameWord} were created before the rename and can no longer be decrypted on this
        device. Deleting them removes them from your game history and this device. You can
        restore deleted games from Settings. The relay keeps the encrypted copies until its
        retention window ends.
      </p>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <div className="delete-dialog-actions">
        <button type="button" className="secondary" disabled={busy} onClick={keep}>
          Keep {gameWord}
        </button>
        <button
          type="button"
          className="danger-button"
          disabled={busy}
          onClick={() => void remove()}
        >
          {busy ? "Deleting…" : `Delete ${gameWord}`}
        </button>
      </div>
    </dialog>
  );
}
