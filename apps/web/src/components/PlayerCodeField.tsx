import { useMemo, useState } from "react";
import { createPlayerCode, savePlayerCodeToPasswordManager } from "../playerCode";
import type { StoredIdentity } from "../storage";

interface PlayerCodeFieldProps {
  identity: StoredIdentity;
  id?: string;
  label?: string;
}

/**
 * Displays the one-line player code as a masked field with a reveal toggle.
 * The value is still selectable and copyable while hidden.
 */
export function PlayerCodeField({
  identity,
  id = "player-code",
  label = "Player code",
}: PlayerCodeFieldProps) {
  const code = useMemo(() => createPlayerCode(identity), [identity]);
  const [revealed, setRevealed] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setStatus("Player code copied.");
    } catch {
      setStatus("Copy failed. Select the code and copy it manually.");
    }
  }

  async function save() {
    setStatus(null);
    const outcome = await savePlayerCodeToPasswordManager(identity);
    setStatus(
      outcome === "credential-api"
        ? "Check your password manager for a save prompt."
        : outcome === "form"
          ? "If your browser offers to save the player code, choose Save. Otherwise copy it."
          : "Could not open a password manager prompt. Copy the code instead.",
    );
  }

  return (
    <div className="secret-field">
      <label htmlFor={id}>{label}</label>
      <div className="secret-field-row">
        <input
          id={id}
          className="secret-input"
          type={revealed ? "text" : "password"}
          readOnly
          value={code}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <button
          type="button"
          className="secret-toggle"
          aria-label={revealed ? "Conceal player code" : "Reveal player code"}
          aria-pressed={revealed}
          aria-controls={id}
          onClick={() => setRevealed((current) => !current)}
        >
          {revealed ? (
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 3l18 18"
              />
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M10.6 6.2A10.9 10.9 0 0 1 12 6c6.5 0 10 6 10 6a17.6 17.6 0 0 1-3.2 3.7M6.6 6.6A17.4 17.4 0 0 0 2 12s3.5 6 10 6a10.7 10.7 0 0 0 4.1-.8"
              />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"
              />
              <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
          )}
        </button>
      </div>
      <div className="secret-field-actions">
        <button type="button" onClick={() => void copy()}>
          Copy player code
        </button>
        <button type="button" className="secondary" onClick={() => void save()}>
          Save to password manager
        </button>
      </div>
      {status && (
        <p role="status" aria-live="polite">
          {status}
        </p>
      )}
    </div>
  );
}
