import { useState } from "react";
import { generateDisplayName } from "../displayNames";
import type { DisplaySettings } from "../types";
import { DisplaySettingsControls } from "./DisplaySettingsControls";
import { Throbber } from "./Throbber";

interface OnboardingScreenProps {
  initialName: string;
  settings: DisplaySettings;
  onSettingsChange: (updater: (current: DisplaySettings) => DisplaySettings) => void;
  busy: boolean;
  error: string | null;
  onSubmitName: (name: string) => void;
  onImportBackup: (text: string) => void;
}

export function OnboardingScreen({
  initialName,
  settings,
  onSettingsChange,
  busy,
  error,
  onSubmitName,
  onImportBackup,
}: OnboardingScreenProps) {
  const [name, setName] = useState(initialName);
  const [announcement, setAnnouncement] = useState("");
  const [backup, setBackup] = useState("");
  const [showImport, setShowImport] = useState(false);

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
      <h1 id="onboarding-heading">Set up your player</h1>
      <p>
        Tetralattice keeps your player identity on this device. A random display name has been
        filled in below; edit it or generate another one. The other player will see this name in
        games and invites. Your key fingerprint stays private and is used only to tell players
        apart.
      </p>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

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
          aria-expanded={showImport}
          aria-controls="onboarding-import-panel"
          onClick={() => setShowImport((current) => !current)}
        >
          Import an existing identity
        </button>

        {showImport && (
          <div id="onboarding-import-panel" className="invite-box">
            <p className="muted">
              If you have a Tetralattice identity backup from another device, paste it here.
              Importing replaces the new identity created on this device and restores its contacts
              and device-only archived games.
            </p>
            <label htmlFor="onboarding-backup">Identity backup</label>
            <textarea
              id="onboarding-backup"
              value={backup}
              onChange={(event) => setBackup(event.target.value)}
              rows={5}
            />
            <button
              type="button"
              onClick={() => onImportBackup(backup)}
              disabled={busy || !backup.trim()}
            >
              Import identity
            </button>
          </div>
        )}
      </div>

      <section
        className="onboarding-section"
        aria-labelledby="onboarding-accessibility-heading"
      >
        <h2 id="onboarding-accessibility-heading">Accessibility and display</h2>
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

      {busy && <Throbber label="Setting up your identity…" />}
    </section>
  );
}
