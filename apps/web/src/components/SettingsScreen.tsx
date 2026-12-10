import { useState } from "react";
import type { DisplaySettings } from "../types";
import type { StoredIdentity } from "../storage";
import { DisplaySettingsControls } from "./DisplaySettingsControls";
import { NotificationSettings } from "./NotificationSettings";
import { PlayerCodeField } from "./PlayerCodeField";

interface SettingsScreenProps {
  settings: DisplaySettings;
  onSettingsChange: (updater: (current: DisplaySettings) => DisplaySettings) => void;
  identity: StoredIdentity;
  relayReady: boolean;
  onBack: () => void;
  onExportBackup: () => void;
  backupStatus: string | null;
  backupFileInputKey: number;
  onSelectBackupFile: (file: File | undefined) => void;
  playerCodeStatus: string | null;
  onRestorePlayerCode: (text: string) => void;
  contactShareFileInputKey: number;
  contactShareStatus: string | null;
  onSelectContactShareFile: (file: File | undefined) => void;
  onOpenBlockedPlayers: () => void;
  restoringGames: boolean;
  restoreGamesStatus: string | null;
  onRestoreDeletedGames: () => void;
}

export function SettingsScreen({
  settings,
  onSettingsChange,
  identity,
  relayReady,
  onBack,
  onExportBackup,
  backupStatus,
  backupFileInputKey,
  onSelectBackupFile,
  playerCodeStatus,
  onRestorePlayerCode,
  contactShareFileInputKey,
  contactShareStatus,
  onSelectContactShareFile,
  onOpenBlockedPlayers,
  restoringGames,
  restoreGamesStatus,
  onRestoreDeletedGames,
}: SettingsScreenProps) {
  const [showPlayerCode, setShowPlayerCode] = useState(false);
  const [restoreCode, setRestoreCode] = useState("");

  return (
    <>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          <span aria-hidden="true">←</span> Back
        </button>
      </div>

      <section className="settings-screen" aria-labelledby="settings-heading">
        <h2 id="settings-heading">Settings</h2>

        <DisplaySettingsControls settings={settings} onChange={onSettingsChange} />

        <NotificationSettings relayReady={relayReady} />

        <div className="invite-box">
          <label htmlFor="backup-file">Player backup file</label>
          <button type="button" onClick={onExportBackup}>
            Download player backup
          </button>
          <p className="hint">
            The downloaded file contains your private key. Anyone with it can play as you.
          </p>
          <input
            key={backupFileInputKey}
            id="backup-file"
            type="file"
            accept="application/json,.json"
            onChange={(event) => onSelectBackupFile(event.currentTarget.files?.[0])}
          />
          <p className="muted">
            Choose a backup file to restore this player. You will be asked to confirm before your
            current player is replaced.
          </p>
        </div>

        {backupStatus && (
          <p role="status" aria-live="polite">
            {backupStatus}
          </p>
        )}

        <div className="invite-box">
          <button
            type="button"
            onClick={() => setShowPlayerCode((current) => !current)}
            aria-expanded={showPlayerCode}
            aria-controls="player-code-panel"
          >
            {showPlayerCode ? "Hide player code" : "Show player code"}
          </button>
          <p className="hint">
            Anyone with this code can play as you. Save it in your password
            manager. It does not include your contacts or games.
          </p>
          {showPlayerCode && (
            <div id="player-code-panel">
              <PlayerCodeField identity={identity} />
            </div>
          )}
        </div>

        <div className="invite-box">
          <label htmlFor="restore-player-code">Restore from player code</label>
          <textarea
            id="restore-player-code"
            value={restoreCode}
            rows={3}
            onChange={(event) => setRestoreCode(event.currentTarget.value)}
          />
          <button
            type="button"
            onClick={() => onRestorePlayerCode(restoreCode)}
            disabled={!restoreCode.trim()}
          >
            Restore player
          </button>
          <p className="muted">
            You will be asked to confirm before your current player is replaced.
            Contacts return from your games as they load.
          </p>
          {playerCodeStatus && (
            <p role="status" aria-live="polite">
              {playerCodeStatus}
            </p>
          )}
        </div>

        <div className="invite-box">
          <label htmlFor="contact-share-file">Game history from another player</label>
          <input
            key={contactShareFileInputKey}
            id="contact-share-file"
            type="file"
            accept="application/json,.json"
            onChange={(event) => onSelectContactShareFile(event.currentTarget.files?.[0])}
          />
          <p className="muted">
            Choose a game history file sent by another player. Their games and statistics are
            added to yours.
          </p>
          {contactShareStatus && (
            <p role="status" aria-live="polite">
              {contactShareStatus}
            </p>
          )}
        </div>

        <div className="setting-row">
          <button type="button" onClick={onOpenBlockedPlayers}>
            Blocked players
          </button>
        </div>

        <div className="setting-row">
          <button type="button" onClick={onRestoreDeletedGames} disabled={restoringGames}>
            Restore deleted games
          </button>
          {restoringGames && (
            <p className="muted" role="status" aria-live="polite">
              Restoring closed games…
            </p>
          )}
          {restoreGamesStatus && (
            <p role="status" aria-live="polite">
              {restoreGamesStatus}
            </p>
          )}
        </div>
      </section>
    </>
  );
}
