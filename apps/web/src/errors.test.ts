import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { describeActionError, errorText } from "./errors";

const copy = {
  offline: "You're offline. Reconnect.",
  fallback: "Could not do that.",
};

describe("describeActionError", () => {
  it("treats a network failure as offline and asks for a relay retry", () => {
    expect(describeActionError(new TypeError("fetch failed"), copy)).toEqual({
      reason: "offline",
      message: copy.offline,
      error: null,
      relayUnavailable: true,
    });
  });

  it("keeps a blocked match as a status message", () => {
    const failure = describeActionError(
      new ApiError(403, { error: "match blocked", blocked: true }),
      copy,
    );
    expect(failure).toMatchObject({
      reason: "blocked",
      error: null,
      relayUnavailable: false,
    });
    expect(failure.message).toContain("blocked new matches");
  });

  it("maps a conflict to the caller's contextual copy", () => {
    const failure = describeActionError(new ApiError(409, { error: "stale sequence" }), {
      ...copy,
      conflict: "Another move arrived first.",
    });
    expect(failure).toEqual({
      reason: "conflict",
      message: "Another move arrived first.",
      error: null,
      relayUnavailable: false,
    });
  });

  it("uses the relay's player-facing copy for rate limits", () => {
    const failure = describeActionError(
      new ApiError(429, { error: "You've reached the invite limit." }),
      copy,
    );
    expect(failure).toEqual({
      reason: "rate-limited",
      message: null,
      error: "You've reached the invite limit.",
      relayUnavailable: false,
    });
  });

  it("does not leak technical relay messages by default", () => {
    const failure = describeActionError(
      new ApiError(400, { error: "invalid envelope signature" }),
      copy,
    );
    expect(failure).toEqual({
      reason: "failed",
      message: null,
      error: copy.fallback,
      relayUnavailable: false,
    });
  });

  it("can surface relay copy for actions that know it is player-facing", () => {
    const failure = describeActionError(
      new ApiError(403, { error: "You need an invite from this player to start a game." }),
      { ...copy, serverMessage: true },
    );
    expect(failure.error).toBe("You need an invite from this player to start a game.");
  });

  it("never surfaces a relay 5xx body", () => {
    const failure = describeActionError(
      new ApiError(500, { error: "internal error" }),
      { ...copy, serverMessage: true },
    );
    expect(failure.error).toBe(copy.fallback);
  });

  it("keeps errors created by the app itself", () => {
    expect(errorText(new Error("This invite link has expired."), copy.fallback)).toBe(
      "This invite link has expired.",
    );
    expect(errorText(new ApiError(500, { error: "internal error" }), copy.fallback)).toBe(
      copy.fallback,
    );
    expect(errorText(new ApiError(429, { error: "Take a short break." }), copy.fallback)).toBe(
      "Take a short break.",
    );
  });
});
