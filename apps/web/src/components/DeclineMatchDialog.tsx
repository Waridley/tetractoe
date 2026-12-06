import { useEffect, useRef, useState } from "react";

const DURATION_KEY = "tetractoe-decline-duration";
const CUSTOM_PREFIX = "custom:";
const MAX_MINUTES = 525_600;

type CustomUnit = "minutes" | "hours" | "days";

const DURATIONS = [
  { value: "0", label: "Just decline (no pause)" },
  { value: "60", label: "1 hour" },
  { value: "240", label: "4 hours" },
  { value: "480", label: "8 hours" },
  { value: "720", label: "12 hours" },
  { value: "1440", label: "1 day" },
  { value: "10080", label: "1 week" },
  { value: "43200", label: "30 days" },
  { value: "indefinite", label: "Indefinitely (block)" },
  { value: "custom", label: "Custom…" },
] as const;

interface LoadedDuration {
  value: string;
  customValue: string;
  customUnit: CustomUnit;
}

function loadDuration(): LoadedDuration {
  const fallback: LoadedDuration = {
    value: "0",
    customValue: "2",
    customUnit: "hours",
  };

  try {
    const stored = localStorage.getItem(DURATION_KEY);
    if (stored?.startsWith(CUSTOM_PREFIX)) {
      const [rawValue, rawUnit] = stored.slice(CUSTOM_PREFIX.length).split(":");
      const parsed = Number(rawValue);
      if (
        Number.isInteger(parsed) &&
        parsed > 0 &&
        (rawUnit === "minutes" || rawUnit === "hours" || rawUnit === "days")
      ) {
        return { value: "custom", customValue: rawValue, customUnit: rawUnit };
      }
      return fallback;
    }
    if (stored && DURATIONS.some((option) => option.value === stored)) {
      return { ...fallback, value: stored };
    }
  } catch {
    // Fall back to the default when local storage is unavailable.
  }
  return fallback;
}

function saveDuration(value: string) {
  try {
    localStorage.setItem(DURATION_KEY, value);
  } catch {
    // Remembering the choice is a convenience; it does not block declining.
  }
}

function customMinutes(value: string, unit: CustomUnit): number | null {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return null;
  }
  const multiplier = unit === "minutes" ? 1 : unit === "hours" ? 60 : 1440;
  const minutes = parsed * multiplier;
  return minutes <= MAX_MINUTES ? minutes : null;
}

interface DeclineMatchDialogProps {
  peerName: string;
  kind: "match" | "rematch";
  onCancel: () => void;
  onConfirm: (durationMinutes: number | null) => void;
}

/**
 * Chooses how long a declined player is barred from starting another match.
 * The last choice is remembered, custom durations are supported, and an
 * indefinite block needs a second confirmation before it is applied.
 */
export function DeclineMatchDialog({
  peerName,
  kind,
  onCancel,
  onConfirm,
}: DeclineMatchDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmedRef = useRef(false);
  const initial = loadDuration();
  const [duration, setDuration] = useState(initial.value);
  const [customValue, setCustomValue] = useState(initial.customValue);
  const [customUnit, setCustomUnit] = useState<CustomUnit>(initial.customUnit);
  const [customError, setCustomError] = useState<string | null>(null);
  const [confirmingBlock, setConfirmingBlock] = useState(false);
  const label = kind === "rematch" ? "rematch" : "match";

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  function chooseDuration(value: string) {
    setDuration(value);
    setConfirmingBlock(false);
    setCustomError(null);
    saveDuration(
      value === "custom" ? `${CUSTOM_PREFIX}${customValue}:${customUnit}` : value,
    );
  }

  function changeCustomValue(value: string) {
    setCustomValue(value);
    setCustomError(null);
    saveDuration(`${CUSTOM_PREFIX}${value}:${customUnit}`);
  }

  function changeCustomUnit(unit: CustomUnit) {
    setCustomUnit(unit);
    setCustomError(null);
    saveDuration(`${CUSTOM_PREFIX}${customValue}:${unit}`);
  }

  function confirm() {
    if (duration === "indefinite" && !confirmingBlock) {
      setConfirmingBlock(true);
      return;
    }

    let minutes: number | null;
    if (duration === "custom") {
      minutes = customMinutes(customValue, customUnit);
      if (minutes === null) {
        setCustomError("Enter a whole number from 1 minute up to 365 days.");
        return;
      }
    } else if (duration === "indefinite") {
      minutes = null;
    } else {
      minutes = Number(duration);
    }

    confirmedRef.current = true;
    onConfirm(minutes);
    dialogRef.current?.close();
  }

  const description =
    duration === "0"
      ? `${peerName} can start another match immediately. This only declines the current ${label}.`
      : duration === "indefinite"
        ? `${peerName} will not be able to start another match with you and will be moved to your blocked list.`
        : `${peerName} will not be able to start another match with you for the selected time.`;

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
        Decline {kind === "rematch" ? "Rematch" : "Match"} with {peerName}?
      </h2>
      <p id="decline-dialog-description">{description}</p>

      <div className="decline-dialog-field">
        <label htmlFor="decline-duration">Pause new matches for</label>
        <select
          id="decline-duration"
          value={duration}
          disabled={confirmingBlock}
          onChange={(event) => chooseDuration(event.target.value)}
        >
          {DURATIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      {duration === "custom" && (
        <div className="decline-dialog-custom">
          <label htmlFor="decline-custom-value">Custom pause</label>
          <div className="decline-dialog-custom-row">
            <input
              id="decline-custom-value"
              type="number"
              min={1}
              step={1}
              inputMode="numeric"
              value={customValue}
              disabled={confirmingBlock}
              onChange={(event) => changeCustomValue(event.target.value)}
            />
            <select
              id="decline-custom-unit"
              aria-label="Custom duration unit"
              value={customUnit}
              disabled={confirmingBlock}
              onChange={(event) => changeCustomUnit(event.target.value as CustomUnit)}
            >
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </div>
          {customError && (
            <p className="alert" role="alert">
              {customError}
            </p>
          )}
          <p className="hint">Up to 365 days.</p>
        </div>
      )}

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
