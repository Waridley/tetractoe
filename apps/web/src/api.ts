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
  /** Opaque ML-KEM metadata for a hybrid game key, when one was negotiated. */
  keyShare?: string | null;
  reviewedAt?: string | null;
  /** Server-signed proof of this pair; valid forever, refreshed on every sync. */
  pairToken?: string | null;
}

export interface InviteProof {
  pk: string;
  exp: number;
  sig: string;
  kem?: string;
}

export interface CreateGameOptions {
  firstPlayer?: string;
  pairToken?: string | null;
  inviteProof?: InviteProof;
  keyShare?: string;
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

const MAX_POW_RETRIES = 3;

/**
 * Sends a POST body that may need proof of work. The relay answers 428 with the
 * challenge parameters; solve them in a worker and retry. Challenges can be
 * replaced while the alert level changes, so retry until the relay accepts the
 * work or the budget is exhausted.
 */
async function requestWithPow<T>(
  path: string,
  buildBody: (pow?: { challenge: string; nonce: string }) => Record<string, unknown>,
  options: { signal?: AbortSignal } = {},
): Promise<T> {
  const send = (pow?: { challenge: string; nonce: string }) =>
    request<T>(path, {
      method: "POST",
      body: JSON.stringify(buildBody(pow)),
      signal: options.signal,
    });

  let pow: { challenge: string; nonce: string } | undefined;
  let retries = 0;

  while (true) {
    try {
      return await send(pow);
    } catch (caught) {
      if (!(caught instanceof ApiError) || caught.status !== 428) {
        throw caught;
      }
      const body = caught.body as { challenge?: unknown; difficulty?: unknown } | null;
      if (
        !body ||
        typeof body.challenge !== "string" ||
        typeof body.difficulty !== "number" ||
        retries >= MAX_POW_RETRIES
      ) {
        throw caught;
      }
      retries += 1;
      const nonce = await solvePow(body.challenge, body.difficulty, {
        signal: options.signal,
      });
      pow = { challenge: body.challenge, nonce };
    }
  }
}

export async function ensureSession(identity: {
  publicKeyId: string;
  privateJwk: JsonWebKey;
}): Promise<{ pubkey: string }> {
  const me = await request<{ pubkey: string | null }>("/api/me");
  if (me.pubkey === identity.publicKeyId) {
    return { pubkey: me.pubkey };
  }

  const challenge = await requestWithPow<{ nonce: string }>("/api/auth/challenge", (pow) => ({
    pubkey: identity.publicKeyId,
    ...(pow ? { pow } : {}),
  }));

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
  if (options.keyShare) {
    payload.keyShare = options.keyShare;
  }

  const data = await requestWithPow<{ game: GameMeta }>(
    "/api/games",
    (pow) => ({ ...payload, ...(pow ? { pow } : {}) }),
    { signal: options.signal },
  );
  return data.game;
}

export interface CreateGameWithMoveOptions {
  gameId: string;
  gameSalt: string;
  envelope: MoveEnvelope;
  pairToken?: string | null;
  inviteProof?: InviteProof;
  keyShare?: string | null;
  signal?: AbortSignal;
}

/**
 * Creates a new game together with the opener's first handoff. The client
 * prepared the game id, salt, and signed move before contacting the relay.
 */
export async function createGameWithMove(
  peerPubkey: string,
  options: CreateGameWithMoveOptions,
): Promise<{ game: GameMeta; match: MatchStatus | null; existing: boolean }> {
  const payload: Record<string, unknown> = {
    peerPubkey,
    gameId: options.gameId,
    gameSalt: options.gameSalt,
    envelope: options.envelope,
  };
  if (options.pairToken) {
    payload.pairToken = options.pairToken;
  }
  if (options.inviteProof) {
    payload.invite = options.inviteProof;
  }
  if (options.keyShare) {
    payload.keyShare = options.keyShare;
  }

  const data = await requestWithPow<{
    game: GameMeta;
    match?: MatchStatus | null;
    existing?: boolean;
  }>(
    "/api/games",
    (pow) => ({ ...payload, ...(pow ? { pow } : {}) }),
    { signal: options.signal },
  );
  return {
    game: data.game,
    match: data.match ?? null,
    existing: Boolean(data.existing),
  };
}

export async function getGameOffers(gameId: string): Promise<GameOffers> {
  return request<GameOffers>(`/api/games/${encodeURIComponent(gameId)}/offers`);
}

export async function postRematch(
  gameId: string,
  action: "accept" | "decline",
  firstPlayer?: string,
  durationMinutes?: number | null,
  keyShare?: string,
): Promise<RematchStatus> {
  const data = await request<{ rematch: RematchStatus }>(
    `/api/games/${encodeURIComponent(gameId)}/rematch`,
    {
      method: "POST",
      body: JSON.stringify({
        action,
        firstPlayer,
        durationMinutes,
        ...(keyShare ? { keyShare } : {}),
      }),
    },
  );
  return data.rematch;
}

/**
 * Creates the opener's rematch game and records their first handoff in one
 * step. The client prepared the game id, salt, and signed move locally.
 */
export async function startRematch(
  gameId: string,
  input: {
    gameId: string;
    gameSalt: string;
    envelope: MoveEnvelope;
    keyShare?: string | null;
  },
): Promise<{ game: GameMeta; rematch: RematchStatus }> {
  return request<{ game: GameMeta; rematch: RematchStatus }>(
    `/api/games/${encodeURIComponent(gameId)}/rematch/start`,
    {
      method: "POST",
      body: JSON.stringify({
        gameId: input.gameId,
        gameSalt: input.gameSalt,
        envelope: input.envelope,
        ...(input.keyShare ? { keyShare: input.keyShare } : {}),
      }),
    },
  );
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

export async function sendNudge(gameId: string): Promise<{ sent: boolean }> {
  return request<{ sent: boolean }>(
    `/api/games/${encodeURIComponent(gameId)}/nudge`,
    {
      method: "POST",
      body: JSON.stringify({}),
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
  await requestWithPow<{ subscribed: boolean }>("/api/push/subscriptions", (pow) => ({
    ...subscription,
    ...(pow ? { pow } : {}),
  }));
}

export async function deletePushSubscription(endpoint: string): Promise<void> {
  await request<{ removed: boolean }>("/api/push/subscriptions", {
    method: "DELETE",
    body: JSON.stringify({ endpoint }),
  });
}
