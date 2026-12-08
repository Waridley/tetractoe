import Fastify, { type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import staticPlugin from "@fastify/static";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { generateVAPIDKeys, sendNotification, setVapidDetails, WebPushError } from "web-push";
import {
  canonicalJson,
  genesisHash,
  hashEnvelope,
  publicKeyId,
  randomBase64,
  verifyEnvelope,
  verifyText,
} from "@tetractoe/crypto";
import { classifyCreation } from "./admission.js";
import { mintPairToken, verifyPairToken } from "./pairToken.js";
import { createChallengeStore } from "./pow.js";
import {
  ALL_DAYS,
  dueReminderKey,
  isValidTimeZone,
  isWaitingForTurn,
  normalizeReminderDays,
  normalizeReminderSlots,
  normalizeReminderTimes,
  REMINDER_SLOTS,
  type TurnReminderSchedule,
} from "./reminders.js";
import {
  db,
  publicGame,
  publicMatch,
  publicMove,
  publicProfile,
  publicRematch,
  publicRestriction,
  type GameRow,
  type MatchRequestRow,
  type MatchRestrictionRow,
  type MoveRow,
  type ProfileRow,
  type NotificationPreferenceRow,
  type PushConfigRow,
  type PushSubscriptionRow,
  type RematchRow,
  type TurnReminderRow,
} from "./db.js";

const app = Fastify({ logger: true });
await app.register(cookie);

const SESSION_COOKIE = "tl_session";
const SESSION_TTL = 1000 * 60 * 60 * 24 * 30;
const NONCE_TTL = 1000 * 60 * 5;

function envDuration(name: string, fallback: number): number {
  const configured = Number(process.env[name]);
  return Number.isFinite(configured) && configured >= 0 ? configured : fallback;
}

function envInteger(name: string, fallback: number, minimum = 0): number {
  const configured = Number(process.env[name]);
  return Number.isFinite(configured) && configured >= minimum
    ? Math.floor(configured)
    : fallback;
}

const CLOSED_GAME_RETENTION_MS = envDuration(
  "CLOSED_GAME_RETENTION_MS",
  1000 * 60 * 60 * 24 * 30,
);
const PENDING_GAME_RETENTION_MS = envDuration(
  "PENDING_GAME_RETENTION_MS",
  1000 * 60 * 60 * 24 * 14,
);
const PAIR_TOKEN_TTL = envDuration("PAIR_TOKEN_TTL", 1000 * 60 * 60 * 24 * 90);
const INVITE_SLOTS = envInteger("INVITE_SLOTS", 3, 0);
const POW_CHALLENGE_TTL = envDuration("POW_CHALLENGE_TTL", 1000 * 60 * 5);
const MAX_PENDING_ONE_SIDED = envInteger("MAX_PENDING_ONE_SIDED", 10_000, 0);
const MAX_OPEN_GAMES = envInteger("MAX_OPEN_GAMES", 50_000, 0);

const POW_DIFFICULTIES = {
  cold: envInteger("POW_HEX_NEW_PAIR_COLD", 5, 0),
  established: envInteger("POW_HEX_NEW_PAIR_ESTABLISHED", 3, 0),
  stale: envInteger("POW_HEX_STALE_PAIR", 3, 0),
};

const VAPID_SUBJECT = process.env.VAPID_SUBJECT ?? "mailto:tetractoe@example.com";

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

function loadVapidKeys(): VapidKeys {
  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate) {
    return { publicKey: envPublic, privateKey: envPrivate };
  }

  const stored = db
    .prepare("SELECT * FROM push_config WHERE id = 1")
    .get() as unknown as PushConfigRow | undefined;
  if (stored) {
    return { publicKey: stored.public_key, privateKey: stored.private_key };
  }

  const generated = generateVAPIDKeys();
  db.prepare("INSERT INTO push_config (id, public_key, private_key) VALUES (1, ?, ?)").run(
    generated.publicKey,
    generated.privateKey,
  );
  app.log.info("Generated and stored persistent VAPID keys for Web Push.");
  return generated;
}

const vapidKeys = loadVapidKeys();
setVapidDetails(VAPID_SUBJECT, vapidKeys.publicKey, vapidKeys.privateKey);

interface RelaySecretRow {
  pair_token_secret: string;
}

/**
 * The pair-token key is relay configuration, not player data. It is persisted
 * so tokens survive relay restarts. Rotating it invalidates every token; clients
 * then fall back to retained game history or a fresh invite.
 */
function loadPairTokenSecret(): string {
  const fromEnv = process.env.PAIR_TOKEN_SECRET?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  const stored = db
    .prepare("SELECT pair_token_secret FROM relay_secrets WHERE id = 1")
    .get() as unknown as RelaySecretRow | undefined;
  if (stored) {
    return stored.pair_token_secret;
  }
  const generated = randomBase64(32);
  db.prepare("INSERT INTO relay_secrets (id, pair_token_secret) VALUES (1, ?)").run(generated);
  app.log.info("Generated and stored a persistent pair-token secret.");
  return generated;
}

const pairTokenSecret = loadPairTokenSecret();

const nonces = new Map<string, { pubkey: string; expires: number }>();
const rateBuckets = new Map<string, { count: number; reset: number }>();
const pubkeyRateBuckets = new Map<string, { count: number; reset: number }>();
const powChallenges = createChallengeStore(POW_CHALLENGE_TTL);

// IP buckets are a backstop for unauthenticated endpoints only. Authenticated
// actions are limited per identity so VPN users are not penalized for sharing
// an address with other players.
function rateLimit(request: FastifyRequest, bucket: string, limit: number, windowMs = 60_000): boolean {
  const key = `${request.ip}:${bucket}`;
  return bumpBucket(rateBuckets, key, limit, windowMs);
}

function rateLimitPubkey(pubkey: string, bucket: string, limit: number, windowMs = 60_000): boolean {
  return bumpBucket(pubkeyRateBuckets, `${pubkey}:${bucket}`, limit, windowMs);
}

function bumpBucket(
  buckets: Map<string, { count: number; reset: number }>,
  key: string,
  limit: number,
  windowMs: number,
): boolean {
  const now = Date.now();
  const current = buckets.get(key);
  if (!current || current.reset <= now) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  if (current.count >= limit) {
    return false;
  }
  current.count += 1;
  return true;
}

function purgeClosedGames(): void {
  const cutoff = new Date(Date.now() - CLOSED_GAME_RETENTION_MS).toISOString();
  db.prepare("DELETE FROM games WHERE closed_at IS NOT NULL AND closed_at <= ?").run(cutoff);
}

/**
 * An open game that never got a move from both sides is abandoned. Purging it
 * bounds every creation-side spam vector to rate × retention.
 */
function purgeOneSidedGames(): void {
  const cutoff = new Date(Date.now() - PENDING_GAME_RETENTION_MS).toISOString();
  db.prepare(
    "DELETE FROM games WHERE closed_at IS NULL AND both_moved = 0 AND updated_at <= ?",
  ).run(cutoff);
}

/**
 * Clients keep the full move log locally and only need the newest snapshot to
 * sync. Retain the last two encrypted states so a client can still validate a
 * move when it missed the previous fetch, and drop everything older to keep
 * relay storage bounded by the number of games rather than moves played.
 */
function pruneMoveHistory(): void {
  const games = db
    .prepare("SELECT game_id, MAX(seq) AS latest FROM moves GROUP BY game_id")
    .all() as unknown as Array<{ game_id: string; latest: number }>;
  const prune = db.prepare("DELETE FROM moves WHERE game_id = ? AND seq < ?");
  for (const game of games) {
    prune.run(game.game_id, Math.max(1, game.latest - 1));
  }
}

function purgeExpiredRestrictions(): void {
  db.prepare("DELETE FROM match_restrictions WHERE expires_at IS NOT NULL AND expires_at <= ?").run(
    new Date().toISOString(),
  );
}

function activeRestriction(blocker: string, blocked: string): MatchRestrictionRow | undefined {
  return db
    .prepare(
      `SELECT * FROM match_restrictions
       WHERE blocker = ? AND blocked = ? AND (expires_at IS NULL OR expires_at > ?)`,
    )
    .get(blocker, blocked, new Date().toISOString()) as unknown as MatchRestrictionRow | undefined;
}

function setRestriction(
  blocker: string,
  blocked: string,
  durationMinutes: number | null,
): MatchRestrictionRow {
  const now = new Date().toISOString();
  const expiresAt =
    durationMinutes === null ? null : new Date(Date.now() + durationMinutes * 60_000).toISOString();

  db.prepare(
    `INSERT INTO match_restrictions (blocker, blocked, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(blocker, blocked) DO UPDATE SET
       expires_at = excluded.expires_at,
       updated_at = excluded.updated_at`,
  ).run(blocker, blocked, expiresAt, now, now);

  return db
    .prepare("SELECT * FROM match_restrictions WHERE blocker = ? AND blocked = ?")
    .get(blocker, blocked) as unknown as MatchRestrictionRow;
}

function opposingPlayer(game: GameRow, pubkey: string): string {
  return game.player_a === pubkey ? game.player_b : game.player_a;
}

/** Established means the player has at least one game in which both sides moved. */
function establishedPlayer(pubkey: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM games
         WHERE (player_a = ? OR player_b = ?) AND both_moved = 1
         LIMIT 1`,
      )
      .get(pubkey, pubkey),
  );
}

/**
 * A retained game between the pair. The first game in a pair can only be
 * created with a valid invite (or a legacy pre-admission game), so its existence
 * is the server's proof of the contact relationship. This is the fallback when
 * a client has no pair token (for example after a relay purge or a device wipe).
 */
function retainedPair(playerA: string, playerB: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM games
         WHERE (player_a = ? AND player_b = ?) OR (player_a = ? AND player_b = ?)
         LIMIT 1`,
      )
      .get(playerA, playerB, playerB, playerA),
  );
}

function outstandingInvites(pubkey: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count FROM games
       WHERE created_by = ? AND invite_charged = 1 AND both_moved = 0 AND closed_at IS NULL`,
    )
    .get(pubkey) as unknown as { count: number };
  return row.count;
}

function openGameForPair(playerA: string, playerB: string): GameRow | undefined {
  return db
    .prepare(
      `SELECT * FROM games
       WHERE closed_at IS NULL
         AND ((player_a = ? AND player_b = ?) OR (player_a = ? AND player_b = ?))
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
    )
    .get(playerA, playerB, playerB, playerA) as unknown as GameRow | undefined;
}

function openGameCount(): number {
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM games WHERE closed_at IS NULL")
    .get() as unknown as { count: number };
  return row.count;
}

function pendingOneSidedCount(): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS count FROM games WHERE closed_at IS NULL AND both_moved = 0",
    )
    .get() as unknown as { count: number };
  return row.count;
}

/** Mint a fresh pair token for any game; the game itself proves the pair. */
function pairTokenFor(row: GameRow): string | null {
  return mintPairToken(pairTokenSecret, row.player_a, row.player_b, PAIR_TOKEN_TTL);
}

function gameMeta(row: GameRow, reviewedAt: string | null = null) {
  return publicGame(row, reviewedAt, pairTokenFor(row));
}

async function verifyInviteProof(
  invite: { pk: string; exp: number; sig: string } | undefined,
  peerPubkey: string,
): Promise<boolean> {
  if (!invite) {
    return false;
  }
  if (invite.pk !== peerPubkey) {
    return false;
  }
  if (!Number.isFinite(invite.exp) || invite.exp < Date.now()) {
    return false;
  }
  const publicJwk = parsePubkey(invite.pk);
  if (!publicJwk) {
    return false;
  }
  if (!(await verifyText(publicJwk, canonicalJson({ pk: invite.pk, exp: invite.exp }), invite.sig))) {
    return false;
  }
  return true;
}

function capacityReachedFor(decision: { chargeInvite: boolean; requiresPow: boolean }): boolean {
  if (openGameCount() >= MAX_OPEN_GAMES) {
    return true;
  }
  if (pendingOneSidedCount() >= MAX_PENDING_ONE_SIDED) {
    // Preserve capacity for established pairs; reject new/charged creations first.
    return decision.chargeInvite || decision.requiresPow;
  }
  return false;
}

function matchBlockedReply(
  reply: { code: (status: number) => { send: (body: unknown) => void } },
  restriction: MatchRestrictionRow,
) {
  return reply.code(403).send({
    error: "match blocked",
    blocked: restriction.expires_at === null,
    blockedUntil: restriction.expires_at,
  });
}

purgeClosedGames();
purgeOneSidedGames();
purgeExpiredRestrictions();
pruneMoveHistory();

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [nonce, record] of nonces) {
    if (record.expires < now) {
      nonces.delete(nonce);
    }
  }
  for (const [key, record] of rateBuckets) {
    if (record.reset < now) {
      rateBuckets.delete(key);
    }
  }
  for (const [key, record] of pubkeyRateBuckets) {
    if (record.reset < now) {
      pubkeyRateBuckets.delete(key);
    }
  }
  powChallenges.cleanup(now);
  db.prepare("DELETE FROM sessions WHERE expires <= ?").run(now);
  purgeClosedGames();
  purgeOneSidedGames();
  purgeExpiredRestrictions();
  pruneMoveHistory();
}, 60 * 60 * 1000);
cleanupTimer.unref();

function parsePubkey(value: string): JsonWebKey | null {
  try {
    const jwk = JSON.parse(value) as JsonWebKey;
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
      return null;
    }
    if (publicKeyId(jwk) !== value) {
      return null;
    }
    return jwk;
  } catch {
    return null;
  }
}

function authPubkey(request: FastifyRequest): string | null {
  const token = request.cookies[SESSION_COOKIE];
  if (!token) {
    return null;
  }
  const session = db
    .prepare("SELECT pubkey FROM sessions WHERE token = ? AND expires > ?")
    .get(token, Date.now()) as unknown as { pubkey: string } | undefined;
  if (!session) {
    db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
    return null;
  }
  return session.pubkey;
}

function requireAuth(request: FastifyRequest, reply: { code: (status: number) => { send: (body: unknown) => void } }): string | null {
  const pubkey = authPubkey(request);
  if (!pubkey) {
    reply.code(401).send({ error: "unauthorized" });
    return null;
  }
  return pubkey;
}

function reviewedAtFor(gameId: string, pubkey: string): string | null {
  const row = db
    .prepare("SELECT reviewed_at FROM game_reviews WHERE game_id = ? AND pubkey = ?")
    .get(gameId, pubkey) as unknown as { reviewed_at: string | null } | undefined;
  return row?.reviewed_at ?? null;
}

function markGameReviewed(gameId: string, pubkey: string): string {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO game_reviews (game_id, pubkey, reviewed_at)
     VALUES (?, ?, ?)
     ON CONFLICT(game_id, pubkey) DO UPDATE SET reviewed_at = excluded.reviewed_at`,
  ).run(gameId, pubkey, now);
  return now;
}

function ensureGameUnreviewed(gameId: string, pubkey: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO game_reviews (game_id, pubkey, reviewed_at)
     VALUES (?, ?, NULL)`,
  ).run(gameId, pubkey);
}

async function sendPushToPlayer(
  pubkey: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const subscriptions = db
    .prepare("SELECT * FROM push_subscriptions WHERE pubkey = ?")
    .all(pubkey) as unknown as PushSubscriptionRow[];
  if (subscriptions.length === 0) {
    return false;
  }

  const body = JSON.stringify(payload);

  await Promise.allSettled(
    subscriptions.map(async (subscription) => {
      try {
        await sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          body,
          { TTL: 60 * 60 * 24, urgency: "normal", timeout: 5000 },
        );
      } catch (error) {
        if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
          db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(subscription.endpoint);
          return;
        }
        app.log.warn({ err: error }, "Web Push delivery failed");
      }
    }),
  );

  return true;
}

function moveNotificationsEnabled(pubkey: string): boolean {
  const row = db
    .prepare("SELECT * FROM notification_preferences WHERE pubkey = ?")
    .get(pubkey) as unknown as NotificationPreferenceRow | undefined;
  return row ? row.move_notifications === 1 : true;
}

async function notifyOtherParticipant(
  game: GameRow,
  actorPubkey: string,
  body = "Open the game to see the latest move or result.",
  kind: "move" | "invitation" | "rematch" = "move",
): Promise<void> {
  const otherPubkey = game.player_a === actorPubkey ? game.player_b : game.player_a;
  if (!otherPubkey || otherPubkey === actorPubkey) {
    return;
  }
  if (kind === "move" && !moveNotificationsEnabled(otherPubkey)) {
    return;
  }

  await sendPushToPlayer(otherPubkey, {
    title: "Tetractoe",
    body,
    gameId: game.id,
    tag: `game-${game.id}`,
  });
}

/**
 * At each chosen local time, remind a player only when one of their open games
 * is waiting on their move. The relay knows just the latest actor and never
 * decrypts board state.
 */
async function deliverTurnReminders(now = new Date()): Promise<void> {
  const rows = db
    .prepare("SELECT * FROM turn_reminders WHERE enabled = 1")
    .all() as unknown as TurnReminderRow[];

  for (const row of rows) {
    let storedTimes: string[];
    try {
      storedTimes = JSON.parse(row.times) as string[];
    } catch {
      continue;
    }
    if (!Array.isArray(storedTimes)) {
      continue;
    }

    let storedDays: number[] = ALL_DAYS;
    try {
      const parsedDays = JSON.parse(row.days) as unknown;
      if (Array.isArray(parsedDays)) {
        storedDays = normalizeReminderDays(
          parsedDays.filter((day): day is number => typeof day === "number"),
        );
      }
    } catch {
      storedDays = ALL_DAYS;
    }

    const schedule: TurnReminderSchedule = {
      enabled: row.enabled === 1,
      times: normalizeReminderTimes(normalizeReminderSlots(storedTimes)),
      days: storedDays,
      timezone: row.timezone,
    };

    let key: string | null;
    try {
      key = dueReminderKey(schedule, row.last_sent_key, now);
    } catch {
      continue;
    }
    if (key === null) {
      continue;
    }

    const waiting = db
      .prepare(
        `SELECT * FROM games
         WHERE closed_at IS NULL AND (player_a = ? OR player_b = ?)
         ORDER BY updated_at DESC`,
      )
      .all(row.pubkey, row.pubkey) as unknown as GameRow[];
    const game = waiting.find((candidate) => isWaitingForTurn(candidate, row.pubkey));

    // Mark this minute handled even when no game is waiting, so one reminder
    // is sent at most once per chosen time per day.
    db.prepare(
      "UPDATE turn_reminders SET last_sent_key = ?, updated_at = ? WHERE pubkey = ?",
    ).run(key, new Date().toISOString(), row.pubkey);

    if (!game) {
      continue;
    }

    await sendPushToPlayer(row.pubkey, {
      kind: "turn-reminder",
      title: "It's your turn",
      body: "Open Tetractoe to make your move.",
      gameId: game.id,
      tag: `turn-reminder-${game.id}`,
    });
  }
}

const reminderTimer = setInterval(() => {
  deliverTurnReminders().catch((error) => {
    app.log.warn({ err: error }, "Turn reminder check failed");
  });
}, 30_000);
reminderTimer.unref();

const envelopeSchema = z.object({
  gameId: z.string().min(1).max(100),
  seq: z.number().int().positive(),
  actorPubkey: z.string().min(1).max(500),
  ciphertext: z.string().min(1).max(200_000),
  iv: z.string().min(1).max(100),
  prevHash: z.string().min(1).max(200),
  signature: z.string().min(1).max(500),
});

const profileSchema = z.object({
  gameId: z.string().min(1).max(100),
  actorPubkey: z.string().min(1).max(500),
  ciphertext: z.string().min(1).max(50_000),
  iv: z.string().min(1).max(100),
  signature: z.string().min(1).max(500),
});

const pushEndpointSchema = z
  .string()
  .url()
  .max(1000)
  .refine((value) => value.startsWith("https://"), "push endpoint must be HTTPS");

const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({
    p256dh: z.string().min(1).max(500),
    auth: z.string().min(1).max(500),
  }),
});

const reminderTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const reminderSlotSchema = z.union([z.literal(""), reminderTimeSchema]);

const turnReminderSchema = z.object({
  enabled: z.boolean(),
  times: z.array(reminderSlotSchema).max(REMINDER_SLOTS),
  days: z.array(z.number().int().min(0).max(6)).max(7).default(ALL_DAYS),
  timezone: z.string().min(1).max(100),
});

const notificationPreferenceSchema = z.object({
  moveNotifications: z.boolean(),
});

app.addHook("onSend", async (request, reply, payload) => {
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "no-referrer");
  reply.header("X-Frame-Options", "DENY");
  reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (request.url.startsWith("/api/")) {
    reply.header("Cache-Control", "no-store");
  }
  if (process.env.NODE_ENV === "production") {
    reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    reply.header("Cross-Origin-Resource-Policy", "same-origin");
    reply.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
  }
  return payload;
});

app.setErrorHandler((error, _request, reply) => {
  if (error instanceof z.ZodError) {
    return reply.code(400).send({ error: "invalid request", details: error.issues });
  }
  const code = (error as { code?: unknown }).code;
  if (
    code === "SQLITE_FULL" ||
    (error instanceof Error && /database or disk is full/i.test(error.message))
  ) {
    app.log.error(error);
    return reply.code(503).send({
      error: "The game service is full right now. Try again later.",
    });
  }
  app.log.error(error);
  return reply.code(500).send({ error: "internal error" });
});

app.get("/api/health", async () => ({ ok: true }));

app.post("/api/auth/challenge", async (request, reply) => {
  if (!rateLimit(request, "auth", 120)) {
    return reply.code(429).send({ error: "too many auth attempts" });
  }
  const body = z.object({ pubkey: z.string().min(1).max(500) }).parse(request.body);
  if (!parsePubkey(body.pubkey)) {
    return reply.code(400).send({ error: "invalid public key" });
  }

  const nonce = randomBase64(32);
  nonces.set(nonce, { pubkey: body.pubkey, expires: Date.now() + NONCE_TTL });
  return { nonce };
});

app.post("/api/auth/session", async (request, reply) => {
  if (!rateLimit(request, "session", 120)) {
    return reply.code(429).send({ error: "too many auth attempts" });
  }
  const body = z
    .object({
      pubkey: z.string().min(1).max(500),
      nonce: z.string().min(1).max(200),
      signature: z.string().min(1).max(500),
    })
    .parse(request.body);

  const record = nonces.get(body.nonce);
  if (!record || record.pubkey !== body.pubkey || record.expires < Date.now()) {
    return reply.code(400).send({ error: "invalid or expired nonce" });
  }

  const publicJwk = parsePubkey(body.pubkey);
  if (!publicJwk || !(await verifyText(publicJwk, body.nonce, body.signature))) {
    return reply.code(400).send({ error: "invalid signature" });
  }

  nonces.delete(body.nonce);

  const token = randomBase64(32);
  db.prepare("INSERT INTO sessions (token, pubkey, expires) VALUES (?, ?, ?)").run(
    token,
    body.pubkey,
    Date.now() + SESSION_TTL,
  );

  const secureCookie =
    process.env.COOKIE_SECURE === "true" ||
    (process.env.COOKIE_SECURE !== "false" && process.env.NODE_ENV === "production");

  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookie,
    path: "/",
    maxAge: Math.floor(SESSION_TTL / 1000),
  });

  return { pubkey: body.pubkey };
});

app.get("/api/me", async (request) => {
  return { pubkey: authPubkey(request) };
});

app.get("/api/push/config", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  return { enabled: true, publicKey: vapidKeys.publicKey };
});

app.post("/api/push/subscriptions", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "push", 60)) {
    return reply.code(429).send({ error: "too many push subscription updates" });
  }

  const subscription = pushSubscriptionSchema.parse(request.body);
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO push_subscriptions (endpoint, pubkey, p256dh, auth, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       pubkey = excluded.pubkey,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       updated_at = excluded.updated_at`,
  ).run(
    subscription.endpoint,
    pubkey,
    subscription.keys.p256dh,
    subscription.keys.auth,
    now,
    now,
  );

  return reply.code(201).send({ subscribed: true });
});

app.delete("/api/push/subscriptions", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const body = z.object({ endpoint: pushEndpointSchema }).parse(request.body);
  const result = db
    .prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND pubkey = ?")
    .run(body.endpoint, pubkey);

  return { removed: Number(result.changes) > 0 };
});

app.get("/api/push/reminders", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const row = db
    .prepare("SELECT * FROM turn_reminders WHERE pubkey = ?")
    .get(pubkey) as unknown as TurnReminderRow | undefined;
  if (!row) {
    return {
      reminders: {
        enabled: false,
        times: ["", "", ""],
        days: ALL_DAYS,
        timezone: "",
      },
    };
  }

  let storedTimes: string[] = [];
  try {
    const parsed = JSON.parse(row.times) as unknown;
    if (Array.isArray(parsed)) {
      storedTimes = parsed.filter((time): time is string => typeof time === "string");
    }
  } catch {
    storedTimes = [];
  }

  let storedDays: number[] = ALL_DAYS;
  try {
    const parsed = JSON.parse(row.days) as unknown;
    if (Array.isArray(parsed)) {
      storedDays = normalizeReminderDays(
        parsed.filter((day): day is number => typeof day === "number"),
      );
    }
  } catch {
    storedDays = ALL_DAYS;
  }

  return {
    reminders: {
      enabled: row.enabled === 1,
      times: normalizeReminderSlots(storedTimes),
      days: storedDays,
      timezone: row.timezone,
    },
  };
});

app.put("/api/push/reminders", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "reminders", 60)) {
    return reply.code(429).send({ error: "too many reminder updates" });
  }

  const body = turnReminderSchema.parse(request.body);
  if (!isValidTimeZone(body.timezone)) {
    return reply.code(400).send({ error: "invalid time zone" });
  }

  const times = normalizeReminderSlots(body.times);
  const days = normalizeReminderDays(body.days);
  const enabled = body.enabled && times.some(Boolean) && days.length > 0;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO turn_reminders (pubkey, times, days, timezone, enabled, last_sent_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT(pubkey) DO UPDATE SET
       times = excluded.times,
       days = excluded.days,
       timezone = excluded.timezone,
       enabled = excluded.enabled,
       last_sent_key = NULL,
       updated_at = excluded.updated_at`,
  ).run(
    pubkey,
    JSON.stringify(times),
    JSON.stringify(days),
    body.timezone,
    enabled ? 1 : 0,
    now,
    now,
  );

  return {
    reminders: {
      enabled,
      times,
      days,
      timezone: body.timezone,
    },
  };
});

app.get("/api/push/preferences", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const row = db
    .prepare("SELECT * FROM notification_preferences WHERE pubkey = ?")
    .get(pubkey) as unknown as NotificationPreferenceRow | undefined;
  return {
    preferences: {
      moveNotifications: row ? row.move_notifications === 1 : true,
    },
  };
});

app.put("/api/push/preferences", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "preferences", 60)) {
    return reply.code(429).send({ error: "too many notification updates" });
  }

  const body = notificationPreferenceSchema.parse(request.body);
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO notification_preferences (pubkey, move_notifications, created_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(pubkey) DO UPDATE SET
       move_notifications = excluded.move_notifications,
       updated_at = excluded.updated_at`,
  ).run(pubkey, body.moveNotifications ? 1 : 0, now, now);

  return { preferences: { moveNotifications: body.moveNotifications } };
});

interface GameCreation {
  row: GameRow;
  existing: boolean;
}

async function createOrReuseGame(
  playerA: string,
  playerB: string,
  createdBy: string,
  inviteCharged: boolean,
): Promise<GameCreation> {
  const gameSalt = randomBase64(32);
  const gameId = randomUUID();
  const genesis = await genesisHash(gameId);

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db
      .prepare(
        `SELECT * FROM games
         WHERE closed_at IS NULL
           AND ((player_a = ? AND player_b = ?) OR (player_a = ? AND player_b = ?))
         ORDER BY updated_at DESC, created_at DESC
         LIMIT 1`,
      )
      .get(playerA, playerB, playerB, playerA) as unknown as GameRow | undefined;

    if (existing) {
      db.exec("COMMIT");
      return { row: existing, existing: true };
    }

    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO games (
         id, player_a, player_b, game_salt, genesis_hash,
         created_at, updated_at, last_seq, last_hash,
         last_actor, both_moved, created_by, invite_charged
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, 0, ?, ?)`,
    ).run(
      gameId,
      playerA,
      playerB,
      gameSalt,
      genesis,
      now,
      now,
      genesis,
      createdBy,
      inviteCharged ? 1 : 0,
    );

    const row = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId) as unknown as GameRow;
    db.exec("COMMIT");
    return { row, existing: false };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const inviteProofSchema = z.object({
  pk: z.string().min(1).max(500),
  exp: z.number(),
  sig: z.string().min(1).max(500),
});

const powProofSchema = z.object({
  challenge: z.string().min(1).max(200),
  nonce: z.string().min(1).max(100),
});

const createGameSchema = z.object({
  peerPubkey: z.string().min(1).max(500),
  firstPlayer: z.string().min(1).max(500).optional(),
  invite: inviteProofSchema.optional(),
  pairToken: z.string().min(1).max(2000).optional(),
  pow: powProofSchema.optional(),
});

app.post("/api/games", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "create-game", 10, 60 * 60 * 1000)) {
    return reply.code(429).send({
      error: "You've reached the invite limit. Wait a little before inviting more players.",
    });
  }

  const body = createGameSchema.parse(request.body);
  if (body.peerPubkey === pubkey) {
    return reply.code(400).send({ error: "cannot play against yourself" });
  }
  if (!parsePubkey(body.peerPubkey)) {
    return reply.code(400).send({ error: "invalid peer public key" });
  }

  if (body.firstPlayer !== undefined && body.firstPlayer !== pubkey && body.firstPlayer !== body.peerPubkey) {
    return reply.code(400).send({ error: "first player must be a participant" });
  }

  const restriction = activeRestriction(body.peerPubkey, pubkey);
  if (restriction) {
    return matchBlockedReply(reply, restriction);
  }

  const playerA = body.firstPlayer ?? pubkey;
  const playerB = playerA === pubkey ? body.peerPubkey : pubkey;

  // Reusing the single open game for this pair writes no row, so it is free.
  const openGame = openGameForPair(playerA, playerB);
  if (openGame) {
    return reply.code(200).send({ game: gameMeta(openGame), existing: true });
  }

  const pairToken = verifyPairToken(
    pairTokenSecret,
    body.pairToken,
    pubkey,
    body.peerPubkey,
  );
  const inviteValid = await verifyInviteProof(body.invite, body.peerPubkey);

  const decision = classifyCreation(
    {
      blocked: false,
      openGameExists: false,
      pairTokenFresh: pairToken.valid && pairToken.fresh,
      pairTokenStale: pairToken.valid && !pairToken.fresh,
      retainedPair: retainedPair(playerA, playerB),
      inviteValid,
      actorEstablished: establishedPlayer(pubkey),
      peerEstablished: establishedPlayer(body.peerPubkey),
    },
    POW_DIFFICULTIES,
  );

  if (!decision.allowed) {
    return reply.code(403).send({
      error: "You need an invite from this player to start a game.",
    });
  }

  if (capacityReachedFor(decision)) {
    return reply.code(503).send({
      error: "The game service is busy right now. Try again later.",
    });
  }

  if (decision.chargeInvite && outstandingInvites(pubkey) >= INVITE_SLOTS) {
    return reply.code(429).send({
      error:
        "You've reached the invite limit. Wait for one of your games to get a move before accepting more invites.",
    });
  }

  if (decision.requiresPow) {
    const proof = body.pow;
    const verified =
      proof &&
      powChallenges.consume(
        proof.challenge,
        pubkey,
        body.peerPubkey,
        decision.difficulty,
        proof.nonce,
      );

    if (!verified) {
      const challenge = powChallenges.mint(
        pubkey,
        body.peerPubkey,
        decision.difficulty,
      );
      return reply.code(428).send({
        error: "This game needs a little preparation. Retrying automatically.",
        challenge: challenge.challenge,
        difficulty: challenge.difficulty,
        expiresAt: challenge.expiresAt,
      });
    }
  }

  const { row, existing } = await createOrReuseGame(
    playerA,
    playerB,
    pubkey,
    decision.chargeInvite,
  );

  if (!existing) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO match_requests (game_id, requested_by, status, created_at, updated_at)
       VALUES (?, ?, 'requested', ?, ?)
       ON CONFLICT(game_id) DO NOTHING`,
    ).run(row.id, pubkey, now, now);

    void notifyOtherParticipant(
      row,
      pubkey,
      "You have a new match invitation. Open the game to accept by playing or decline it.",
      "invitation",
    );
  }

  return reply.code(existing ? 200 : 201).send({ game: gameMeta(row), existing });
});

app.post("/api/pow/challenge", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "pow-challenge", 30, 60 * 60 * 1000)) {
    return reply.code(429).send({
      error: "You've reached the game preparation limit. Try again later.",
    });
  }

  const body = z
    .object({
      peerPubkey: z.string().min(1).max(500),
      pairToken: z.string().min(1).max(2000).optional(),
      invite: inviteProofSchema.optional(),
    })
    .parse(request.body);
  if (body.peerPubkey === pubkey) {
    return reply.code(400).send({ error: "cannot play against yourself" });
  }
  if (!parsePubkey(body.peerPubkey)) {
    return reply.code(400).send({ error: "invalid peer public key" });
  }

  const restriction = activeRestriction(body.peerPubkey, pubkey);
  if (restriction) {
    return matchBlockedReply(reply, restriction);
  }

  const openGame = openGameForPair(pubkey, body.peerPubkey);
  const pairToken = verifyPairToken(
    pairTokenSecret,
    body.pairToken,
    pubkey,
    body.peerPubkey,
  );
  const inviteValid = await verifyInviteProof(body.invite, body.peerPubkey);
  const decision = classifyCreation(
    {
      blocked: false,
      openGameExists: Boolean(openGame),
      pairTokenFresh: pairToken.valid && pairToken.fresh,
      pairTokenStale: pairToken.valid && !pairToken.fresh,
      retainedPair: retainedPair(pubkey, body.peerPubkey),
      inviteValid,
      actorEstablished: establishedPlayer(pubkey),
      peerEstablished: establishedPlayer(body.peerPubkey),
    },
    POW_DIFFICULTIES,
  );

  if (!decision.allowed) {
    return reply.code(403).send({
      error: "You need an invite from this player to start a game.",
    });
  }

  const challenge = powChallenges.mint(
    pubkey,
    body.peerPubkey,
    decision.requiresPow ? decision.difficulty : 0,
  );
  return { challenge: challenge.challenge, difficulty: challenge.difficulty, expiresAt: challenge.expiresAt };
});

app.get("/api/games", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const rows = db
    .prepare(
      `SELECT g.*,
        (SELECT r.reviewed_at FROM game_reviews r
         WHERE r.game_id = g.id AND r.pubkey = ?) AS reviewed_at
       FROM games g
       WHERE g.player_a = ? OR g.player_b = ?
       ORDER BY g.updated_at DESC`,
    )
    .all(pubkey, pubkey, pubkey) as unknown as Array<GameRow & { reviewed_at: string | null }>;

  return { games: rows.map((row) => gameMeta(row, row.reviewed_at ?? null)) };
});

app.get("/api/games/:id", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  const row = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow | undefined;
  if (!row) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (row.player_a !== pubkey && row.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }

  // The client keeps the full log; the relay only returns the newest snapshots
  // needed to sync and validate the latest transition.
  const moves = db
    .prepare(
      `SELECT * FROM (
         SELECT * FROM moves WHERE game_id = ? ORDER BY seq DESC LIMIT 2
       ) ORDER BY seq ASC`,
    )
    .all(params.id) as unknown as MoveRow[];
  const profiles = db
    .prepare("SELECT * FROM game_profiles WHERE game_id = ? ORDER BY actor_pubkey ASC")
    .all(params.id) as unknown as ProfileRow[];

  return {
    game: gameMeta(row, reviewedAtFor(params.id, pubkey)),
    moves: moves.map(publicMove),
    profiles: profiles.map(publicProfile),
  };
});

app.post("/api/games/:id/review", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow | undefined;
  if (!game) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }

  return { reviewedAt: markGameReviewed(params.id, pubkey) };
});

app.post("/api/games/:id/over", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "game-over", 60)) {
    return reply.code(429).send({ error: "too many game-over updates" });
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  let game = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow | undefined;
  if (!game) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }

  if (!game.closed_at) {
    db.prepare("UPDATE games SET closed_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      params.id,
    );
    game = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow;
  }
  ensureGameUnreviewed(params.id, game.player_a);
  ensureGameUnreviewed(params.id, game.player_b);

  return { game: gameMeta(game, reviewedAtFor(params.id, pubkey)) };
});

app.post("/api/games/:id/close", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  let row = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow | undefined;
  if (!row) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (row.player_a !== pubkey && row.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }

  if (!row.closed_at) {
    db.prepare("UPDATE games SET closed_at = ? WHERE id = ?").run(new Date().toISOString(), params.id);
    row = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow;
  }

  const reviewedAt = markGameReviewed(params.id, pubkey);
  ensureGameUnreviewed(params.id, opposingPlayer(row, pubkey));

  return { game: gameMeta(row, reviewedAt) };
});

app.get("/api/games/:id/offers", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow | undefined;
  if (!game) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }

  const rematch = db
    .prepare("SELECT * FROM rematch_requests WHERE game_id = ?")
    .get(params.id) as unknown as RematchRow | undefined;
  const linkedRematch =
    rematch ??
    (db
      .prepare(
        `SELECT * FROM rematch_requests
         WHERE new_game_id = ? AND status IN ('requested', 'declined')
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(params.id) as unknown as RematchRow | undefined);
  const match = db
    .prepare("SELECT * FROM match_requests WHERE game_id = ?")
    .get(params.id) as unknown as MatchRequestRow | undefined;

  return {
    rematch: linkedRematch ? publicRematch(linkedRematch) : null,
    match: match ? publicMatch(match) : null,
  };
});

app.post("/api/games/:id/rematch", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "rematch", 30, 60 * 60 * 1000)) {
    return reply.code(429).send({ error: "too many rematch updates" });
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  const body = z
    .object({
      action: z.enum(["accept", "decline"]),
      firstPlayer: z.string().min(1).max(500).optional(),
      durationMinutes: z.number().int().min(0).max(525_600).nullable().optional(),
    })
    .parse(request.body);

  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow | undefined;
  if (!game) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }

  markGameReviewed(params.id, pubkey);
  ensureGameUnreviewed(params.id, opposingPlayer(game, pubkey));

  let rematch = db
    .prepare("SELECT * FROM rematch_requests WHERE game_id = ?")
    .get(params.id) as unknown as RematchRow | undefined;

  if (body.action === "decline") {
    if (!rematch) {
      return reply.code(409).send({ error: "no rematch request" });
    }
    if (rematch.status === "accepted") {
      return reply.code(409).send({ error: "rematch already accepted" });
    }
    if (rematch.status === "requested") {
      const now = new Date().toISOString();
      if (rematch.new_game_id) {
        db.prepare("UPDATE games SET closed_at = COALESCE(closed_at, ?) WHERE id = ?").run(
          now,
          rematch.new_game_id,
        );
      }
      db.prepare(
        `UPDATE rematch_requests
         SET status = 'declined', declined_by = ?, updated_at = ?
         WHERE game_id = ?`,
      ).run(pubkey, now, params.id);
      rematch = db
        .prepare("SELECT * FROM rematch_requests WHERE game_id = ?")
        .get(params.id) as unknown as RematchRow;

      // Cancelling your own request does not restrict the other player.
      if (rematch.requested_by !== pubkey) {
        const duration = body.durationMinutes === undefined ? 1440 : body.durationMinutes;
        if (duration === 0) {
          return { rematch: publicRematch(rematch) };
        }
        const restriction = setRestriction(pubkey, rematch.requested_by, duration);
        return { rematch: publicRematch(rematch), restriction: publicRestriction(restriction) };
      }
    }
    return { rematch: publicRematch(rematch) };
  }

  if (!rematch) {
    const restriction = activeRestriction(opposingPlayer(game, pubkey), pubkey);
    if (restriction) {
      return matchBlockedReply(reply, restriction);
    }

    if (!body.firstPlayer) {
      return reply.code(400).send({ error: "first player is required" });
    }
    if (body.firstPlayer !== game.player_a && body.firstPlayer !== game.player_b) {
      return reply.code(400).send({ error: "first player must be a participant" });
    }

    // Create the rematch game immediately so the other player can accept by
    // sending a move instead of pressing an explicit accept button.
    const now = new Date().toISOString();
    db.prepare("UPDATE games SET closed_at = COALESCE(closed_at, ?) WHERE id = ?").run(now, params.id);
    const secondPlayer = body.firstPlayer === game.player_a ? game.player_b : game.player_a;
    const { row: created } = await createOrReuseGame(
      body.firstPlayer,
      secondPlayer,
      pubkey,
      false,
    );
    const inserted = db.prepare(
      `INSERT INTO rematch_requests (game_id, requested_by, first_player, status, new_game_id, created_at, updated_at)
       VALUES (?, ?, ?, 'requested', ?, ?, ?)
       ON CONFLICT(game_id) DO NOTHING`,
    ).run(params.id, pubkey, body.firstPlayer, created.id, now, now);

    rematch = db
      .prepare("SELECT * FROM rematch_requests WHERE game_id = ?")
      .get(params.id) as unknown as RematchRow;

    if (Number(inserted.changes) > 0) {
      void notifyOtherParticipant(
        created,
        pubkey,
        "Your opponent wants a rematch. Open the game and make a move to accept, or decline it.",
        "rematch",
      );
    }

    return { rematch: publicRematch(rematch) };
  }

  if (rematch.status === "declined") {
    return reply.code(409).send({ error: "rematch declined", rematch: publicRematch(rematch) });
  }

  if (rematch.status === "accepted") {
    return { rematch: publicRematch(rematch) };
  }

  if (rematch.requested_by === pubkey) {
    return { rematch: publicRematch(rematch) };
  }

  // Both players want a rematch. The relay only knows which player should open
  // the new game, not why: the clients derive the loser from the encrypted
  // history and send that pubkey as firstPlayer.
  const now = new Date().toISOString();
  let newGameId = rematch.new_game_id;
  if (!newGameId) {
    // Compatibility with a request created before the game was started eagerly.
    db.prepare("UPDATE games SET closed_at = COALESCE(closed_at, ?) WHERE id = ?").run(now, params.id);
    const secondPlayer = rematch.first_player === game.player_a ? game.player_b : game.player_a;
    const { row: created } = await createOrReuseGame(
      rematch.first_player,
      secondPlayer,
      pubkey,
      false,
    );
    newGameId = created.id;
  }
  db.prepare(
    `UPDATE rematch_requests
     SET status = 'accepted', new_game_id = ?, updated_at = ?
     WHERE game_id = ?`,
  ).run(newGameId, now, params.id);

  rematch = db
    .prepare("SELECT * FROM rematch_requests WHERE game_id = ?")
    .get(params.id) as unknown as RematchRow;

  return { rematch: publicRematch(rematch) };
});

app.post("/api/games/:id/match", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "match", 60)) {
    return reply.code(429).send({ error: "too many match updates" });
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  const body = z
    .object({
      action: z.enum(["accept", "decline"]),
      durationMinutes: z.number().int().min(0).max(525_600).nullable().optional(),
    })
    .parse(request.body);

  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow | undefined;
  if (!game) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }

  let match = db
    .prepare("SELECT * FROM match_requests WHERE game_id = ?")
    .get(params.id) as unknown as MatchRequestRow | undefined;
  if (!match) {
    return reply.code(409).send({ error: "no match request" });
  }
  if (match.status === "accepted") {
    return { match: publicMatch(match) };
  }
  if (match.status === "declined") {
    return reply.code(409).send({ error: "match declined", match: publicMatch(match) });
  }

  const now = new Date().toISOString();

  if (body.action === "accept") {
    if (match.requested_by === pubkey) {
      return { match: publicMatch(match) };
    }
    db.prepare("UPDATE match_requests SET status = 'accepted', updated_at = ? WHERE game_id = ?").run(
      now,
      params.id,
    );
    match = db
      .prepare("SELECT * FROM match_requests WHERE game_id = ?")
      .get(params.id) as unknown as MatchRequestRow;
    return { match: publicMatch(match) };
  }

  db.prepare("UPDATE games SET closed_at = COALESCE(closed_at, ?) WHERE id = ?").run(now, params.id);
  db.prepare(
    `UPDATE match_requests
     SET status = 'declined', declined_by = ?, updated_at = ?
     WHERE game_id = ?`,
  ).run(pubkey, now, params.id);
  match = db
    .prepare("SELECT * FROM match_requests WHERE game_id = ?")
    .get(params.id) as unknown as MatchRequestRow;

  // Cancelling your own invitation does not restrict the other player.
  if (match.requested_by !== pubkey) {
    const duration = body.durationMinutes === undefined ? 1440 : body.durationMinutes;
    if (duration === 0) {
      return { match: publicMatch(match) };
    }
    const restriction = setRestriction(pubkey, match.requested_by, duration);
    return { match: publicMatch(match), restriction: publicRestriction(restriction) };
  }

  return { match: publicMatch(match) };
});

app.get("/api/restrictions", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const rows = db
    .prepare(
      `SELECT * FROM match_restrictions
       WHERE (blocker = ? OR blocked = ?)
         AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY updated_at DESC`,
    )
    .all(pubkey, pubkey, new Date().toISOString()) as unknown as MatchRestrictionRow[];

  return { restrictions: rows.map(publicRestriction) };
});

app.post("/api/restrictions", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "restriction", 60)) {
    return reply.code(429).send({ error: "too many restriction updates" });
  }

  const body = z
    .object({
      peerPubkey: z.string().min(1).max(500),
      durationMinutes: z.number().int().min(0).max(525_600).nullable().optional(),
    })
    .parse(request.body);
  if (body.peerPubkey === pubkey) {
    return reply.code(400).send({ error: "cannot block yourself" });
  }
  if (!parsePubkey(body.peerPubkey)) {
    return reply.code(400).send({ error: "invalid peer public key" });
  }

  const restriction = setRestriction(pubkey, body.peerPubkey, body.durationMinutes ?? null);
  return reply.code(201).send({ restriction: publicRestriction(restriction) });
});

app.delete("/api/restrictions", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }

  const body = z.object({ peerPubkey: z.string().min(1).max(500) }).parse(request.body);
  const result = db
    .prepare("DELETE FROM match_restrictions WHERE blocker = ? AND blocked = ?")
    .run(pubkey, body.peerPubkey);

  return { removed: Number(result.changes) > 0 };
});

app.post("/api/games/:id/profile", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "profile", 120)) {
    return reply.code(429).send({ error: "too many profile updates" });
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  const profile = profileSchema.parse(request.body);

  if (profile.gameId !== params.id) {
    return reply.code(400).send({ error: "game id mismatch" });
  }
  if (profile.actorPubkey !== pubkey) {
    return reply.code(403).send({ error: "actor does not match session" });
  }

  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow | undefined;
  if (!game) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }

  const actorJwk = parsePubkey(profile.actorPubkey);
  if (!actorJwk) {
    return reply.code(400).send({ error: "invalid actor public key" });
  }

  const payload = {
    gameId: profile.gameId,
    actorPubkey: profile.actorPubkey,
    ciphertext: profile.ciphertext,
    iv: profile.iv,
  };
  if (!(await verifyText(actorJwk, canonicalJson(payload), profile.signature))) {
    return reply.code(400).send({ error: "invalid profile signature" });
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO game_profiles (game_id, actor_pubkey, ciphertext, iv, signature, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(game_id, actor_pubkey)
     DO UPDATE SET ciphertext = excluded.ciphertext,
                   iv = excluded.iv,
                   signature = excluded.signature,
                   updated_at = excluded.updated_at`,
  ).run(
    params.id,
    profile.actorPubkey,
    profile.ciphertext,
    profile.iv,
    profile.signature,
    now,
  );

  const row = db
    .prepare("SELECT * FROM game_profiles WHERE game_id = ? AND actor_pubkey = ?")
    .get(params.id, profile.actorPubkey) as unknown as ProfileRow;

  return { profile: publicProfile(row) };
});

app.post("/api/games/:id/moves", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "move", 300)) {
    return reply.code(429).send({ error: "too many moves" });
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  const envelope = envelopeSchema.parse(request.body);

  if (envelope.gameId !== params.id) {
    return reply.code(400).send({ error: "game id mismatch" });
  }
  if (envelope.actorPubkey !== pubkey) {
    return reply.code(403).send({ error: "actor does not match session" });
  }

  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(params.id) as unknown as GameRow | undefined;
  if (!game) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }
  if (game.closed_at) {
    return reply.code(409).send({ error: "game is closed", game: gameMeta(game) });
  }

  if (envelope.seq !== game.last_seq + 1) {
    return reply.code(409).send({ error: "stale sequence", game: gameMeta(game) });
  }
  if (envelope.prevHash !== game.last_hash) {
    return reply.code(409).send({ error: "stale hash", game: gameMeta(game) });
  }

  const actorJwk = parsePubkey(envelope.actorPubkey);
  if (!actorJwk || !(await verifyEnvelope(envelope, actorJwk))) {
    return reply.code(400).send({ error: "invalid envelope signature" });
  }

  const hash = await hashEnvelope(envelope);
  const now = new Date().toISOString();
  let bothMoved = game.both_moved === 1;

  db.exec("BEGIN IMMEDIATE");
  try {
    const current = db
      .prepare("SELECT last_seq, last_hash FROM games WHERE id = ?")
      .get(params.id) as unknown as { last_seq: number; last_hash: string };

    if (current.last_seq !== game.last_seq || current.last_hash !== game.last_hash) {
      db.exec("ROLLBACK");
      return reply.code(409).send({ error: "concurrent move rejected" });
    }

    db.prepare(
      `INSERT INTO moves (game_id, seq, actor_pubkey, ciphertext, iv, prev_hash, signature, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      params.id,
      envelope.seq,
      envelope.actorPubkey,
      envelope.ciphertext,
      envelope.iv,
      envelope.prevHash,
      envelope.signature,
      now,
    );

    // The first move by the other side makes the game two-sided. That event
    // frees one outstanding invite slot for the creator, with no counter stored.
    bothMoved =
      game.both_moved === 1 ||
      (game.last_actor !== null && game.last_actor !== envelope.actorPubkey);

    db.prepare(
      `UPDATE games
       SET last_seq = ?, last_hash = ?, updated_at = ?, last_actor = ?, both_moved = ?
       WHERE id = ?`,
    ).run(
      envelope.seq,
      hash,
      now,
      envelope.actorPubkey,
      bothMoved ? 1 : 0,
      params.id,
    );

    // Keep the newest two snapshots; the move log itself lives on clients.
    db.prepare("DELETE FROM moves WHERE game_id = ? AND seq < ?").run(
      params.id,
      Math.max(1, envelope.seq - 1),
    );

    // A move from the player who did not request the rematch accepts it.
    const pendingRematch = db
      .prepare("SELECT * FROM rematch_requests WHERE new_game_id = ? AND status = 'requested'")
      .get(params.id) as unknown as RematchRow | undefined;
    if (pendingRematch && pendingRematch.requested_by !== pubkey) {
      db.prepare(
        "UPDATE rematch_requests SET status = 'accepted', updated_at = ? WHERE game_id = ?",
      ).run(now, pendingRematch.game_id);
    }

    // The same move also accepts a fresh match invitation.
    const pendingMatch = db
      .prepare("SELECT * FROM match_requests WHERE game_id = ? AND status = 'requested'")
      .get(params.id) as unknown as MatchRequestRow | undefined;
    if (pendingMatch && pendingMatch.requested_by !== pubkey) {
      db.prepare(
        "UPDATE match_requests SET status = 'accepted', updated_at = ? WHERE game_id = ?",
      ).run(now, params.id);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  void notifyOtherParticipant(game, pubkey);

  return {
    lastSeq: envelope.seq,
    lastHash: hash,
    pairToken: mintPairToken(
      pairTokenSecret,
      game.player_a,
      game.player_b,
      PAIR_TOKEN_TTL,
    ),
  };
});

const webDist = resolve(process.env.WEB_DIST ?? "../../apps/web/dist");
if (existsSync(webDist)) {
  await app.register(staticPlugin, { root: webDist, prefix: "/" });
  app.setNotFoundHandler((request, reply) => {
    if (request.method === "GET" && !request.url.startsWith("/api/")) {
      return reply.sendFile("index.html");
    }
    return reply.code(404).send({ error: "not found" });
  });
}

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
await app.listen({ port, host });
app.log.info(`Tetractoe relay listening on http://${host}:${port}`);
