import { describe, expect, it } from "vitest";
import {
  dueReminderKey,
  isValidTimeZone,
  isWaitingForTurn,
  localClock,
  normalizeReminderTimes,
} from "./reminders";

describe("turn reminders", () => {
  it("normalizes reminder times", () => {
    expect(
      normalizeReminderTimes(["18:00", "09:00", "18:00", "7:00", "25:00", "09:60"]),
    ).toEqual(["09:00", "18:00"]);
  });

  it("rejects unknown time zones", () => {
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
  });

  it("reads the player's local clock in their time zone", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    expect(localClock(now, "UTC")).toEqual({ date: "2026-01-01", time: "12:00" });
    expect(localClock(now, "America/New_York")).toEqual({
      date: "2026-01-01",
      time: "07:00",
    });
    expect(localClock(now, "Asia/Tokyo")).toEqual({
      date: "2026-01-01",
      time: "21:00",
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

  it("returns a reminder key only at a scheduled local time", () => {
    const schedule = {
      enabled: true,
      times: ["09:00", "18:00"],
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
  });
});
