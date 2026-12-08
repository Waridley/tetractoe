import { signText, type MoveEnvelope } from "@tetractoe/crypto";
import { solvePow } from "./pow";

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
  reviewedAt?: string | null;
  /** Server-signed proof of this pair; valid forever, refreshed on every sync. */
  pairToken?: string | null;
}

export interface InviteProof {
  pk: string;
  exp: number;
  sig: string;
}

export interface CreateGameOptions {
  firstPlayer?: string;
  pairToken?: string | null;
  inviteProof?: InviteProof;
  signal?: AbortSignal;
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

export interface TurnReminderSettings {
  enabled: boolean;
  times: string[];
  days: number[];
  timezone: string;
}

export interface NotificationPreferences {
  moveNotifications: boolean;
}

export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, body: unknown, message?: string) {
    super(message ?? "Something went wrong. Try again.");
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
    throw new ApiError(response.status, body, "Something went wrong. Try again.");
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

export async function markGameOver(id: string): Promise<void> {
  await request(`/api/games/${encodeURIComponent(id)}/over`, { method: "POST" });
}

export async function markGameReviewed(id: string): Promise<string> {
  const data = await request<{ reviewedAt: string }>(
    `/api/games/${encodeURIComponent(id)}/review`,
    { method: "POST" },
  );
  return data.reviewedAt;
}

export async function createGame(
  peerPubkey: string,
  options: CreateGameOptions = {},
): Promise<GameMeta> {
  const payload: Record<string, unknown> = { peerPubkey };
  if (options.firstPlayer) {
    payload.firstPlayer = options.firstPlayer;
  }
  if (options.pairToken) {
    payload.pairToken = options.pairToken;
  }
  if (options.inviteProof) {
    payload.invite = options.inviteProof;
  }

  try {
    const data = await request<{ game: GameMeta }>("/api/games", {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options.signal,
    });
    return data.game;
  } catch (caught) {
    // The relay answers 428 when the game needs preparation, and hands back the
    // challenge parameters. Solve them in a worker and retry once.
    if (caught instanceof ApiError && caught.status === 428) {
      const body = caught.body as { challenge?: unknown; difficulty?: unknown } | null;
      if (
        body &&
        typeof body.challenge === "string" &&
        typeof body.difficulty === "number"
      ) {
        const nonce = await solvePow(body.challenge, body.difficulty, {
          signal: options.signal,
        });
        payload.pow = { challenge: body.challenge, nonce };
        const data = await request<{ game: GameMeta }>("/api/games", {
          method: "POST",
          body: JSON.stringify(payload),
          signal: options.signal,
        });
        return data.game;
      }
    }
    throw caught;
  }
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

export async function postMove(
  gameId: string,
  envelope: MoveEnvelope,
): Promise<{ lastSeq: number; lastHash: string; pairToken?: string | null }> {
  return request<{ lastSeq: number; lastHash: string; pairToken?: string | null }>(
    `/api/games/${encodeURIComponent(gameId)}/moves`,
    {
      method: "POST",
      body: JSON.stringify(envelope),
    },
  );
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

export async function getTurnReminders(): Promise<TurnReminderSettings> {
  const data = await request<{ reminders: TurnReminderSettings }>("/api/push/reminders");
  return data.reminders;
}

export async function saveTurnReminders(
  settings: TurnReminderSettings,
): Promise<TurnReminderSettings> {
  const data = await request<{ reminders: TurnReminderSettings }>("/api/push/reminders", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
  return data.reminders;
}

export async function getNotificationPreferences(): Promise<NotificationPreferences> {
  const data = await request<{ preferences: NotificationPreferences }>(
    "/api/push/preferences",
  );
  return data.preferences;
}

export async function saveNotificationPreferences(
  preferences: NotificationPreferences,
): Promise<NotificationPreferences> {
  const data = await request<{ preferences: NotificationPreferences }>(
    "/api/push/preferences",
    {
      method: "PUT",
      body: JSON.stringify(preferences),
    },
  );
  return data.preferences;
}
