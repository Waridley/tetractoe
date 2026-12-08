import { useEffect, useState } from "react";
import {
  getNotificationPreferences,
  getTurnReminders,
  saveNotificationPreferences,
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

const REMINDER_SLOT_COUNT = 3;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [
  { label: "Monday", value: 1 },
  { label: "Tuesday", value: 2 },
  { label: "Wednesday", value: 3 },
  { label: "Thursday", value: 4 },
  { label: "Friday", value: 5 },
  { label: "Saturday", value: 6 },
  { label: "Sunday", value: 0 },
];

function deviceTimeZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function padReminderTimes(times: string[]): string[] {
  return Array.from(
    { length: REMINDER_SLOT_COUNT },
    (_, index) => times[index] ?? "",
  );
}

function defaultReminders(): TurnReminderSettings {
  return {
    enabled: false,
    times: padReminderTimes([]),
    days: ALL_DAYS,
    timezone: deviceTimeZone(),
  };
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

  const [moveNotifications, setMoveNotifications] = useState(true);
  const [preferenceBusy, setPreferenceBusy] = useState(false);
  const [preferenceMessage, setPreferenceMessage] = useState<string | null>(null);
  const [preferenceError, setPreferenceError] = useState<string | null>(null);

  const [reminders, setReminders] = useState<TurnReminderSettings>(defaultReminders);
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
      setReminders(defaultReminders());
      setMoveNotifications(true);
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
            times: padReminderTimes(next.times),
            days: next.days.length > 0 ? next.days : ALL_DAYS,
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

    async function loadPreferences() {
      try {
        const next = await getNotificationPreferences();
        if (!cancelled) {
          setMoveNotifications(next.moveNotifications);
          setPreferenceError(null);
        }
      } catch {
        if (!cancelled) {
          setPreferenceError("Could not load notification preferences.");
        }
      }
    }

    void loadReminders();
    void loadPreferences();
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

  async function toggleMoveNotifications(enabled: boolean) {
    setMoveNotifications(enabled);
    setPreferenceBusy(true);
    setPreferenceMessage(null);
    setPreferenceError(null);
    try {
      const saved = await saveNotificationPreferences({ moveNotifications: enabled });
      setMoveNotifications(saved.moveNotifications);
      setPreferenceMessage(
        saved.moveNotifications ? "Move notifications are on." : "Move notifications are off.",
      );
    } catch (caught) {
      setMoveNotifications(!enabled);
      setPreferenceError(
        caught instanceof Error ? caught.message : "Could not update move notifications.",
      );
    } finally {
      setPreferenceBusy(false);
    }
  }

  async function persistReminders(
    next: TurnReminderSettings,
    successMessage: string,
  ): Promise<void> {
    const previous = reminders;
    setReminderBusy(true);
    setReminderMessage(null);
    setReminderError(null);
    setReminders({
      ...next,
      times: padReminderTimes(next.times),
      days: next.days,
    });
    try {
      const saved = await saveTurnReminders({
        ...next,
        timezone: deviceTimeZone(),
      });
      setReminders({
        ...saved,
        times: padReminderTimes(saved.times),
        days: saved.days,
      });
      setReminderMessage(successMessage);
    } catch (caught) {
      setReminders(previous);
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

  async function updateReminderTime(index: number, value: string) {
    const times = reminders.times.map((time, position) =>
      position === index ? value : time,
    );
    await persistReminders(
      {
        ...reminders,
        times,
        enabled: reminders.enabled && times.some(Boolean) && reminders.days.length > 0,
      },
      "Turn reminder times updated.",
    );
  }

  async function toggleReminderDay(day: number, checked: boolean) {
    const nextDays = checked
      ? [...reminders.days, day]
      : reminders.days.filter((value) => value !== day);
    nextDays.sort((a, b) => a - b);
    await persistReminders(
      {
        ...reminders,
        days: nextDays,
        enabled:
          reminders.enabled && reminders.times.some(Boolean) && nextDays.length > 0,
      },
      "Reminder days updated.",
    );
  }

  const permissionBlocked = state.permission === "denied";
  const canEdit = state.subscribed && relayReady;
  const hasReminderTime = reminders.times.some(Boolean);
  const hasReminderDays = reminders.days.length > 0;
  const canEnableReminders = hasReminderTime && hasReminderDays;

  return (
    <div className="setting-row notification-settings">
      <p>
        <strong>Notifications</strong>
      </p>
      <p className="hint">
        Turn notifications on this device, then choose what you want to hear about.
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

          {state.subscribed && (
            <>
              <label className="reminder-toggle">
                <input
                  type="checkbox"
                  checked={moveNotifications}
                  onChange={(event) =>
                    void toggleMoveNotifications(event.currentTarget.checked)
                  }
                  disabled={preferenceBusy || !relayReady}
                />
                Notify me when my opponent moves
              </label>
              <p className="hint">
                Sent as soon as your opponent moves or a game ends.
              </p>
              <InlineFeedback
                error={preferenceError}
                message={preferenceMessage}
                className="inline-feedback"
              />
            </>
          )}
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
            Turn reminders become available when notifications are on.
          </p>
        )
      ) : (
        <div className="notification-reminders">
          <p>
            <strong>Turn reminders</strong>
          </p>
          <p className="hint">
            Get up to three reminders a day when a game is waiting for your move.
          </p>

          <label className="reminder-toggle">
            <input
              type="checkbox"
              checked={reminders.enabled}
              onChange={(event) => void toggleReminders(event.currentTarget.checked)}
              disabled={reminderBusy || !canEdit || !canEnableReminders}
            />
            Remind me when it&apos;s my turn
          </label>

          <div className="reminder-slots">
            {reminders.times.map((time, index) => (
              <div className="reminder-slot" key={index}>
                <label htmlFor={`reminder-time-${index}`}>Reminder {index + 1}</label>
                <input
                  id={`reminder-time-${index}`}
                  type="time"
                  value={time}
                  onChange={(event) =>
                    void updateReminderTime(index, event.currentTarget.value)
                  }
                  disabled={reminderBusy || !canEdit}
                />
              </div>
            ))}
          </div>
          <p className="hint">Leave a time empty to skip that reminder.</p>

          <fieldset className="reminder-days">
            <legend>Reminder days</legend>
            <div className="reminder-day-options">
              {WEEKDAYS.map(({ label, value }) => (
                <label key={value} className="reminder-day">
                  <input
                    type="checkbox"
                    checked={reminders.days.includes(value)}
                    onChange={(event) =>
                      void toggleReminderDay(value, event.currentTarget.checked)
                    }
                    disabled={reminderBusy || !canEdit}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>

          {!hasReminderTime && (
            <p className="muted">Set at least one time to turn reminders on.</p>
          )}
          {hasReminderTime && !hasReminderDays && (
            <p className="muted">Choose at least one day to turn reminders on.</p>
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
