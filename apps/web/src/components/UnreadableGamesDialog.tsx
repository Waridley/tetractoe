import { useEffect, useRef, useState } from "react";

interface UnreadableGamesDialogProps {
  count: number;
  onAskAgainLater: () => void;
  onDownloadBackup: () => Promise<string>;
  onDelete: () => Promise<void>;
}

/**
 * Offers to clean up games that can no longer be opened. They were created
 * before the rename, so the app cannot read them. Deleting them is unsafe
 * without a backup, so the delete action stays locked until a backup download
 * has been triggered.
 */
export function UnreadableGamesDialog({
  count,
  onAskAgainLater,
  onDownloadBackup,
  onDelete,
}: UnreadableGamesDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const handledRef = useRef(false);
  const [downloading, setDownloading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [downloadedName, setDownloadedName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  const busy = downloading || deleting;

  function askAgainLater() {
    if (busy || handledRef.current) {
      return;
    }
    handledRef.current = true;
    dialogRef.current?.close();
    onAskAgainLater();
  }

  async function downloadBackup() {
    if (busy) {
      return;
    }

    setDownloading(true);
    setError(null);
    try {
      const name = await onDownloadBackup();
      setDownloadedName(name);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not download the backup.");
    } finally {
      setDownloading(false);
    }
  }

  async function remove() {
    if (busy || downloadedName === null) {
      return;
    }

    setDeleting(true);
    setError(null);
    try {
      await onDelete();
      handledRef.current = true;
      dialogRef.current?.close();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete the games.");
    } finally {
      setDeleting(false);
    }
  }

  const gameWord = count === 1 ? "game" : "games";
  const gameWordTitle = count === 1 ? "Game" : "Games";
  const downloaded = downloadedName !== null;

  return (
    <dialog
      ref={dialogRef}
      className="delete-dialog"
      aria-labelledby="unreadable-games-title"
      aria-describedby="unreadable-games-description"
      onClose={() => {
        if (!handledRef.current) {
          handledRef.current = true;
          onAskAgainLater();
        }
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !busy) {
          askAgainLater();
        }
      }}
    >
      <h2 id="unreadable-games-title">
        {downloaded
          ? `Delete ${count} ${gameWordTitle} That Could Not Be Opened?`
          : `Back Up ${count} ${gameWordTitle} That Could Not Be Opened?`}
      </h2>
      <p id="unreadable-games-description">
        {downloaded
          ? `Backup downloaded as ${downloadedName}. Make sure the download finished successfully and that you can find the file before deleting these ${gameWord}. If you are not sure, ask again later and download another backup first.`
          : `These ${gameWord} were created before the rename and can no longer be opened. Download a backup of your games before deleting them. Deleting them without a backup could lose them for good.`}
      </p>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <div className="delete-dialog-actions">
        <button type="button" className="secondary" disabled={busy} onClick={askAgainLater}>
          Ask again later
        </button>
        {downloaded ? (
          <button
            type="button"
            className="danger-button"
            disabled={busy}
            onClick={() => void remove()}
          >
            {deleting ? "Deleting…" : `Delete ${gameWord}`}
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void downloadBackup()}
          >
            {downloading ? "Downloading…" : "Download backup"}
          </button>
        )}
      </div>
    </dialog>
  );
}
