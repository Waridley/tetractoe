import { useState } from "react";
import { Throbber } from "./Throbber";

interface OnboardingScreenProps {
  generatedName: string;
  busy: boolean;
  error: string | null;
  onAcceptGenerated: () => void;
  onRegenerate: () => void;
  onSubmitName: (name: string) => void;
  onImportBackup: (text: string) => void;
}

export function OnboardingScreen({
  generatedName,
  busy,
  error,
  onAcceptGenerated,
  onRegenerate,
  onSubmitName,
  onImportBackup,
}: OnboardingScreenProps) {
  const [name, setName] = useState("");
  const [backup, setBackup] = useState("");
  const [showImport, setShowImport] = useState(false);

  return (
    <section className="join-card onboarding-card" aria-labelledby="onboarding-heading">
      <h1 id="onboarding-heading">Set up your player</h1>
      <p>
        Tetralattice keeps your player identity on this device. Choose a display name now; the
        other player will see it in games and invites. Your key fingerprint stays private and is
        used only to tell players apart.
      </p>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <div className="generated-name-box">
        <p className="muted">Suggested name</p>
        <p className="generated-name" aria-live="polite">
          {generatedName}
        </p>
        <div className="toolbar">
          <button type="button" onClick={onAcceptGenerated} disabled={busy}>
            Use this name
          </button>
          <button type="button" className="secondary" onClick={onRegenerate} disabled={busy}>
            Try another name
          </button>
        </div>
      </div>

      <form
        className="name-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmitName(name);
        }}
      >
        <label htmlFor="onboarding-name">Or choose your own display name</label>
        <input
          id="onboarding-name"
          type="text"
          value={name}
          maxLength={60}
          autoComplete="nickname"
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" disabled={busy || !name.trim()}>
          Save name and continue
        </button>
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

      {busy && <Throbber label="Setting up your identity…" />}
    </section>
  );
}
