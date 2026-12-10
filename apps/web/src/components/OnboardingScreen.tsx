import { useState } from "react";
import { generateDisplayName } from "../displayNames";
import type { DisplaySettings } from "../types";
import type { StoredIdentity } from "../storage";
import { DisplaySettingsControls } from "./DisplaySettingsControls";
import { PlayerCodeField } from "./PlayerCodeField";
import { ScreenStatus } from "./ScreenStatus";
import { InlineFeedback } from "./InlineFeedback";

interface OnboardingScreenProps {
  initialName: string;
  identity: StoredIdentity;
  settings: DisplaySettings;
  onSettingsChange: (updater: (current: DisplaySettings) => DisplaySettings) => void;
  busy: boolean;
  error: string | null;
  onSubmitName: (name: string) => void;
  onImportBackup: (text: string) => void;
  onImportPlayerCode: (text: string) => void;
}

export function OnboardingScreen({
  initialName,
  identity,
  settings,
  onSettingsChange,
  busy,
  error,
  onSubmitName,
  onImportBackup,
  onImportPlayerCode,
}: OnboardingScreenProps) {
  const [name, setName] = useState(initialName);
  const [announcement, setAnnouncement] = useState("");
  const [backup, setBackup] = useState<{ name: string; text: string } | null>(null);
  const [playerCode, setPlayerCode] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const [showIdentityInfo, setShowIdentityInfo] = useState(false);

  async function selectBackupFile(file: File | undefined) {
    if (!file) {
      setBackup(null);
      setFileError(null);
      return;
    }

    try {
      const text = await file.text();
      setBackup({ name: file.name, text });
      setFileError(null);
    } catch {
      setBackup(null);
      setFileError("Could not read the backup file.");
    }
  }

  function regenerate() {
    if (busy) {
      return;
    }

    let next = generateDisplayName();
    while (next === name) {
      next = generateDisplayName();
    }
    setName(next);
    setAnnouncement(`Suggested name: ${next}`);
  }

  return (
    <section className="join-card onboarding-card" aria-labelledby="onboarding-heading">
      <h1 id="onboarding-heading">Set Up Your Player</h1>
      <p>
        Tetractoe saves your player profile here. A random display name has been filled in below;
        edit it or generate another one. The other player will see this name in games and invites.
      </p>

      <div className="onboarding-warning">
        <div className="onboarding-warning-row">
          <p className="onboarding-warning-text">
            <strong>Don&rsquo;t delete this site&rsquo;s browser data.</strong> Your player is
            stored only in this browser, so clearing it deletes your player and saved games for
            good.
          </p>
          <button
            type="button"
            className="info-button"
            aria-label="More about player identity"
            aria-expanded={showIdentityInfo}
            aria-controls="onboarding-identity-info"
            onClick={() => setShowIdentityInfo((current) => !current)}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
              <circle
                cx="12"
                cy="12"
                r="9.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              />
              <circle cx="12" cy="7.75" r="1.35" fill="currentColor" />
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                d="M12 11.25v5.5"
              />
            </svg>
          </button>
        </div>
        {showIdentityInfo && (
          <p id="onboarding-identity-info" className="onboarding-identity-info">
            A player is created on the device where you set it up as a public/private key pair and
            is not tied to any online account. The private key determines your identity. You can
            move your player to another device, or back it up and restore it later.
          </p>
        )}
      </div>

      <form
        id="onboarding-name-form"
        className="name-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmitName(name);
        }}
      >
        <label htmlFor="onboarding-name">Display name</label>
        <input
          id="onboarding-name"
          type="text"
          value={name}
          maxLength={60}
          autoComplete="nickname"
          aria-describedby="onboarding-name-hint"
          onChange={(event) => setName(event.target.value)}
        />
        <p id="onboarding-name-hint" className="muted">
          Leave the suggested name as-is, edit it, or generate a different random name.
        </p>
        <p className="sr-only" aria-live="polite">
          {announcement}
        </p>
        <div className="name-form-actions">
          <button type="button" className="secondary" onClick={regenerate} disabled={busy}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 12a9 9 0 0 1 15-6.7L21 8"
              />
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21 3v5h-5"
              />
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21 12a9 9 0 0 1-15 6.7L3 16"
              />
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 21v-5h5"
              />
            </svg>
            Random
          </button>
        </div>
      </form>

      <div className="onboarding-import">
        <button
          type="button"
          className="secondary"
          aria-expanded={showRecovery}
          aria-controls="onboarding-recovery-panel"
          onClick={() => setShowRecovery((current) => !current)}
        >
          {showRecovery ? "Hide player code" : "Show player code"}
        </button>

        {showRecovery && (
          <div id="onboarding-recovery-panel" className="invite-box">
            <p className="muted">
              Save this code in your password manager. It restores your player without a file
              and does not include your contacts or games.
            </p>
            <PlayerCodeField
              identity={{ ...identity, displayName: name.trim() || identity.displayName }}
              id="onboarding-player-code-display"
            />
          </div>
        )}
      </div>

      <div className="onboarding-import">
        <button
          type="button"
          className="secondary"
          aria-expanded={showImport}
          aria-controls="onboarding-import-panel"
          onClick={() => setShowImport((current) => !current)}
        >
          Import an existing player
        </button>

        {showImport && (
          <div id="onboarding-import-panel" className="invite-box">
            <p className="muted">
              If you have a Tetractoe player backup file, choose it here. Importing replaces the new
              player set up here and restores its contacts and saved games.
            </p>
            <InlineFeedback error={fileError} className="inline-feedback" />
            <label htmlFor="onboarding-backup">Player backup file</label>
            <input
              id="onboarding-backup"
              type="file"
              accept="application/json,.json"
              disabled={busy}
              onChange={(event) => void selectBackupFile(event.currentTarget.files?.[0])}
            />
            {backup && <p className="hint">Selected: {backup.name}</p>}
            <button
              type="button"
              onClick={() => backup && onImportBackup(backup.text)}
              disabled={busy || !backup}
            >
              Import player
            </button>

            <label htmlFor="onboarding-player-code">Or paste a player code</label>
            <textarea
              id="onboarding-player-code"
              value={playerCode}
              rows={3}
              disabled={busy}
              onChange={(event) => setPlayerCode(event.currentTarget.value)}
            />
            <p className="muted">
              A player code restores your player without a file. Contacts
              return from your saved games as they load.
            </p>
            <button
              type="button"
              onClick={() => onImportPlayerCode(playerCode)}
              disabled={busy || !playerCode.trim()}
            >
              Restore player
            </button>
          </div>
        )}
      </div>

      <section
        className="onboarding-section"
        aria-labelledby="onboarding-accessibility-heading"
      >
        <h2 id="onboarding-accessibility-heading">Accessibility and Display</h2>
        <p className="muted">
          Adjust scale, contrast, or board display now. You can change these anytime in settings.
        </p>
        <DisplaySettingsControls settings={settings} onChange={onSettingsChange} />
      </section>

      <div className="onboarding-actions">
        <button type="submit" form="onboarding-name-form" disabled={busy || !name.trim()}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="2.25"
              strokeLinecap="round"
              strokeLinejoin="round"
              d="m4.5 12.75 6 6 9-13.5"
            />
          </svg>
          Save
        </button>
      </div>

      <ScreenStatus
        indicator={busy && !error ? "spinner" : "none"}
        text={busy ? "Setting up your player…" : "Choose a display name to continue."}
        error={error}
      />
    </section>
  );
}
