import { describe, expect, it } from "vitest";
import { applyAlertPolicy, classifyCreation, shouldRejectCreation } from "./admission";

const DIFFICULTIES = { cold: 5, established: 3, stale: 3 };

const BASE = {
  blocked: false,
  openGameExists: false,
  pairTokenFresh: false,
  pairTokenStale: false,
  retainedPair: false,
  inviteValid: false,
  actorEstablished: false,
  peerEstablished: false,
};

describe("creation tier classification", () => {
  it("blocking always wins", () => {
    const decision = classifyCreation(
      { ...BASE, blocked: true, openGameExists: true, pairTokenFresh: true },
      DIFFICULTIES,
    );
    expect(decision.allowed).toBe(false);
    expect(decision.tier).toBe("blocked");
  });

  it("reuses an existing open game without charge or work", () => {
    const decision = classifyCreation(
      { ...BASE, openGameExists: true, inviteValid: true },
      DIFFICULTIES,
    );
    expect(decision.tier).toBe("open-game");
    expect(decision.requiresPow).toBe(false);
    expect(decision.chargeInvite).toBe(false);
  });

  it("trusts a fresh pair token without work", () => {
    const decision = classifyCreation(
      { ...BASE, pairTokenFresh: true, inviteValid: true },
      DIFFICULTIES,
    );
    expect(decision.tier).toBe("trusted-fresh");
    expect(decision.requiresPow).toBe(false);
    expect(decision.chargeInvite).toBe(false);
  });

  it("requires moderate work for a stale but valid pair token", () => {
    const decision = classifyCreation(
      { ...BASE, pairTokenStale: true },
      DIFFICULTIES,
    );
    expect(decision.tier).toBe("trusted-stale");
    expect(decision.allowed).toBe(true);
    expect(decision.requiresPow).toBe(true);
    expect(decision.difficulty).toBe(DIFFICULTIES.stale);
    expect(decision.chargeInvite).toBe(false);
  });

  it("trusts retained two-sided game history without work", () => {
    const decision = classifyCreation(
      { ...BASE, retainedPair: true },
      DIFFICULTIES,
    );
    expect(decision.tier).toBe("trusted-fresh");
    expect(decision.requiresPow).toBe(false);
  });

  it("requires an invite for a brand-new pair", () => {
    const decision = classifyCreation(BASE, DIFFICULTIES);
    expect(decision.allowed).toBe(false);
    expect(decision.tier).toBe("rejected");
    expect(decision.requiresInvite).toBe(true);
  });

  it("charges an invite and requires the cold difficulty when either side is new", () => {
    const decision = classifyCreation(
      { ...BASE, inviteValid: true, actorEstablished: true, peerEstablished: false },
      DIFFICULTIES,
    );
    expect(decision.tier).toBe("new-pair-cold");
    expect(decision.allowed).toBe(true);
    expect(decision.chargeInvite).toBe(true);
    expect(decision.requiresPow).toBe(true);
    expect(decision.difficulty).toBe(DIFFICULTIES.cold);
  });

  it("uses the moderate difficulty when both sides are established", () => {
    const decision = classifyCreation(
      { ...BASE, inviteValid: true, actorEstablished: true, peerEstablished: true },
      DIFFICULTIES,
    );
    expect(decision.tier).toBe("new-pair-established");
    expect(decision.difficulty).toBe(DIFFICULTIES.established);
    expect(decision.chargeInvite).toBe(true);
  });
});

describe("creation capacity", () => {
  const LIMITS = { openGames: 100, openGamesHard: 200, pendingOneSided: 50 };
  const CHARGED = { chargeInvite: true, requiresPow: true };
  const TRUSTED = { chargeInvite: false, requiresPow: false };
  const STALE_TOKEN = { chargeInvite: false, requiresPow: true };

  const under = { openGames: 0, pendingOneSided: 0 };

  it("accepts every tier below the soft cap", () => {
    for (const decision of [CHARGED, TRUSTED, STALE_TOKEN]) {
      expect(shouldRejectCreation(decision, under, LIMITS)).toBe(false);
    }
  });

  it("starts shedding new-pair creations exactly at the soft cap", () => {
    const atCap = { openGames: 100, pendingOneSided: 0 };
    expect(shouldRejectCreation(CHARGED, atCap, LIMITS)).toBe(true);
    expect(shouldRejectCreation(TRUSTED, atCap, LIMITS)).toBe(false);
    expect(shouldRejectCreation(STALE_TOKEN, atCap, LIMITS)).toBe(false);
    expect(shouldRejectCreation(CHARGED, { openGames: 99, pendingOneSided: 0 }, LIMITS)).toBe(
      false,
    );
  });

  it("sheds every new row at the hard cap, including retained pairs and rematches", () => {
    const atHard = { openGames: 200, pendingOneSided: 0 };
    expect(shouldRejectCreation(CHARGED, atHard, LIMITS)).toBe(true);
    expect(shouldRejectCreation(TRUSTED, atHard, LIMITS)).toBe(true);
    expect(shouldRejectCreation(STALE_TOKEN, atHard, LIMITS)).toBe(true);
  });

  it("preserves established pairs when pending one-sided games fill up", () => {
    const pendingFull = { openGames: 0, pendingOneSided: 50 };
    expect(shouldRejectCreation(CHARGED, pendingFull, LIMITS)).toBe(true);
    expect(shouldRejectCreation(STALE_TOKEN, pendingFull, LIMITS)).toBe(true);
    expect(shouldRejectCreation(TRUSTED, pendingFull, LIMITS)).toBe(false);
  });
});

describe("alert policy adjustments", () => {
  const DIFFICULTIES = { cold: 8, established: 5, stale: 3 };

  it("leaves decisions untouched below level two", () => {
    const decision = classifyCreation({ ...BASE, retainedPair: true }, DIFFICULTIES);
    expect(applyAlertPolicy(decision, { retainedPair: true }, DIFFICULTIES, 1)).toBe(
      decision,
    );
  });

  it("charges moderate work for a retained pair at level two", () => {
    const decision = classifyCreation({ ...BASE, retainedPair: true }, DIFFICULTIES);
    const adjusted = applyAlertPolicy(
      decision,
      { retainedPair: true },
      DIFFICULTIES,
      2,
    );
    expect(adjusted.tier).toBe("trusted-fresh");
    expect(adjusted.requiresPow).toBe(true);
    expect(adjusted.difficulty).toBe(3);
  });

  it("uses the cold difficulty for a stale token at level two", () => {
    const decision = classifyCreation({ ...BASE, pairTokenStale: true }, DIFFICULTIES);
    const adjusted = applyAlertPolicy(decision, { retainedPair: false }, DIFFICULTIES, 2);
    expect(adjusted.tier).toBe("trusted-stale");
    expect(adjusted.difficulty).toBe(DIFFICULTIES.cold);
  });

  it("does not charge work for a fresh or stale pair token", () => {
    const fresh = classifyCreation({ ...BASE, pairTokenFresh: true }, DIFFICULTIES);
    expect(
      applyAlertPolicy(fresh, { retainedPair: false }, DIFFICULTIES, 2).requiresPow,
    ).toBe(false);

    const stale = classifyCreation({ ...BASE, pairTokenStale: true }, DIFFICULTIES);
    const adjustedStale = applyAlertPolicy(
      stale,
      { retainedPair: false },
      DIFFICULTIES,
      2,
    );
    expect(adjustedStale.requiresPow).toBe(true);
    expect(adjustedStale.difficulty).toBe(DIFFICULTIES.cold);
  });
});
