import { describe, expect, it } from "vitest";
import { classifyCreation } from "./admission";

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
