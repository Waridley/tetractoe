import { signText, type MoveEnvelope } from "@tetralattice/crypto";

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

export async function getGames(): Promise<GameMeta[]> {
  const data = await request<{ games: GameMeta[] }>("/api/games");
  return data.games;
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

export async function getRematch(gameId: string): Promise<RematchStatus | null> {
  const data = await request<{ rematch: RematchStatus | null }>(
    `/api/games/${encodeURIComponent(gameId)}/rematch`,
  );
  return data.rematch;
}

export async function postRematch(
  gameId: string,
  action: "accept" | "decline",
  firstPlayer?: string,
): Promise<RematchStatus> {
  const data = await request<{ rematch: RematchStatus }>(
    `/api/games/${encodeURIComponent(gameId)}/rematch`,
    {
      method: "POST",
      body: JSON.stringify(firstPlayer ? { action, firstPlayer } : { action }),
    },
  );
  return data.rematch;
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
