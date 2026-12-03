import { beforeEach, describe, expect, it, vi } from "vitest";
import { markGameReviewed, type GameMeta } from "./api";
import { syncAcknowledgedReviews } from "./reviewSync";
import type { CachedGame } from "./storage";

vi.mock("./api", () => ({
  markGameReviewed: vi.fn(() => Promise.resolve("2026-01-01T00:00:00Z")),
}));

function meta(id: string, closedAt: string | null, reviewedAt: string | null): GameMeta {
  return { id, closedAt, reviewedAt } as unknown as GameMeta;
}

function cached(id: string, acknowledged: boolean): CachedGame {
  return {
    meta: { id } as unknown as GameMeta,
    state: { status: "won" } as CachedGame["state"],
    myIndex: 0,
    peer: "peer",
    peerName: "Bob",
    fingerprint: "FP",
    resultAcknowledgedAt: acknowledged ? "2026-01-01T00:00:00Z" : null,
  };
}

describe("syncing acknowledged reviews", () => {
  beforeEach(() => {
    vi.mocked(markGameReviewed).mockClear();
  });

  it("marks a filed closed game as reviewed when the relay has no review", () => {
    syncAcknowledgedReviews(
      [meta("game", "2026-01-02T00:00:00Z", null)],
      [cached("game", true)],
    );

    expect(markGameReviewed).toHaveBeenCalledWith("game");
  });

  it("leaves reviews the relay already recorded alone", () => {
    syncAcknowledgedReviews(
      [meta("game", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z")],
      [cached("game", true)],
    );

    expect(markGameReviewed).not.toHaveBeenCalled();
  });

  it("does not review games that are still active or that were never filed", () => {
    syncAcknowledgedReviews([meta("active", null, null)], [cached("active", true)]);
    syncAcknowledgedReviews(
      [meta("game", "2026-01-02T00:00:00Z", null)],
      [cached("game", false)],
    );
    syncAcknowledgedReviews([meta("missing", "2026-01-02T00:00:00Z", null)], []);

    expect(markGameReviewed).not.toHaveBeenCalled();
  });
});
