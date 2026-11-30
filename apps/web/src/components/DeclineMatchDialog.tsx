import { useEffect, useRef, useState } from "react";

const DURATION_KEY = "tetralattice-decline-duration";

const DURATIONS = [
  { value: "60", label: "1 hour" },
  { value: "1440", label: "1 day" },
  { value: "10080", label: "1 week" },
  { value: "43200", label: "30 days" },
  { value: "indefinite", label: "Indefinitely (block)" },
] as const;

function loadDuration(): string {
  try {
    const stored = localStorage.getItem(DURATION_KEY);
    if (stored && DURATIONS.some((option) => option.value === stored)) {
      return stored;
    }
  } catch {
    // Fall back to the default when local storage is unavailable.
  }
  return "1440";
}

interface DeclineMatchDialogProps {
  peerName: string;
  kind: "match" | "rematch";
  onCancel: () => void;
  onConfirm: (durationMinutes: number | null) => void;
}

/**
 * Chooses how long a declined player is barred from starting another match.
 * The last choice is remembered, and an indefinite block needs a second
 * confirmation before it is applied.
 */
export function DeclineMatchDialog({
  peerName,
  kind,
  onCancel,
  onConfirm,
}: DeclineMatchDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmedRef = useRef(false);
  const [duration, setDuration] = useState(loadDuration);
  const [confirmingBlock, setConfirmingBlock] = useState(false);
  const label = kind === "rematch" ? "rematch" : "match";

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  function remember(value: string) {
    setDuration(value);
    setConfirmingBlock(false);
    try {
      localStorage.setItem(DURATION_KEY, value);
    } catch {
      // Remembering the choice is a convenience; it does not block declining.
    }
  }

  function confirm() {
    if (duration === "indefinite" && !confirmingBlock) {
      setConfirmingBlock(true);
      return;
    }

    confirmedRef.current = true;
    onConfirm(duration === "indefinite" ? null : Number(duration));
    dialogRef.current?.close();
  }

  return (
    <dialog
      ref={dialogRef}
      className="decline-dialog"
      aria-labelledby="decline-dialog-title"
      aria-describedby="decline-dialog-description"
      onClose={() => {
        if (!confirmedRef.current) {
          onCancel();
        }
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          dialogRef.current?.close();
        }
      }}
    >
      <h2 id="decline-dialog-title">
        Decline {label} with {peerName}?
      </h2>
      <p id="decline-dialog-description">
        {peerName} will not be able to start another match with you for the selected time.
        {duration === "indefinite"
          ? " They will also be moved to your blocked list."
          : ""}
      </p>

      <div className="decline-dialog-field">
        <label htmlFor="decline-duration">Pause new matches for</label>
        <select
          id="decline-duration"
          value={duration}
          disabled={confirmingBlock}
          onChange={(event) => remember(event.target.value)}
        >
          {DURATIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      {confirmingBlock && (
        <div className="decline-dialog-warning" role="alert">
          <p>
            Blocking {peerName} indefinitely is a severe action. They cannot start any new match
            with you until you unblock them from your blocked list.
          </p>
          <button type="button" className="secondary" onClick={() => setConfirmingBlock(false)}>
            Go back
          </button>
        </div>
      )}

      <div className="decline-dialog-actions">
        <button type="button" className="secondary" onClick={() => dialogRef.current?.close()}>
          Cancel
        </button>
        {confirmingBlock ? (
          <button type="button" className="danger-button" onClick={confirm}>
            Block permanently
          </button>
        ) : (
          <button type="button" className="danger-button" onClick={confirm}>
            Decline {label}
          </button>
        )}
      </div>
    </dialog>
  );
}
