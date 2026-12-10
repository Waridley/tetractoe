import { useState } from "react";
import type { DisplaySettings } from "../types";
import type { StoredIdentity } from "../storage";
import { DisplaySettingsControls } from "./DisplaySettingsControls";
import { GearIcon } from "./ActionIcons";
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
        <h2 id="settings-heading">
          <GearIcon className="heading-icon" />
          Settings
        </h2>

        <div className="settings-groups">
          <section className="settings-group" aria-labelledby="settings-display-heading">
            <h3 id="settings-display-heading">Display</h3>
            <p className="muted">
              Choose how the game looks and how large text and controls appear.
            </p>
            <DisplaySettingsControls settings={settings} onChange={onSettingsChange} />
          </section>

          <section className="settings-group" aria-labelledby="settings-notifications-heading">
            <h3 id="settings-notifications-heading">Notifications</h3>
            <NotificationSettings relayReady={relayReady} />
          </section>

          <section className="settings-group" aria-labelledby="settings-backup-heading">
            <h3 id="settings-backup-heading">Backup and restore</h3>
            <p className="muted">
              Keep a copy of this player so you can restore it later or move it to another device.
            </p>

            <div className="settings-action">
              <button type="button" onClick={onExportBackup}>
                Download player backup
              </button>
              <p className="hint">
                Anyone with this file can play as you, so keep it somewhere safe.
              </p>
            </div>

            <div className="settings-action">
              <label htmlFor="backup-file">Restore from a backup file</label>
              <input
                key={backupFileInputKey}
                id="backup-file"
                type="file"
                accept="application/json,.json"
                onChange={(event) => onSelectBackupFile(event.currentTarget.files?.[0])}
              />
              <p className="muted">
                You will be asked to confirm before your current player is replaced.
              </p>
              {backupStatus && (
                <p role="status" aria-live="polite">
                  {backupStatus}
                </p>
              )}
            </div>
          </section>

          <section className="settings-group" aria-labelledby="settings-player-code-heading">
            <h3 id="settings-player-code-heading">Player code</h3>
            <p className="muted">
              Use a short code to save this player or move it to another device without a file.
            </p>

            <div className="settings-action">
              <button
                type="button"
                onClick={() => setShowPlayerCode((current) => !current)}
                aria-expanded={showPlayerCode}
                aria-controls="player-code-panel"
              >
                {showPlayerCode ? "Hide player code" : "Show player code"}
              </button>
              <p className="hint">
                Anyone with this code can play as you. Save it in your password manager. It does
                not include your contacts or games.
              </p>
              {showPlayerCode && (
                <div id="player-code-panel">
                  <PlayerCodeField identity={identity} />
                </div>
              )}
            </div>

            <div className="settings-action">
              <label htmlFor="restore-player-code">Restore from a player code</label>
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
                You will be asked to confirm before your current player is replaced. Contacts
                return from your games as they load.
              </p>
              {playerCodeStatus && (
                <p role="status" aria-live="polite">
                  {playerCodeStatus}
                </p>
              )}
            </div>
          </section>

          <section className="settings-group" aria-labelledby="settings-history-heading">
            <h3 id="settings-history-heading">Game history</h3>
            <p className="muted">
              Add games and results shared by another player, or bring back games you closed.
            </p>

            <div className="settings-action">
              <label htmlFor="contact-share-file">Import game history</label>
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

            <div className="settings-action">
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

          <section className="settings-group" aria-labelledby="settings-players-heading">
            <h3 id="settings-players-heading">Players</h3>
            <p className="muted">Players you have blocked cannot start new games with you.</p>
            <button type="button" onClick={onOpenBlockedPlayers}>
              Blocked players
            </button>
          </section>
        </div>
      </section>
    </>
  );
}
