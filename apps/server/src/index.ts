import Fastify, { type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import staticPlugin from "@fastify/static";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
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
  type MoveEnvelope,
} from "@tetractoe/crypto";
import { applyAlertPolicy, classifyCreation, shouldRejectCreation } from "./admission.js";
import { AlertController } from "./alert.js";
import { base64UrlByteLength, excessToEvict, isPrivateAddress } from "./net.js";
import {
  EventHub,
  formatHeartbeat,
  formatRetry,
  DEFAULT_MAX_CONNECTIONS,
  DEFAULT_RETRY_MS,
  type GameEventKind,
} from "./events.js";
import { mintPairToken, verifyPairToken } from "./pairToken.js";
import { createChallengeStore } from "./pow.js";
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
  type PushConfigRow,
  type PushSubscriptionRow,
  type RematchRow,
} from "./db.js";

/**
 * Only trust proxy headers from explicit addresses or CIDRs. `TRUST_PROXY=true`
 * is supported for controlled deployments, but `false` or an unset value keeps
 * Fastify's default and ignores X-Forwarded-For entirely.
 */
function parseTrustProxy(value: string | undefined): true | string[] | undefined {
  const raw = value?.trim();
  if (!raw) {
    return undefined;
  }
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return undefined;
  }
  const addresses = raw
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  return addresses.length > 0 ? addresses : undefined;
}

const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
const app = Fastify({
  logger: true,
  ...(trustProxy !== undefined ? { trustProxy } : {}),
});
await app.register(cookie);
app.log.info(
  { trustProxy: trustProxy ?? "disabled" },
  "Trusted proxy configuration",
);

const SESSION_COOKIE = "tl_session";
const SESSION_TTL = 1000 * 60 * 60 * 24 * 30;
const NONCE_TTL = 1000 * 60 * 5;
const NUDGE_AFTER_MS = 1000 * 60 * 60 * 6;
const EVENT_HEARTBEAT_MS = 1000 * 30;
const SSE_STATS_INTERVAL_MS = 1000 * 60;

// Nudges are on-demand only. The relay keeps no reminder schedule or
// preference, just a small in-memory set to prevent duplicate nudges for the
// same turn while the process is running. The map is FIFO-capped so a long
// uptime cannot grow it without bound.
const NUDGED_TURNS_CAP = 10_000;
const nudgedTurns = new Map<string, true>();

function rememberNudgedTurn(key: string): void {
  nudgedTurns.set(key, true);
  while (nudgedTurns.size > NUDGED_TURNS_CAP) {
    const oldest = nudgedTurns.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    nudgedTurns.delete(oldest);
  }
}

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
const MAX_INVITE_TTL_MS = envDuration(
  "MAX_INVITE_TTL_MS",
  1000 * 60 * 60 * 24 * 90,
);
const INVITE_SLOTS = envInteger("INVITE_SLOTS", 3, 0);
const POW_CHALLENGE_TTL = envDuration("POW_CHALLENGE_TTL", 1000 * 60 * 5);
const MAX_PENDING_ONE_SIDED = envInteger("MAX_PENDING_ONE_SIDED", 10_000, 0);
const MAX_OPEN_GAMES = envInteger("MAX_OPEN_GAMES", 50_000, 0);
// The soft cap above sheds only new-pair invitations. The hard cap bounds the
// retained-pair carve-out; rematches and flowing pairs keep working until here.
const MAX_OPEN_GAMES_HARD = envInteger(
  "MAX_OPEN_GAMES_HARD",
  MAX_OPEN_GAMES * 2,
  0,
);
const MAX_SSE_CONNECTIONS = envInteger(
  "MAX_SSE_CONNECTIONS",
  DEFAULT_MAX_CONNECTIONS,
  1,
);
// Per-identity storage caps. Multiple devices keep working; unbounded row
// creation from one identity does not.
const SESSIONS_PER_PUBKEY = envInteger("SESSIONS_PER_PUBKEY", 5, 1);
const PUSH_SUBSCRIPTIONS_PER_PUBKEY = envInteger(
  "PUSH_SUBSCRIPTIONS_PER_PUBKEY",
  10,
  1,
);
// The web client starts its own retry backoff at 60 seconds. A matching header
// keeps other clients and proxies aligned without exposing a second knob.
const SSE_RETRY_AFTER_SECONDS = 60;

// Live update streams are metadata-only hints. The client still pulls the
// encrypted snapshot over the normal API, so the relay stays blind. The cap
// sheds new streams instead of dropping established ones; clients then back
// off and poll more slowly.
const eventHub = new EventHub({ maxConnections: MAX_SSE_CONNECTIONS });
let lastSseCapacityWarning = 0;
app.log.info(
  {
    maxSseConnections: MAX_SSE_CONNECTIONS,
    sseRetryAfterSeconds: SSE_RETRY_AFTER_SECONDS,
  },
  "SSE overload limits",
);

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

// Adaptive alert level. The override file lives beside the database by default;
// the relay polls it on the 60-second sweep tick.
const ALERT_LEVEL_FILE =
  process.env.ALERT_LEVEL_FILE?.trim() ||
  resolve(dirname(resolve(process.env.DB_PATH ?? "data/tetractoe.db")), "alert-level");
const alert = new AlertController({
  thresholds: {
    maxOpenGames: MAX_OPEN_GAMES,
    maxOpenGamesHard: MAX_OPEN_GAMES_HARD,
    maxPendingOneSided: MAX_PENDING_ONE_SIDED,
    maxSseConnections: MAX_SSE_CONNECTIONS,
    sessionGrowthPerMinute: envInteger("ALERT_SESSION_GROWTH_PER_MINUTE", 2000, 1),
    sessionGrowthTicks: envInteger("ALERT_SESSION_GROWTH_TICKS", 5, 1),
    distinctAuthPubkeysPerIp: envInteger("ALERT_AUTH_PUBKEYS_PER_IP", 50, 1),
    authRateLimitPerMinute: envInteger("AUTH_RATE_LIMIT_PER_MINUTE", 120, 1),
    downgradeTicks: envInteger("ALERT_DOWNGRADE_TICKS", 10, 1),
  },
  filePath: ALERT_LEVEL_FILE,
  log: app.log,
});

// One address authenticating many distinct identities is the Sybil signature.
// The map is cleared on every sweep tick so it cannot grow across ticks.
const authIdentitiesByIp = new Map<string, Set<string>>();
const AUTH_IDENTITY_SET_CAP = 10_000;

function noteAuthIdentity(ip: string, pubkey: string): void {
  let identities = authIdentitiesByIp.get(ip);
  if (!identities) {
    identities = new Set();
    authIdentitiesByIp.set(ip, identities);
  }
  if (identities.size < AUTH_IDENTITY_SET_CAP) {
    identities.add(pubkey);
  }
}

function takeAuthIdentityPressure(): number {
  let maximum = 0;
  for (const identities of authIdentitiesByIp.values()) {
    maximum = Math.max(maximum, identities.size);
  }
  authIdentitiesByIp.clear();
  return maximum;
}

function sessionCount(): number {
  const row = db.prepare("SELECT COUNT(*) AS count FROM sessions").get() as unknown as {
    count: number;
  };
  return row.count;
}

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

function gameRowById(id: string): GameRow | undefined {
  return db.prepare("SELECT * FROM games WHERE id = ?").get(id) as unknown as GameRow | undefined;
}

/** The player whose turn it is, derived from the last accepted move. */
function turnOwner(game: GameRow): string {
  if (game.last_seq === 0) {
    return game.player_a;
  }
  return game.last_actor === game.player_a ? game.player_b : game.player_a;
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
  invite: { pk: string; exp: number; sig: string; kem?: string } | undefined,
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
  if (invite.exp > Date.now() + MAX_INVITE_TTL_MS) {
    return false;
  }
  const publicJwk = parsePubkey(invite.pk);
  if (!publicJwk) {
    return false;
  }
  // Newer invites sign the optional KEM public key too; older invites omit it.
  const signed = invite.kem
    ? canonicalJson({ pk: invite.pk, exp: invite.exp, kem: invite.kem })
    : canonicalJson({ pk: invite.pk, exp: invite.exp });
  if (!(await verifyText(publicJwk, signed, invite.sig))) {
    return false;
  }
  return true;
}

function capacityReachedFor(decision: { chargeInvite: boolean; requiresPow: boolean }): boolean {
  // Alert levels 4-5 shed creations even when the static caps are not full.
  if (alert.creationBlocked(decision)) {
    return true;
  }
  return shouldRejectCreation(
    decision,
    { openGames: openGameCount(), pendingOneSided: pendingOneSidedCount() },
    {
      openGames: MAX_OPEN_GAMES,
      openGamesHard: MAX_OPEN_GAMES_HARD,
      pendingOneSided: MAX_PENDING_ONE_SIDED,
    },
  );
}

/** Creation difficulties with the current alert level's extra work applied. */
function creationPowDifficulties() {
  return {
    cold: POW_DIFFICULTIES.cold + alert.difficultyOffset("cold"),
    established: POW_DIFFICULTIES.established + alert.difficultyOffset("established"),
    stale: POW_DIFFICULTIES.stale + alert.difficultyOffset("stale"),
  };
}

const AUTH_POW_DIFFICULTY = 3;

/** Mints a 428 challenge reply for an endpoint that needs preparation work. */
function powChallengeReply(
  reply: { code: (status: number) => { send: (body: unknown) => void } },
  actor: string,
  difficulty: number,
  message: string,
) {
  const challenge = powChallenges.mint(actor, actor, difficulty);
  return reply.code(428).send({
    error: message,
    challenge: challenge.challenge,
    difficulty: challenge.difficulty,
    expiresAt: challenge.expiresAt,
  });
}

/** Thrown when a creation would push the relay past its open-game capacity. */
class CapacityReachedError extends Error {
  constructor() {
    super("game capacity reached");
    this.name = "CapacityReachedError";
  }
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

/** Cheap in-memory pruning, safe to run often. */
function sweepInMemoryCaches(): void {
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
}

// Expiring nonces, rate buckets, and sessions are cheap to prune and bound the
// process's memory between the heavier hourly database purges. The same tick
// samples pressure signals and polls the manual alert-level file.
function sampleAlert(): void {
  alert.tick({
    openGames: openGameCount(),
    pendingOneSided: pendingOneSidedCount(),
    sseConnections: eventHub.total(),
    sessionCount: sessionCount(),
    maxDistinctAuthPubkeysPerIp: takeAuthIdentityPressure(),
  });
}

sampleAlert();
const sweepTimer = setInterval(() => {
  sweepInMemoryCaches();
  sampleAlert();
}, 60 * 1000);
sweepTimer.unref();

const cleanupTimer = setInterval(() => {
  sweepInMemoryCaches();
  purgeClosedGames();
  purgeOneSidedGames();
  purgeExpiredRestrictions();
  pruneMoveHistory();
}, 60 * 60 * 1000);
cleanupTimer.unref();

/**
 * Signature suites the relay accepts. The wire identity is still the compact
 * signing JWK string; this maps its shape to a suite so a future ML-DSA key
 * only needs another entry here plus a signature-size cap bump.
 */
const ACCEPTED_SIG_SUITES = new Set(["es256p-v1"]);

function sigSuiteForJwk(jwk: JsonWebKey): "es256p-v1" | null {
  if (jwk.kty === "EC" && jwk.crv === "P-256" && jwk.x && jwk.y) {
    return "es256p-v1";
  }
  return null;
}

function parsePubkey(value: string): JsonWebKey | null {
  try {
    const jwk = JSON.parse(value) as JsonWebKey;
    const suite = sigSuiteForJwk(jwk);
    if (!suite || !ACCEPTED_SIG_SUITES.has(suite)) {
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

async function notifyOtherParticipant(
  game: GameRow,
  actorPubkey: string,
  body = "Open the game to see the latest move or result.",
  kind?: "nudge",
): Promise<void> {
  const otherPubkey = game.player_a === actorPubkey ? game.player_b : game.player_a;
  if (!otherPubkey || otherPubkey === actorPubkey) {
    return;
  }

  const subscriptions = db
    .prepare("SELECT * FROM push_subscriptions WHERE pubkey = ?")
    .all(otherPubkey) as unknown as PushSubscriptionRow[];
  if (subscriptions.length === 0) {
    return;
  }

  const payload = JSON.stringify({
    title: "Tetractoe",
    body,
    gameId: game.id,
    tag: `game-${game.id}`,
    ...(kind === "nudge" ? { kind } : {}),
  });

  await Promise.allSettled(
    subscriptions.map(async (subscription) => {
      try {
        await sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          payload,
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
}

/**
 * Tell both participants' open streams that a game changed. The payload is
 * metadata the relay already returns from the normal API; no ciphertext or
 * decrypted state travels over the stream.
 */
function emitGameHint(game: GameRow, kind: GameEventKind): void {
  eventHub.emit([game.player_a, game.player_b], {
    kind,
    gameId: game.id,
    lastSeq: game.last_seq,
    updatedAt: game.updated_at,
    closedAt: game.closed_at ?? null,
  });
}

const eventHeartbeat = setInterval(() => {
  eventHub.heartbeat((token, pubkey) => {
    const session = db
      .prepare("SELECT pubkey FROM sessions WHERE token = ? AND expires > ?")
      .get(token, Date.now()) as unknown as { pubkey: string } | undefined;
    return session?.pubkey === pubkey;
  });
}, EVENT_HEARTBEAT_MS);
eventHeartbeat.unref();

// A periodic line in the relay log is enough to tune the cap from observed
// headroom. It never runs when no streams are open.
const sseStats = setInterval(() => {
  const sseConnections = eventHub.total();
  if (sseConnections === 0) {
    return;
  }
  const memory = process.memoryUsage();
  const fields = {
    sseConnections,
    maxSseConnections: MAX_SSE_CONNECTIONS,
    rssMb: Math.round(memory.rss / (1024 * 1024)),
    heapUsedMb: Math.round(memory.heapUsed / (1024 * 1024)),
  };
  if (sseConnections >= Math.ceil(MAX_SSE_CONNECTIONS * 0.8)) {
    app.log.warn(fields, "SSE connections are near the configured cap");
  } else {
    app.log.info(fields, "SSE connections");
  }
}, SSE_STATS_INTERVAL_MS);
sseStats.unref();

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

const powProofSchema = z.object({
  challenge: z.string().min(1).max(200),
  nonce: z.string().min(1).max(100),
});

const pushEndpointSchema = z
  .url()
  .max(1000)
  .refine((value) => value.startsWith("https://"), "push endpoint must be HTTPS");

const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({
    p256dh: z.string().min(1).max(500),
    auth: z.string().min(1).max(500),
  }),
  pow: powProofSchema.optional(),
});

function validPushKeys(keys: { p256dh: string; auth: string }): boolean {
  return base64UrlByteLength(keys.p256dh) === 65 && base64UrlByteLength(keys.auth) === 16;
}

/**
 * Rejects push endpoints that point at the relay's own network. Hostnames are
 * resolved here; an unresolvable name is allowed because web-push fails closed
 * at send time. The DNS-rebinding residual is documented in DEPLOYMENT.md.
 */
async function pushEndpointProblem(endpoint: string): Promise<string | null> {
  let hostname: string;
  try {
    hostname = new URL(endpoint).hostname;
  } catch {
    return "invalid push endpoint";
  }
  const bare = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  if (isPrivateAddress(bare)) {
    return "push endpoint is not allowed";
  }
  if (isIP(bare) !== 0) {
    return null;
  }
  try {
    const addresses = await lookup(bare, { all: true });
    if (addresses.some(({ address }) => isPrivateAddress(address))) {
      return "push endpoint is not allowed";
    }
  } catch {
    // Unresolvable right now; a later send fails closed.
  }
  return null;
}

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
  if (error instanceof CapacityReachedError) {
    return reply.code(503).send({
      error: "The game service is busy right now. Try again later.",
    });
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
  if (!rateLimit(request, "auth", alert.authRateLimit())) {
    return reply.code(429).send({ error: "too many auth attempts" });
  }
  const body = z
    .object({
      pubkey: z.string().min(1).max(500),
      pow: powProofSchema.optional(),
    })
    .parse(request.body);
  if (!parsePubkey(body.pubkey)) {
    return reply.code(400).send({ error: "invalid public key" });
  }

  noteAuthIdentity(request.ip, body.pubkey);

  // At level 3+, minting a session costs work. The client solves the challenge
  // and retries transparently.
  if (alert.authPowRequired()) {
    const verified =
      body.pow &&
      powChallenges.consume(
        body.pow.challenge,
        body.pubkey,
        body.pubkey,
        AUTH_POW_DIFFICULTY,
        body.pow.nonce,
      );
    if (!verified) {
      return powChallengeReply(
        reply,
        body.pubkey,
        AUTH_POW_DIFFICULTY,
        "Connecting takes a moment. Retrying automatically.",
      );
    }
  }

  const nonce = randomBase64(32);
  nonces.set(nonce, { pubkey: body.pubkey, expires: Date.now() + NONCE_TTL });
  return { nonce };
});

app.post("/api/auth/session", async (request, reply) => {
  if (!rateLimit(request, "session", alert.authRateLimit())) {
    return reply.code(429).send({ error: "too many auth attempts" });
  }
  const body = z
    .object({
      pubkey: z.string().min(1).max(500),
      nonce: z.string().min(1).max(200),
      signature: z.string().min(1).max(500),
    })
    .parse(request.body);

  noteAuthIdentity(request.ip, body.pubkey);

  const record = nonces.get(body.nonce);
  if (!record || record.pubkey !== body.pubkey || record.expires < Date.now()) {
    return reply.code(400).send({ error: "invalid or expired nonce" });
  }

  const publicJwk = parsePubkey(body.pubkey);
  if (!publicJwk || !(await verifyText(publicJwk, body.nonce, body.signature))) {
    return reply.code(400).send({ error: "invalid signature" });
  }

  nonces.delete(body.nonce);

  // Cap sessions per identity, evicting the soonest to expire. Multiple devices
  // keep working; the table can no longer grow without bound per identity.
  const current = db
    .prepare("SELECT COUNT(*) AS count FROM sessions WHERE pubkey = ?")
    .get(body.pubkey) as unknown as { count: number };
  const excess = excessToEvict(current.count, SESSIONS_PER_PUBKEY);
  if (excess > 0) {
    db.prepare(
      `DELETE FROM sessions WHERE token IN (
         SELECT token FROM sessions WHERE pubkey = ? ORDER BY expires ASC LIMIT ?
       )`,
    ).run(body.pubkey, excess);
  }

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

/**
 * Live update stream. Authenticated by the session cookie; the response is
 * hijacked so the connection can stay open beyond Fastify's normal lifecycle.
 * Streams only carry metadata hints, and they are capped per identity because
 * multiple devices may share one identity.
 */
app.get("/api/events", async (request, reply) => {
  const pubkey = authPubkey(request);
  const token = request.cookies[SESSION_COOKIE];
  if (!pubkey || !token) {
    return reply.code(401).send({ error: "unauthorized" });
  }

  if (eventHub.atCapacity()) {
    const now = Date.now();
    if (now - lastSseCapacityWarning >= 60_000) {
      lastSseCapacityWarning = now;
      app.log.warn(
        {
          sseConnections: eventHub.total(),
          maxSseConnections: MAX_SSE_CONNECTIONS,
          rssBytes: process.memoryUsage().rss,
        },
        "SSE connection cap reached; new streams will poll",
      );
    }
    return reply
      .header("retry-after", String(SSE_RETRY_AFTER_SECONDS))
      .code(503)
      .send({ error: "live updates are temporarily unavailable" });
  }

  const connection = eventHub.add(
    pubkey,
    token,
    (chunk) => reply.raw.write(chunk),
    () => reply.raw.end(),
  );
  if (!connection) {
    return reply.code(429).send({ error: "too many open streams" });
  }

  reply.hijack();
  reply.raw.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  reply.raw.write(formatRetry(DEFAULT_RETRY_MS));
  reply.raw.write(formatHeartbeat());

  const cleanup = () => {
    eventHub.remove(connection);
  };
  reply.raw.on("close", cleanup);
  reply.raw.on("error", cleanup);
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

  // Level 3+ requires work before registering a subscription, which also caps
  // the outbound-request fan-out an identity can create.
  if (alert.authPowRequired()) {
    const verified =
      subscription.pow &&
      powChallenges.consume(
        subscription.pow.challenge,
        pubkey,
        pubkey,
        AUTH_POW_DIFFICULTY,
        subscription.pow.nonce,
      );
    if (!verified) {
      return powChallengeReply(
        reply,
        pubkey,
        AUTH_POW_DIFFICULTY,
        "Connecting takes a moment. Retrying automatically.",
      );
    }
  }

  if (!validPushKeys(subscription.keys)) {
    return reply.code(400).send({ error: "invalid push subscription" });
  }
  const endpointProblem = await pushEndpointProblem(subscription.endpoint);
  if (endpointProblem) {
    return reply.code(400).send({ error: endpointProblem });
  }

  const now = new Date().toISOString();

  // The endpoint is the primary key, so updating an existing subscription adds
  // no row. Otherwise evict the least recently updated subscription.
  const existing = db
    .prepare("SELECT 1 FROM push_subscriptions WHERE endpoint = ? AND pubkey = ?")
    .get(subscription.endpoint, pubkey);
  const countRow = db
    .prepare("SELECT COUNT(*) AS count FROM push_subscriptions WHERE pubkey = ?")
    .get(pubkey) as unknown as { count: number };
  const excess = excessToEvict(
    countRow.count,
    PUSH_SUBSCRIPTIONS_PER_PUBKEY,
    existing ? 0 : 1,
  );
  if (excess > 0) {
    db.prepare(
      `DELETE FROM push_subscriptions WHERE endpoint IN (
         SELECT endpoint FROM push_subscriptions WHERE pubkey = ?
         ORDER BY updated_at ASC LIMIT ?
       )`,
    ).run(pubkey, excess);
  }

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

interface GameCreation {
  row: GameRow;
  existing: boolean;
}

/**
 * Creates a game between the pair, or returns the pair's existing open game.
 * Capacity is decided inside the write transaction, after the reuse check and
 * before the insert, so concurrent creations cannot race past the cap.
 *
 * `supersedeGameId` closes an older game in the same transaction. Rematches use
 * it so the reuse lookup cannot return the game being replaced, and so a
 * capacity rejection leaves the old game open instead of closing it with no
 * replacement.
 */
interface PreparedFirstMove {
  gameId: string;
  gameSalt: string;
  genesis: string;
  hash: string;
  envelope: MoveEnvelope;
}

async function createOrReuseGame(
  playerA: string,
  playerB: string,
  createdBy: string,
  decision: { chargeInvite: boolean; requiresPow: boolean },
  supersedeGameId?: string,
  keyShare?: string,
  firstMove?: PreparedFirstMove,
): Promise<GameCreation> {
  const gameSalt = firstMove?.gameSalt ?? randomBase64(32);
  const gameId = firstMove?.gameId ?? randomUUID();
  const genesis = firstMove?.genesis ?? (await genesisHash(gameId));
  const now = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db
      .prepare(
        `SELECT * FROM games
         WHERE closed_at IS NULL
           AND (? IS NULL OR id != ?)
           AND ((player_a = ? AND player_b = ?) OR (player_a = ? AND player_b = ?))
         ORDER BY updated_at DESC, created_at DESC
         LIMIT 1`,
      )
      .get(
        supersedeGameId ?? null,
        supersedeGameId ?? null,
        playerA,
        playerB,
        playerB,
        playerA,
      ) as unknown as GameRow | undefined;

    if (existing) {
      if (supersedeGameId) {
        db.prepare("UPDATE games SET closed_at = COALESCE(closed_at, ?) WHERE id = ?").run(
          now,
          supersedeGameId,
        );
      }
      db.exec("COMMIT");
      return { row: existing, existing: true };
    }

    if (capacityReachedFor(decision)) {
      throw new CapacityReachedError();
    }

    if (firstMove) {
      db.prepare(
        `INSERT INTO games (
           id, player_a, player_b, game_salt, genesis_hash,
           created_at, updated_at, last_seq, last_hash,
           last_actor, both_moved, created_by, invite_charged, key_share
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?, ?)`,
      ).run(
        gameId,
        playerA,
        playerB,
        gameSalt,
        genesis,
        now,
        now,
        firstMove.hash,
        createdBy,
        createdBy,
        decision.chargeInvite ? 1 : 0,
        keyShare ?? null,
      );
      db.prepare(
        `INSERT INTO moves (game_id, seq, actor_pubkey, ciphertext, iv, prev_hash, signature, created_at)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
      ).run(
        gameId,
        firstMove.envelope.actorPubkey,
        firstMove.envelope.ciphertext,
        firstMove.envelope.iv,
        firstMove.envelope.prevHash,
        firstMove.envelope.signature,
        now,
      );
    } else {
      db.prepare(
        `INSERT INTO games (
           id, player_a, player_b, game_salt, genesis_hash,
           created_at, updated_at, last_seq, last_hash,
           last_actor, both_moved, created_by, invite_charged, key_share
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, 0, ?, ?, ?)`,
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
        decision.chargeInvite ? 1 : 0,
        keyShare ?? null,
      );
    }

    if (supersedeGameId) {
      db.prepare("UPDATE games SET closed_at = COALESCE(closed_at, ?) WHERE id = ?").run(
        now,
        supersedeGameId,
      );
    }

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
  // Opaque ML-KEM-768 public key. The relay only checks size and signature.
  kem: z.string().min(1).max(2000).optional(),
});

const createGameSchema = z.object({
  peerPubkey: z.string().min(1).max(500),
  firstPlayer: z.string().min(1).max(500).optional(),
  invite: inviteProofSchema.optional(),
  pairToken: z.string().min(1).max(2000).optional(),
  // Opaque per-game KEM metadata. The relay stores and returns it verbatim.
  keyShare: z.string().min(1).max(4096).optional(),
  // When present, the game is created together with its opening handoff.
  gameId: z.string().min(1).max(100).optional(),
  gameSalt: z.string().min(1).max(200).optional(),
  envelope: envelopeSchema.optional(),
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

  let firstMove: PreparedFirstMove | undefined;
  if (body.gameId || body.gameSalt || body.envelope) {
    if (!body.gameId || !body.gameSalt || !body.envelope) {
      return reply.code(400).send({ error: "incomplete opening move" });
    }
    if (body.firstPlayer !== undefined && body.firstPlayer !== pubkey) {
      return reply
        .code(400)
        .send({ error: "the opening player must make the first move" });
    }
    if (gameRowById(body.gameId)) {
      return reply.code(409).send({ error: "game already exists" });
    }

    const envelope = body.envelope;
    if (envelope.gameId !== body.gameId) {
      return reply.code(400).send({ error: "game id mismatch" });
    }
    if (envelope.actorPubkey !== pubkey) {
      return reply.code(403).send({ error: "actor does not match session" });
    }
    if (envelope.seq !== 1) {
      return reply.code(400).send({ error: "the opening move must be the first move" });
    }

    const genesis = await genesisHash(body.gameId);
    if (envelope.prevHash !== genesis) {
      return reply.code(409).send({ error: "stale hash" });
    }
    const actorJwk = parsePubkey(envelope.actorPubkey);
    if (!actorJwk || !(await verifyEnvelope(envelope, actorJwk))) {
      return reply.code(400).send({ error: "invalid envelope signature" });
    }

    firstMove = {
      gameId: body.gameId,
      gameSalt: body.gameSalt,
      genesis,
      hash: await hashEnvelope(envelope),
      envelope,
    };
  }

  const pairToken = verifyPairToken(
    pairTokenSecret,
    body.pairToken,
    pubkey,
    body.peerPubkey,
  );
  const inviteValid = await verifyInviteProof(body.invite, body.peerPubkey);

  const retained = retainedPair(playerA, playerB);
  const retainedChoice = retained && !pairToken.valid;
  const difficulties = creationPowDifficulties();
  const decision = applyAlertPolicy(
    classifyCreation(
      {
        blocked: false,
        openGameExists: false,
        pairTokenFresh: pairToken.valid && pairToken.fresh,
        pairTokenStale: pairToken.valid && !pairToken.fresh,
        retainedPair: retained,
        inviteValid,
        actorEstablished: establishedPlayer(pubkey),
        peerEstablished: establishedPlayer(body.peerPubkey),
      },
      difficulties,
    ),
    { retainedPair: retainedChoice },
    difficulties,
    alert.level(),
  );

  if (!decision.allowed) {
    return reply.code(403).send({
      error: "You need an invite from this player to start a game.",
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
    decision,
    undefined,
    body.keyShare,
    firstMove,
  );

  let match: ReturnType<typeof publicMatch> | null = null;
  if (!existing) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO match_requests (game_id, requested_by, status, created_at, updated_at)
       VALUES (?, ?, 'requested', ?, ?)
       ON CONFLICT(game_id) DO NOTHING`,
    ).run(row.id, pubkey, now, now);

    const matchRow = db
      .prepare("SELECT * FROM match_requests WHERE game_id = ?")
      .get(row.id) as unknown as MatchRequestRow | undefined;
    match = matchRow ? publicMatch(matchRow) : null;

    void notifyOtherParticipant(
      row,
      pubkey,
      "You have a new match invitation. Open the game to accept by playing or decline it.",
    );
    emitGameHint(row, "offers");
  }

  return reply.code(existing ? 200 : 201).send({ game: gameMeta(row), match, existing });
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
  const retained = retainedPair(pubkey, body.peerPubkey);
  const retainedChoice = retained && !pairToken.valid;
  const difficulties = creationPowDifficulties();
  const decision = applyAlertPolicy(
    classifyCreation(
      {
        blocked: false,
        openGameExists: Boolean(openGame),
        pairTokenFresh: pairToken.valid && pairToken.fresh,
        pairTokenStale: pairToken.valid && !pairToken.fresh,
        retainedPair: retained,
        inviteValid,
        actorEstablished: establishedPlayer(pubkey),
        peerEstablished: establishedPlayer(body.peerPubkey),
      },
      difficulties,
    ),
    { retainedPair: retainedChoice },
    difficulties,
    alert.level(),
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

  emitGameHint(game, "meta");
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

  emitGameHint(row, "meta");
  return { game: gameMeta(row, reviewedAt) };
});

app.post("/api/games/:id/nudge", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "nudge", 12, 60 * 60 * 1000)) {
    return reply.code(429).send({ error: "too many nudges" });
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  const game = db
    .prepare("SELECT * FROM games WHERE id = ?")
    .get(params.id) as unknown as GameRow | undefined;
  if (!game) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }
  if (game.closed_at) {
    return reply.code(409).send({ error: "game is closed" });
  }

  const opponent = opposingPlayer(game, pubkey);
  if (turnOwner(game) !== opponent) {
    return reply.code(409).send({ error: "It's your turn. Play a move instead." });
  }

  const lastActionMs = Date.parse(game.updated_at);
  if (!Number.isFinite(lastActionMs) || Date.now() - lastActionMs < NUDGE_AFTER_MS) {
    return reply.code(409).send({ error: "Your opponent has not been waiting long enough." });
  }

  const nudgeKey = `${game.id}:${game.updated_at}`;
  if (nudgedTurns.has(nudgeKey)) {
    return reply.code(409).send({ error: "You already sent a nudge for this move." });
  }
  rememberNudgedTurn(nudgeKey);

  void notifyOtherParticipant(
    game,
    pubkey,
    "Your opponent is waiting for your move.",
    "nudge",
  );

  return { sent: true };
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
      keyShare: z.string().min(1).max(4096).optional(),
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

      // The decline closes the pending rematch game and changes offers on both
      // sides, so both game screens receive a hint.
      if (rematch.new_game_id) {
        const closedNewGame = gameRowById(rematch.new_game_id);
        if (closedNewGame) {
          emitGameHint(closedNewGame, "meta");
        }
      }
      const declinedGame = gameRowById(params.id);
      if (declinedGame) {
        emitGameHint(declinedGame, "offers");
      }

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
    // sending a move instead of pressing an explicit accept button. The old
    // game is closed inside the same transaction as the insert.
    const now = new Date().toISOString();
    const secondPlayer = body.firstPlayer === game.player_a ? game.player_b : game.player_a;
    const { row: created } = await createOrReuseGame(
      body.firstPlayer,
      secondPlayer,
      pubkey,
      { chargeInvite: false, requiresPow: false },
      params.id,
      body.keyShare,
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
      );
    }

    emitGameHint(created, "offers");
    const requestedOldGame = gameRowById(params.id);
    if (requestedOldGame) {
      emitGameHint(requestedOldGame, "offers");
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
    const secondPlayer = rematch.first_player === game.player_a ? game.player_b : game.player_a;
    const { row: created } = await createOrReuseGame(
      rematch.first_player,
      secondPlayer,
      pubkey,
      { chargeInvite: false, requiresPow: false },
      params.id,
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

  const acceptedOldGame = gameRowById(params.id);
  if (acceptedOldGame) {
    emitGameHint(acceptedOldGame, "offers");
  }
  if (newGameId) {
    const acceptedNewGame = gameRowById(newGameId);
    if (acceptedNewGame) {
      emitGameHint(acceptedNewGame, "meta");
    }
  }

  return { rematch: publicRematch(rematch) };
});

app.post("/api/games/:id/rematch/start", async (request, reply) => {
  const pubkey = requireAuth(request, reply);
  if (!pubkey) {
    return;
  }
  if (!rateLimitPubkey(pubkey, "rematch-start", 60)) {
    return reply.code(429).send({ error: "too many rematch starts" });
  }

  const params = z.object({ id: z.string().min(1) }).parse(request.params);
  const body = z
    .object({
      // The opening player prepares the game locally, then creates it with the
      // signed first move in one request. The relay only stores the metadata.
      gameId: z.string().min(1).max(100),
      gameSalt: z.string().min(1).max(200),
      keyShare: z.string().min(1).max(4096).optional(),
      envelope: envelopeSchema,
    })
    .parse(request.body);

  const game = db
    .prepare("SELECT * FROM games WHERE id = ?")
    .get(params.id) as unknown as GameRow | undefined;
  if (!game) {
    return reply.code(404).send({ error: "game not found" });
  }
  if (game.player_a !== pubkey && game.player_b !== pubkey) {
    return reply.code(403).send({ error: "not a participant" });
  }

  if (body.gameId === params.id || gameRowById(body.gameId)) {
    return reply.code(409).send({ error: "game already exists" });
  }

  const existingRematch = db
    .prepare("SELECT * FROM rematch_requests WHERE game_id = ?")
    .get(params.id) as unknown as RematchRow | undefined;
  if (
    existingRematch?.new_game_id &&
    existingRematch.new_game_id !== body.gameId &&
    gameRowById(existingRematch.new_game_id)
  ) {
    return reply.code(409).send({ error: "rematch already started" });
  }

  const envelope = body.envelope;
  if (envelope.gameId !== body.gameId) {
    return reply.code(400).send({ error: "game id mismatch" });
  }
  if (envelope.actorPubkey !== pubkey) {
    return reply.code(403).send({ error: "actor does not match session" });
  }
  if (envelope.seq !== 1) {
    return reply.code(400).send({ error: "the opening move must be the first move" });
  }

  const genesis = await genesisHash(body.gameId);
  if (envelope.prevHash !== genesis) {
    return reply.code(409).send({ error: "stale hash" });
  }

  const actorJwk = parsePubkey(envelope.actorPubkey);
  if (!actorJwk || !(await verifyEnvelope(envelope, actorJwk))) {
    return reply.code(400).send({ error: "invalid envelope signature" });
  }

  if (capacityReachedFor({ chargeInvite: false, requiresPow: false })) {
    throw new CapacityReachedError();
  }

  const hash = await hashEnvelope(envelope);
  const now = new Date().toISOString();
  const secondPlayer = game.player_a === pubkey ? game.player_b : game.player_a;

  db.exec("BEGIN IMMEDIATE");
  try {
    if (gameRowById(body.gameId)) {
      db.exec("ROLLBACK");
      return reply.code(409).send({ error: "game already exists" });
    }

    db.prepare(
      `INSERT INTO games (
         id, player_a, player_b, game_salt, genesis_hash,
         created_at, updated_at, last_seq, last_hash,
         last_actor, both_moved, created_by, invite_charged, key_share
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, 0, ?)`,
    ).run(
      body.gameId,
      pubkey,
      secondPlayer,
      body.gameSalt,
      genesis,
      now,
      now,
      hash,
      pubkey,
      pubkey,
      body.keyShare ?? null,
    );

    db.prepare(
      `INSERT INTO moves (game_id, seq, actor_pubkey, ciphertext, iv, prev_hash, signature, created_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
    ).run(
      body.gameId,
      envelope.actorPubkey,
      envelope.ciphertext,
      envelope.iv,
      envelope.prevHash,
      envelope.signature,
      now,
    );

    // The opener has started the game. The opponent accepts by moving or may
    // decline instead; either way the game itself exists from this point on.
    db.prepare(
      `INSERT INTO rematch_requests (
         game_id, requested_by, first_player, status, new_game_id, created_at, updated_at
       )
       VALUES (?, ?, ?, 'requested', ?, ?, ?)
       ON CONFLICT(game_id) DO UPDATE SET
         requested_by = excluded.requested_by,
         first_player = excluded.first_player,
         status = 'requested',
         declined_by = NULL,
         new_game_id = excluded.new_game_id,
         updated_at = excluded.updated_at`,
    ).run(params.id, pubkey, pubkey, body.gameId, now, now);

    db.prepare("UPDATE games SET closed_at = COALESCE(closed_at, ?) WHERE id = ?").run(
      now,
      params.id,
    );

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  markGameReviewed(params.id, pubkey);
  ensureGameUnreviewed(params.id, secondPlayer);

  const created = gameRowById(body.gameId);
  const rematch = db
    .prepare("SELECT * FROM rematch_requests WHERE game_id = ?")
    .get(params.id) as unknown as RematchRow;

  if (created) {
    emitGameHint(created, "move");
  }
  const oldGame = gameRowById(params.id);
  if (oldGame) {
    emitGameHint(oldGame, "offers");
  }
  if (created) {
    void notifyOtherParticipant(
      created,
      pubkey,
      "Your opponent started the rematch. Make your move.",
    );
    return { game: gameMeta(created), rematch: publicRematch(rematch) };
  }

  return reply.code(409).send({ error: "rematch already started" });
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
    emitGameHint(game, "offers");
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

  const declinedMatchGame = gameRowById(params.id);
  if (declinedMatchGame) {
    emitGameHint(declinedMatchGame, "offers");
  }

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

    // A move from the other player accepts the rematch. A later move from the
    // requester (for example a forfeit before the opponent replies) also closes
    // the offer, since the game is already under way.
    const pendingRematch = db
      .prepare("SELECT * FROM rematch_requests WHERE new_game_id = ? AND status = 'requested'")
      .get(params.id) as unknown as RematchRow | undefined;
    if (
      pendingRematch &&
      (pendingRematch.requested_by !== pubkey || envelope.seq > 1)
    ) {
      db.prepare(
        "UPDATE rematch_requests SET status = 'accepted', updated_at = ? WHERE game_id = ?",
      ).run(now, pendingRematch.game_id);
    }

    // The same move also accepts a fresh match invitation.
    const pendingMatch = db
      .prepare("SELECT * FROM match_requests WHERE game_id = ? AND status = 'requested'")
      .get(params.id) as unknown as MatchRequestRow | undefined;
    if (pendingMatch && (pendingMatch.requested_by !== pubkey || envelope.seq > 1)) {
      db.prepare(
        "UPDATE match_requests SET status = 'accepted', updated_at = ? WHERE game_id = ?",
      ).run(now, params.id);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  const updatedGame = db
    .prepare("SELECT * FROM games WHERE id = ?")
    .get(params.id) as unknown as GameRow | undefined;
  if (updatedGame) {
    emitGameHint(updatedGame, "move");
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

// A bare `npm start` on a public interface would serve plain HTTP without CSP,
// HSTS, or secure cookies. Refuse unless the operator explicitly opts in.
const loopbackHosts = new Set(["127.0.0.1", "::1", "localhost"]);
if (!loopbackHosts.has(host) && process.env.NODE_ENV !== "production") {
  if (process.env.ALLOW_INSECURE_BIND !== "true") {
    throw new Error(
      `Refusing to bind ${host} outside production: CSP, HSTS, and secure cookies are off. ` +
        "Set NODE_ENV=production, bind 127.0.0.1, or set ALLOW_INSECURE_BIND=true to override.",
    );
  }
  app.log.warn(
    { host },
    "Binding a non-loopback address without NODE_ENV=production; CSP, HSTS, and secure cookies are off.",
  );
}

await app.listen({ port, host });
app.log.info(`Tetractoe relay listening on http://${host}:${port}`);
