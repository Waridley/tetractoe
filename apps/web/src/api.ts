import { signText, type MoveEnvelope } from "@tetractoe/crypto";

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
}

export interface ProfileEnvelope {
  gameId: string;
  actorPubkey: string;
  ciphertext: string;
  iv: string;
  signature: string;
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

export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, body: unknown, message?: string) {
    super(message ?? `Request failed with status ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export function isRelayUnavailable(error: unknown): boolean {
  if (error instanceof TypeError) {
    return true;
  }
  if (error instanceof DOMException) {
    return error.name === "AbortError" || error.name === "TimeoutError";
  }
  return false;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
    signal: init.signal ?? AbortSignal.timeout(15000),
  });

  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  if (!response.ok) {
    throw new ApiError(response.status, body, `Request failed with status ${response.status}`);
  }

  return body as T;
}

export async function ensureSession(identity: {
  publicKeyId: string;
  privateJwk: JsonWebKey;
}): Promise<{ pubkey: string }> {
  const me = await request<{ pubkey: string | null }>("/api/me");
  if (me.pubkey === identity.publicKeyId) {
    return { pubkey: me.pubkey };
  }

  const challenge = await request<{ nonce: string }>("/api/auth/challenge", {
    method: "POST",
    body: JSON.stringify({ pubkey: identity.publicKeyId }),
  });

  const signature = await signText(identity.privateJwk, challenge.nonce);

  return request<{ pubkey: string }>("/api/auth/session", {
    method: "POST",
    body: JSON.stringify({
      pubkey: identity.publicKeyId,
      nonce: challenge.nonce,
      signature,
    }),
  });
}

export interface GameList {
  games: GameMeta[];
  deletedGameIds: string[];
}

export async function getGames(): Promise<GameList> {
  const data = await request<{ games: GameMeta[]; deletedGameIds?: string[] }>("/api/games");
  return {
    games: data.games,
    deletedGameIds: data.deletedGameIds ?? [],
  };
}

export async function deleteGameOnRelay(id: string): Promise<void> {
  await request(`/api/games/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function restoreDeletedGamesOnRelay(): Promise<string[]> {
  const data = await request<{ restored: string[] }>("/api/games/restore-deleted", {
    method: "POST",
  });
  return data.restored;
}

export async function getGame(id: string): Promise<GameDetail> {
  return request<GameDetail>(`/api/games/${encodeURIComponent(id)}`);
}

export async function createGame(peerPubkey: string, firstPlayer?: string): Promise<GameMeta> {
  const data = await request<{ game: GameMeta }>("/api/games", {
    method: "POST",
    body: JSON.stringify(firstPlayer ? { peerPubkey, firstPlayer } : { peerPubkey }),
  });
  return data.game;
}

export async function getGameOffers(gameId: string): Promise<GameOffers> {
  return request<GameOffers>(`/api/games/${encodeURIComponent(gameId)}/offers`);
}

export async function postRematch(
  gameId: string,
  action: "accept" | "decline",
  firstPlayer?: string,
  durationMinutes?: number | null,
): Promise<RematchStatus> {
  const data = await request<{ rematch: RematchStatus }>(
    `/api/games/${encodeURIComponent(gameId)}/rematch`,
    {
      method: "POST",
      body: JSON.stringify({ action, firstPlayer, durationMinutes }),
    },
  );
  return data.rematch;
}

export async function postMatch(
  gameId: string,
  action: "accept" | "decline",
  durationMinutes?: number | null,
): Promise<MatchStatus> {
  const data = await request<{ match: MatchStatus }>(
    `/api/games/${encodeURIComponent(gameId)}/match`,
    {
      method: "POST",
      body: JSON.stringify({ action, durationMinutes }),
    },
  );
  return data.match;
}

export async function getRestrictions(): Promise<MatchRestriction[]> {
  const data = await request<{ restrictions: MatchRestriction[] }>("/api/restrictions");
  return data.restrictions;
}

export async function createRestriction(
  peerPubkey: string,
  durationMinutes: number | null = null,
): Promise<MatchRestriction> {
  const data = await request<{ restriction: MatchRestriction }>("/api/restrictions", {
    method: "POST",
    body: JSON.stringify({ peerPubkey, durationMinutes }),
  });
  return data.restriction;
}

export async function deleteRestriction(peerPubkey: string): Promise<boolean> {
  const data = await request<{ removed: boolean }>("/api/restrictions", {
    method: "DELETE",
    body: JSON.stringify({ peerPubkey }),
  });
  return data.removed;
}

export function matchBlockedMessage(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 403) {
    return null;
  }
  const body = error.body as
    | { error?: unknown; blocked?: unknown; blockedUntil?: unknown }
    | null;
  if (!body || body.error !== "match blocked") {
    return null;
  }
  if (body.blocked) {
    return "This player has blocked new matches with you.";
  }
  if (typeof body.blockedUntil === "string") {
    return `This player paused new matches with you until ${new Date(
      body.blockedUntil,
    ).toLocaleString()}.`;
  }
  return "This player has paused new matches with you.";
}

export async function closeGame(id: string): Promise<GameMeta> {
  const data = await request<{ game: GameMeta }>(`/api/games/${encodeURIComponent(id)}/close`, {
    method: "POST",
  });
  return data.game;
}

export async function postMove(gameId: string, envelope: MoveEnvelope): Promise<{ lastSeq: number; lastHash: string }> {
  return request<{ lastSeq: number; lastHash: string }>(`/api/games/${encodeURIComponent(gameId)}/moves`, {
    method: "POST",
    body: JSON.stringify(envelope),
  });
}

export async function postProfile(gameId: string, profile: ProfileEnvelope): Promise<ProfileEnvelope> {
  const data = await request<{ profile: ProfileEnvelope }>(`/api/games/${encodeURIComponent(gameId)}/profile`, {
    method: "POST",
    body: JSON.stringify(profile),
  });
  return data.profile;
}

export async function getPushConfig(): Promise<PushConfig> {
  return request<PushConfig>("/api/push/config");
}

export async function registerPushSubscription(subscription: PushSubscriptionPayload): Promise<void> {
  await request<{ subscribed: boolean }>("/api/push/subscriptions", {
    method: "POST",
    body: JSON.stringify(subscription),
  });
}

export async function deletePushSubscription(endpoint: string): Promise<void> {
  await request<{ removed: boolean }>("/api/push/subscriptions", {
    method: "DELETE",
    body: JSON.stringify({ endpoint }),
  });
}
