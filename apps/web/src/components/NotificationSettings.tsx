import { useEffect, useState } from "react";
import {
  getTurnReminders,
  saveTurnReminders,
  type TurnReminderSettings,
} from "../api";
import {
  disableNotifications,
  enableNotifications,
  getNotificationState,
  NOTIFICATIONS_CHANGED_EVENT,
  notificationsSupported,
  type NotificationState,
} from "../notifications";
import { InlineFeedback } from "./InlineFeedback";

interface NotificationSettingsProps {
  relayReady: boolean;
}

function deviceTimeZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function formatTime(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return time;
  }
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  try {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  } catch {
    return time;
  }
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

  const [reminders, setReminders] = useState<TurnReminderSettings>({
    enabled: false,
    times: [],
    timezone: deviceTimeZone(),
  });
  const [reminderTime, setReminderTime] = useState("09:00");
  const [reminderBusy, setReminderBusy] = useState(false);
  const [reminderMessage, setReminderMessage] = useState<string | null>(null);
  const [reminderError, setReminderError] = useState<string | null>(null);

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

  useEffect(() => {
    if (!state.subscribed) {
      setReminders({ enabled: false, times: [], timezone: deviceTimeZone() });
      return;
    }
    if (!relayReady) {
      return;
    }

    let cancelled = false;

    async function loadReminders() {
      try {
        const next = await getTurnReminders();
        if (!cancelled) {
          setReminders({
            ...next,
            timezone: next.timezone || deviceTimeZone(),
          });
          setReminderError(null);
        }
      } catch {
        if (!cancelled) {
          setReminderError("Could not load turn reminders.");
        }
      }
    }

    void loadReminders();
    return () => {
      cancelled = true;
    };
  }, [state.subscribed, relayReady]);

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

  async function persistReminders(
    next: TurnReminderSettings,
    successMessage: string,
  ): Promise<void> {
    setReminderBusy(true);
    setReminderMessage(null);
    setReminderError(null);
    try {
      const saved = await saveTurnReminders({
        ...next,
        timezone: deviceTimeZone(),
      });
      setReminders(saved);
      setReminderMessage(successMessage);
    } catch (caught) {
      setReminderError(
        caught instanceof Error ? caught.message : "Could not update turn reminders.",
      );
    } finally {
      setReminderBusy(false);
    }
  }

  async function toggleReminders(enabled: boolean) {
    await persistReminders(
      { ...reminders, enabled },
      enabled ? "Turn reminders enabled." : "Turn reminders paused.",
    );
  }

  async function addReminderTime() {
    if (!reminderTime) {
      return;
    }
    if (reminders.times.includes(reminderTime)) {
      setReminderMessage("That time is already set.");
      return;
    }

    const times = [...reminders.times, reminderTime].sort();
    await persistReminders(
      { enabled: true, times, timezone: reminders.timezone },
      `${formatTime(reminderTime)} reminder added.`,
    );
  }

  async function removeReminderTime(time: string) {
    const times = reminders.times.filter((value) => value !== time);
    await persistReminders(
      {
        enabled: reminders.enabled && times.length > 0,
        times,
        timezone: reminders.timezone,
      },
      `${formatTime(time)} reminder removed.`,
    );
  }

  const permissionBlocked = state.permission === "denied";
  const canEditReminders = state.subscribed && relayReady;
  const maxTimesReached = reminders.times.length >= 8;

  return (
    <div className="setting-row notification-settings">
      <p>
        <strong>Move notifications</strong>
      </p>
      <p className="hint">
        Get a notification when your opponent moves or a game ends.
      </p>
      {!state.supported ? (
        <p className="muted">
          Install Tetractoe to use move notifications.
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
            {state.subscribed ? "Disable move notifications" : "Enable move notifications"}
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

      {!state.subscribed ? (
        state.supported && (
          <p className="muted">
            Turn reminders become available when move notifications are on.
          </p>
        )
      ) : (
        <div className="notification-reminders">
          <p>
            <strong>Turn reminders</strong>
          </p>
          <p className="hint">
            Get a reminder at the times you choose when a game is waiting for your move.
          </p>

          <label className="reminder-toggle">
            <input
              type="checkbox"
              checked={reminders.enabled}
              onChange={(event) => void toggleReminders(event.currentTarget.checked)}
              disabled={reminderBusy || !canEditReminders || reminders.times.length === 0}
            />
            Remind me when it&apos;s my turn
          </label>

          <ul className="reminder-times" aria-label="Turn reminder times">
            {reminders.times.length === 0 ? (
              <li className="muted">No reminder times yet.</li>
            ) : (
              reminders.times.map((time) => (
                <li key={time}>
                  <span>{formatTime(time)}</span>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void removeReminderTime(time)}
                    disabled={reminderBusy || !canEditReminders}
                    aria-label={`Remove reminder at ${formatTime(time)}`}
                  >
                    Remove
                  </button>
                </li>
              ))
            )}
          </ul>

          <div className="reminder-add-row">
            <label htmlFor="reminder-time">Add a reminder time</label>
            <input
              id="reminder-time"
              type="time"
              value={reminderTime}
              onChange={(event) => setReminderTime(event.currentTarget.value)}
              disabled={reminderBusy || !canEditReminders || maxTimesReached}
            />
            <button
              type="button"
              onClick={() => void addReminderTime()}
              disabled={reminderBusy || !canEditReminders || maxTimesReached || !reminderTime}
            >
              Add time
            </button>
          </div>
          {maxTimesReached && (
            <p className="muted">You can set up to 8 reminder times.</p>
          )}
          {!relayReady && <p className="muted">Connect to change reminder times.</p>}

          <InlineFeedback
            error={reminderError}
            message={reminderMessage}
            className="inline-feedback"
          />
        </div>
      )}
    </div>
  );
}
