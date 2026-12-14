import type { MoveEnvelope, ProfileEnvelope } from "@tetractoe/crypto";

export type { MoveEnvelope, ProfileEnvelope };

/** Metadata the relay stores for a game. It never contains decrypted state. */
export interface GameMeta {
  id: string;
  playerA: string;
  playerB: string;
  gameSalt: string;
  genesisHash: string;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
  lastHash: string;
  closedAt: string | null;
  /** Opaque ML-KEM metadata for a hybrid game key, when one was negotiated. */
  keyShare?: string | null;
  reviewedAt?: string | null;
  /** Relay-signed proof of this pair; valid forever, refreshed on every sync. */
  pairToken?: string | null;
}

export interface GameDetail {
  game: GameMeta;
  moves: MoveEnvelope[];
  profiles: ProfileEnvelope[];
}

export interface RematchStatus {
  gameId: string;
  requestedBy: string;
  firstPlayer: string;
  status: "requested" | "declined" | "accepted";
  declinedBy: string | null;
  newGameId: string | null;
  updatedAt: string;
}

export interface MatchStatus {
  gameId: string;
  requestedBy: string;
  status: "requested" | "declined" | "accepted";
  declinedBy: string | null;
  updatedAt: string;
}

export interface GameOffers {
  rematch: RematchStatus | null;
  match: MatchStatus | null;
}

export interface MatchRestriction {
  blocker: string;
  blocked: string;
  expiresAt: string | null;
  updatedAt: string;
}

export interface PushConfig {
  enabled: boolean;
  publicKey: string;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

/** The signed part of an invite that the relay is asked to accept. */
export interface InviteProof {
  pk: string;
  exp: number;
  sig: string;
  kem?: string;
}

/** Live update hints carry metadata only; state is still pulled over the API. */
export type GameEventKind = "move" | "offers" | "meta";

export interface GameEventHint {
  kind: GameEventKind;
  gameId: string;
  lastSeq: number;
  updatedAt: string;
  closedAt: string | null;
}
