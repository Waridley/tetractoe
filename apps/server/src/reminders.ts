export const REMINDER_SLOTS = 3;
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

export interface TurnReminderSchedule {
  enabled: boolean;
  times: string[];
  days: number[];
  timezone: string;
}

export interface ReminderGame {
  player_a: string;
  player_b: string;
  last_actor: string | null;
  closed_at: string | null;
}

const REMINDER_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Keep the three fixed reminder positions, replacing invalid values with empty slots. */
export function normalizeReminderSlots(times: string[]): string[] {
  return Array.from({ length: REMINDER_SLOTS }, (_, index) => {
    const value = times[index] ?? "";
    return REMINDER_TIME_PATTERN.test(value) ? value : "";
  });
}

/** Keep only valid HH:MM values, deduplicated and in chronological order. */
export function normalizeReminderTimes(times: string[]): string[] {
  const valid = times.filter((time) => REMINDER_TIME_PATTERN.test(time));
  return [...new Set(valid)].sort();
}

export function normalizeReminderDays(days: number[]): number[] {
  const valid = days.filter(
    (day) => Number.isInteger(day) && day >= 0 && day <= 6,
  );
  return [...new Set(valid)].sort((a, b) => a - b);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/** The player's current date, weekday, and minute of day in their chosen time zone. */
export function localClock(
  now: Date,
  timeZone: string,
): { date: string; weekday: number; time: string } {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = new Map(
    formatter.formatToParts(now).map((part) => [part.type, part.value]),
  );
  const hour = parts.get("hour") === "24" ? "00" : parts.get("hour");
  const year = Number(parts.get("year"));
  const month = Number(parts.get("month"));
  const day = Number(parts.get("day"));
  return {
    date: `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
    time: `${hour}:${parts.get("minute")}`,
  };
}

/**
 * Whether this player is the one who must move next. The relay knows only who
 * made the latest move, so a game with no moves waits on its first player.
 */
export function isWaitingForTurn(game: ReminderGame, pubkey: string): boolean {
  if (game.closed_at) {
    return false;
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return false;
  }
  if (game.last_actor === null) {
    return game.player_a === pubkey;
  }
  return game.last_actor !== pubkey;
}

/**
 * Return the reminder key to mark as sent when a scheduled time is due now,
 * or null when this time was already handled, is not scheduled, or falls on
 * a day the player turned reminders off.
 */
export function dueReminderKey(
  schedule: TurnReminderSchedule,
  lastSentKey: string | null,
  now: Date,
): string | null {
  if (!schedule.enabled || schedule.times.length === 0) {
    return null;
  }

  const clock = localClock(now, schedule.timezone);
  if (!schedule.days.includes(clock.weekday)) {
    return null;
  }

  const key = `${clock.date}|${clock.time}`;
  if (lastSentKey === key || !schedule.times.includes(clock.time)) {
    return null;
  }
  return key;
}
