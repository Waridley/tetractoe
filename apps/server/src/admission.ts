export interface DifficultyConfig {
  cold: number;
  established: number;
  stale: number;
}

export type CreationTier =
  | "blocked"
  | "open-game"
  | "trusted-fresh"
  | "trusted-stale"
  | "new-pair-established"
  | "new-pair-cold"
  | "rejected";

export interface AdmissionFacts {
  blocked: boolean;
  openGameExists: boolean;
  pairTokenFresh: boolean;
  pairTokenStale: boolean;
  retainedPair: boolean;
  inviteValid: boolean;
  actorEstablished: boolean;
  peerEstablished: boolean;
}

export interface AdmissionDecision {
  tier: CreationTier;
  allowed: boolean;
  requiresInvite: boolean;
  chargeInvite: boolean;
  requiresPow: boolean;
  difficulty: number;
}

export interface CapacityLimits {
  /** Soft cap: at or above this many open games, new-pair creations are refused. */
  openGames: number;
  /** Hard cap: at or above this many open games, every new row is refused. */
  openGamesHard: number;
  pendingOneSided: number;
}

export interface CapacityPressure {
  openGames: number;
  pendingOneSided: number;
}

/**
 * Decides whether a creation that would write a new game row is refused for
 * capacity. Reusing an existing open game writes nothing and never gets here.
 * The soft cap sheds only new-pair invitations, so retained pairs and rematches
 * keep working; the hard cap sheds everything so the carve-out cannot grow the
 * table without bound.
 */
export function shouldRejectCreation(
  decision: { chargeInvite: boolean; requiresPow: boolean },
  pressure: CapacityPressure,
  limits: CapacityLimits,
): boolean {
  if (pressure.openGames >= limits.openGamesHard) {
    return true;
  }
  if (pressure.openGames >= limits.openGames) {
    return decision.chargeInvite;
  }
  if (pressure.pendingOneSided >= limits.pendingOneSided) {
    // Preserve capacity for established pairs; reject new/charged creations first.
    return decision.chargeInvite || decision.requiresPow;
  }
  return false;
}

/**
 * Classifies a new-game request from server-checkable metadata only. The relay
 * checks who is on each side, whether the pair has ever played, and whether the
 * request presents a valid invite or pair token. It never looks at game rules.
 */
export function classifyCreation(
  facts: AdmissionFacts,
  difficulties: DifficultyConfig,
): AdmissionDecision {
  if (facts.blocked) {
    return decision("blocked", false, false, false, false, 0);
  }
  if (facts.openGameExists) {
    // Reusing the existing open game writes no new row, so it costs nothing.
    return decision("open-game", true, false, false, false, 0);
  }
  if (facts.pairTokenFresh) {
    return decision("trusted-fresh", true, false, false, false, 0);
  }
  if (facts.pairTokenStale) {
    return decision("trusted-stale", true, false, false, true, difficulties.stale);
  }
  if (facts.retainedPair) {
    return decision("trusted-fresh", true, false, false, false, 0);
  }
  if (!facts.inviteValid) {
    return decision("rejected", false, true, false, false, 0);
  }

  const bothEstablished = facts.actorEstablished && facts.peerEstablished;
  return decision(
    bothEstablished ? "new-pair-established" : "new-pair-cold",
    true,
    true,
    true,
    true,
    bothEstablished ? difficulties.established : difficulties.cold,
  );
}

function decision(
  tier: CreationTier,
  allowed: boolean,
  requiresInvite: boolean,
  chargeInvite: boolean,
  requiresPow: boolean,
  difficulty: number,
): AdmissionDecision {
  return { tier, allowed, requiresInvite, chargeInvite, requiresPow, difficulty };
}

/**
 * Applies the phase-2 alert policy to a classified creation. At level 2 the
 * retained-pair tier has to pay moderate work and stale tokens use the cold
 * difficulty. Pass `retainedPair: true` only when the retained-pair branch was
 * actually chosen (no pair token was presented). Lower levels change nothing.
 */
export function applyAlertPolicy(
  decision: AdmissionDecision,
  facts: { retainedPair: boolean },
  difficulties: DifficultyConfig,
  level: number,
): AdmissionDecision {
  if (level < 2) {
    return decision;
  }
  if (facts.retainedPair && decision.tier === "trusted-fresh") {
    return {
      ...decision,
      requiresPow: true,
      difficulty: Math.max(decision.difficulty, 3),
    };
  }
  if (decision.tier === "trusted-stale") {
    return { ...decision, difficulty: difficulties.cold };
  }
  return decision;
}
