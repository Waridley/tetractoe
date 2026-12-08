import { describe, expect, it } from "vitest";
import {
  ALL_DAYS,
  dueReminderKey,
  isValidTimeZone,
  isWaitingForTurn,
  localClock,
  normalizeReminderDays,
  normalizeReminderSlots,
  normalizeReminderTimes,
} from "./reminders";

describe("turn reminders", () => {
  it("keeps three fixed reminder slots", () => {
    expect(normalizeReminderSlots(["08:00"])).toEqual(["08:00", "", ""]);
    expect(normalizeReminderSlots(["08:00", "bad", "18:00"])).toEqual([
      "08:00",
      "",
      "18:00",
    ]);
    expect(normalizeReminderSlots(["08:00", "18:00", "20:00", "21:00"])).toEqual([
      "08:00",
      "18:00",
      "20:00",
    ]);
  });

  it("normalizes reminder times for scheduling", () => {
    expect(
      normalizeReminderTimes(["18:00", "09:00", "18:00", "", "25:00"]),
    ).toEqual(["09:00", "18:00"]);
  });

  it("normalizes reminder weekdays", () => {
    expect(normalizeReminderDays([1, 3, 3, 7, -1, 0])).toEqual([0, 1, 3]);
    expect(normalizeReminderDays(ALL_DAYS)).toEqual(ALL_DAYS);
    expect(normalizeReminderDays([])).toEqual([]);
  });

  it("rejects unknown time zones", () => {
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
  });

  it("reads the player's local clock in their time zone", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    expect(localClock(now, "UTC")).toEqual({
      date: "2026-01-01",
      weekday: 4,
      time: "12:00",
    });
    expect(localClock(now, "America/New_York")).toEqual({
      date: "2026-01-01",
      weekday: 4,
      time: "07:00",
    });
    expect(localClock(now, "Asia/Tokyo")).toEqual({
      date: "2026-01-01",
      weekday: 4,
      time: "21:00",
    });
  });

  it("uses the local date when a time zone crosses midnight", () => {
    const now = new Date("2026-01-01T23:30:00Z");
    expect(localClock(now, "Asia/Tokyo")).toEqual({
      date: "2026-01-02",
      weekday: 5,
      time: "08:30",
    });
  });

  it("waits on the first player before any move", () => {
    const game = {
      player_a: "first",
      player_b: "second",
      last_actor: null,
      closed_at: null,
    };
    expect(isWaitingForTurn(game, "first")).toBe(true);
    expect(isWaitingForTurn(game, "second")).toBe(false);
  });

  it("waits on the player who did not make the latest move", () => {
    const game = {
      player_a: "first",
      player_b: "second",
      last_actor: "second",
      closed_at: null,
    };
    expect(isWaitingForTurn(game, "first")).toBe(true);
    expect(isWaitingForTurn(game, "second")).toBe(false);
  });

  it("ignores closed games and non-participants", () => {
    expect(
      isWaitingForTurn(
        {
          player_a: "first",
          player_b: "second",
          last_actor: "second",
          closed_at: "2026-01-01T00:00:00Z",
        },
        "first",
      ),
    ).toBe(false);
    expect(
      isWaitingForTurn(
        {
          player_a: "first",
          player_b: "second",
          last_actor: "second",
          closed_at: null,
        },
        "other",
      ),
    ).toBe(false);
  });

  it("returns a reminder key only at a scheduled time on a chosen weekday", () => {
    const schedule = {
      enabled: true,
      times: ["09:00", "18:00"],
      days: ALL_DAYS,
      timezone: "UTC",
    };
    const now = new Date("2026-01-01T09:00:00Z");
    expect(dueReminderKey(schedule, null, now)).toBe("2026-01-01|09:00");
    expect(dueReminderKey(schedule, "2026-01-01|09:00", now)).toBeNull();
    expect(
      dueReminderKey(schedule, null, new Date("2026-01-01T10:00:00Z")),
    ).toBeNull();
    expect(
      dueReminderKey({ ...schedule, enabled: false }, null, now),
    ).toBeNull();
    expect(
      dueReminderKey({ ...schedule, times: [] }, null, now),
    ).toBeNull();
    expect(
      dueReminderKey({ ...schedule, days: [1] }, null, now),
    ).toBeNull();
    expect(
      dueReminderKey({ ...schedule, days: [4] }, null, now),
    ).toBe("2026-01-01|09:00");
  });
});
