import { useEffect, useState } from "react";
import {
  disableNotifications,
  enableNotifications,
  getNotificationState,
  NOTIFICATIONS_CHANGED_EVENT,
  notificationsSupported,
  type NotificationState,
} from "../notifications";

interface NotificationSettingsProps {
  relayReady: boolean;
}

export function NotificationSettings({ relayReady }: NotificationSettingsProps) {
  const [state, setState] = useState<NotificationState>({
    supported: false,
    permission: "default",
    subscribed: false,
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const next = await getNotificationState();
        if (!cancelled) {
          setState(next);
        }
      } catch {
        if (!cancelled) {
          setState({
            supported: notificationsSupported(),
            permission: notificationsSupported() ? Notification.permission : "denied",
            subscribed: false,
          });
        }
      }
    }

    function handleChanged() {
      void load();
    }

    void load();
    // Enabling from the in-game prompt updates this row immediately.
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, handleChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, handleChanged);
    };
  }, []);

  async function toggleNotifications() {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const result = state.subscribed ? await disableNotifications() : await enableNotifications();
      setMessage(result);
      setState(await getNotificationState());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update notification settings.");
      setState(await getNotificationState());
    } finally {
      setBusy(false);
    }
  }

  const permissionBlocked = state.permission === "denied";

  return (
    <div className="setting-row notification-settings">
      <p>
        <strong>Notifications</strong>
      </p>
      <p className="hint">
        Get a notification when your opponent moves, a game ends, or your opponent nudges you.
      </p>
      {!state.supported ? (
        <p className="muted">
          Install Tetractoe to use notifications.
        </p>
      ) : (
        <>
          {permissionBlocked && (
            <p className="alert" role="alert">
              Notifications are blocked for this site. Allow them in your browser settings first.
            </p>
          )}
          <button
            type="button"
            onClick={() => void toggleNotifications()}
            disabled={busy || !relayReady || (permissionBlocked && !state.subscribed)}
          >
            {state.subscribed ? "Disable notifications" : "Enable notifications"}
          </button>
          {!relayReady && <p className="muted">Connect to change notification settings.</p>}
        </>
      )}
      {message && (
        <p role="status" aria-live="polite">
          {message}
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
