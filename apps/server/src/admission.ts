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
