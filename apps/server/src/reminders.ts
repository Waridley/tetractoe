export interface TurnReminderSchedule {
  enabled: boolean;
  times: string[];
  timezone: string;
}

export interface ReminderGame {
  player_a: string;
  player_b: string;
  last_actor: string | null;
  closed_at: string | null;
}

const REMINDER_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Keep only valid HH:MM values, deduplicated and in chronological order. */
export function normalizeReminderTimes(times: string[]): string[] {
  const valid = times.filter((time) => REMINDER_TIME_PATTERN.test(time));
  return [...new Set(valid)].sort();
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/** The player's current date and minute of day in their chosen time zone. */
export function localClock(
  now: Date,
  timeZone: string,
): { date: string; time: string } {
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
  return {
    date: `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`,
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
 * or null when this time was already handled or is not scheduled.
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
  const key = `${clock.date}|${clock.time}`;
  if (lastSentKey === key || !schedule.times.includes(clock.time)) {
    return null;
  }
  return key;
}
