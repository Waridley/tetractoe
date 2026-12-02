import { useEffect, useRef, useState } from "react";

export type ContactActionKind = "block" | "delete";

interface ContactActionDialogProps {
  kind: ContactActionKind;
  peerName: string;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
  onSuccess?: () => void;
}

/**
 * Confirms blocking a contact indefinitely or removing the contact from this
 * device. Removing a contact does not delete the game history.
 */
export function ContactActionDialog({
  kind,
  peerName,
  onCancel,
  onConfirm,
  onSuccess,
}: ContactActionDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmedRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    setError(null);
    try {
      await onConfirm();
      confirmedRef.current = true;
      dialogRef.current?.close();
      onSuccess?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The action could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  const blocked = kind === "block";
  const title = blocked ? `Block ${peerName}?` : `Delete contact ${peerName}?`;
  const description = blocked
    ? `${peerName} will not be able to start new matches with you until you unblock them from your blocked list. Their contact is moved to the blocked list and existing game history is kept.`
    : `This removes ${peerName} from your contact book on this device. Existing games and their history stay available. A new invite from ${peerName} can add them again.`;
  const actionLabel = blocked
    ? busy
      ? "Blocking…"
      : "Block player"
    : busy
      ? "Deleting…"
      : "Delete contact";

  return (
    <dialog
      ref={dialogRef}
      className="delete-dialog"
      aria-labelledby="contact-action-dialog-title"
      aria-describedby="contact-action-dialog-description"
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
      <h2 id="contact-action-dialog-title">{title}</h2>
      <p id="contact-action-dialog-description">{description}</p>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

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
          className={blocked ? "danger-button" : "secondary"}
          disabled={busy}
          onClick={() => void confirm()}
        >
          {actionLabel}
        </button>
      </div>
    </dialog>
  );
}
