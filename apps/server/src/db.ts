import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type {
  GameMeta,
  MatchRestriction,
  MatchStatus,
  MoveEnvelope,
  ProfileEnvelope,
  RematchStatus,
} from "@tetractoe/protocol";

const databasePath = resolve(process.env.DB_PATH ?? "data/tetractoe.db");
mkdirSync(dirname(databasePath), { recursive: true });

export const db = new DatabaseSync(databasePath);

db.exec(`
  PRAGMA journal_mode = WAL;
  -- Parallel e2e workers and multiple relay requests can contend for the
  -- single writer slot. Wait instead of failing fast with SQLITE_BUSY.
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    pubkey TEXT NOT NULL,
    expires INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY,
    player_a TEXT NOT NULL,
    player_b TEXT NOT NULL,
    game_salt TEXT NOT NULL,
    genesis_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_seq INTEGER NOT NULL DEFAULT 0,
    last_hash TEXT NOT NULL,
    closed_at TEXT,
    key_share TEXT
  );

  CREATE TABLE IF NOT EXISTS moves (
    game_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    actor_pubkey TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    signature TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (game_id, seq),
    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS game_profiles (
    game_id TEXT NOT NULL,
    actor_pubkey TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    signature TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (game_id, actor_pubkey),
    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS game_reviews (
    game_id TEXT NOT NULL,
    pubkey TEXT NOT NULL,
    reviewed_at TEXT,
    PRIMARY KEY (game_id, pubkey),
    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS rematch_requests (
    game_id TEXT PRIMARY KEY,
    requested_by TEXT NOT NULL,
    first_player TEXT NOT NULL,
    status TEXT NOT NULL,
    declined_by TEXT,
    new_game_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS match_requests (
    game_id TEXT PRIMARY KEY,
    requested_by TEXT NOT NULL,
    status TEXT NOT NULL,
    declined_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS match_restrictions (
    blocker TEXT NOT NULL,
    blocked TEXT NOT NULL,
    expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (blocker, blocked)
  );

  CREATE TABLE IF NOT EXISTS push_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    public_key TEXT NOT NULL,
    private_key TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS relay_secrets (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    pair_token_secret TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    pubkey TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS games_player_a_idx ON games(player_a);
  CREATE INDEX IF NOT EXISTS games_player_b_idx ON games(player_b);
  CREATE INDEX IF NOT EXISTS game_reviews_pubkey_idx ON game_reviews(pubkey);
  CREATE INDEX IF NOT EXISTS push_subscriptions_pubkey_idx ON push_subscriptions(pubkey);
  CREATE INDEX IF NOT EXISTS match_restrictions_blocked_idx ON match_restrictions(blocked);
`);

// Removed scheduled-reminder tables from an earlier build. The current relay
// keeps no reminder schedule or notification preference.
db.exec(`
  DROP TABLE IF EXISTS turn_reminders;
  DROP TABLE IF EXISTS notification_preferences;
`);

// A hard physical ceiling keeps a compromised or unusually busy relay from
// filling the host disk. SQLite fails the write instead of growing forever.
const configuredMaxPages = Number(process.env.DB_MAX_PAGES);
const maxPages = Number.isFinite(configuredMaxPages) && configuredMaxPages > 0
  ? Math.floor(configuredMaxPages)
  : 100_000;
db.exec(`PRAGMA max_page_count = ${maxPages}`);

export interface GameRow {
  id: string;
  player_a: string;
  player_b: string;
  game_salt: string;
  genesis_hash: string;
  created_at: string;
  updated_at: string;
  last_seq: number;
  last_hash: string;
  closed_at: string | null;
  key_share: string | null;
  last_actor: string | null;
  both_moved: number;
  created_by: string | null;
  invite_charged: number;
}

export interface MoveRow {
  game_id: string;
  seq: number;
  actor_pubkey: string;
  ciphertext: string;
  iv: string;
  prev_hash: string;
  signature: string;
  created_at: string;
}

export interface ProfileRow {
  game_id: string;
  actor_pubkey: string;
  ciphertext: string;
  iv: string;
  signature: string;
  updated_at: string;
}

export interface RematchRow {
  game_id: string;
  requested_by: string;
  first_player: string;
  status: "requested" | "declined" | "accepted";
  declined_by: string | null;
  new_game_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface MatchRequestRow {
  game_id: string;
  requested_by: string;
  status: "requested" | "declined" | "accepted";
  declined_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface MatchRestrictionRow {
  blocker: string;
  blocked: string;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PushConfigRow {
  id: number;
  public_key: string;
  private_key: string;
}

export interface PushSubscriptionRow {
  endpoint: string;
  pubkey: string;
  p256dh: string;
  auth: string;
  created_at: string;
  updated_at: string;
}

const gameColumns = db.prepare("PRAGMA table_info(games)").all() as unknown as Array<{ name: string }>;
const hasColumn = (name: string) => gameColumns.some((column) => column.name === name);

if (!hasColumn("closed_at")) {
  db.exec("ALTER TABLE games ADD COLUMN closed_at TEXT");
}
if (!hasColumn("last_actor")) {
  db.exec("ALTER TABLE games ADD COLUMN last_actor TEXT");
}
if (!hasColumn("both_moved")) {
  db.exec("ALTER TABLE games ADD COLUMN both_moved INTEGER NOT NULL DEFAULT 0");
}
if (!hasColumn("created_by")) {
  db.exec("ALTER TABLE games ADD COLUMN created_by TEXT");
}
if (!hasColumn("invite_charged")) {
  db.exec("ALTER TABLE games ADD COLUMN invite_charged INTEGER NOT NULL DEFAULT 0");
}
if (!hasColumn("key_share")) {
  // Opaque post-quantum key material. The relay never parses or uses it.
  db.exec("ALTER TABLE games ADD COLUMN key_share TEXT");
}

const rematchColumns = db
  .prepare("PRAGMA table_info(rematch_requests)")
  .all() as unknown as Array<{ name: string }>;
if (rematchColumns.some((column) => column.name === "pending_game_salt")) {
  // Older builds reserved the next game's salt here before the opener played.
  db.exec("ALTER TABLE rematch_requests DROP COLUMN pending_game_salt");
}

// A short-lived build reserved the next game before the opener played. Those
// requests never produced a game, so clear them and let Rematch be offered
// again instead of leaving a request that can never start.
db.exec(`
  DELETE FROM rematch_requests
  WHERE status = 'requested'
    AND new_game_id IS NOT NULL
    AND new_game_id NOT IN (SELECT id FROM games);
`);

// The permanent identity registry is gone. Everything the relay needs about a
// player (established status, outstanding invites) is derived from games.
db.exec("DROP TABLE IF EXISTS identities");

// Backfill derived game metadata from the retained move snapshots. Moves older
// than the newest two per game are already pruned, so this is reliable for
// normal alternating play and can only miss pathological same-actor histories.
db.exec(`
  UPDATE games SET both_moved = 1
  WHERE id IN (
    SELECT game_id FROM moves GROUP BY game_id HAVING COUNT(DISTINCT actor_pubkey) >= 2
  );

  UPDATE games SET last_actor = (
    SELECT actor_pubkey FROM moves m
    WHERE m.game_id = games.id
    ORDER BY seq DESC
    LIMIT 1
  ) WHERE last_actor IS NULL;

  UPDATE games SET created_by = (
    SELECT requested_by FROM match_requests mr WHERE mr.game_id = games.id
  ) WHERE created_by IS NULL;

  UPDATE games SET created_by = (
    SELECT requested_by FROM rematch_requests rr WHERE rr.new_game_id = games.id
  ) WHERE created_by IS NULL;

  CREATE INDEX IF NOT EXISTS games_created_pending_idx ON games(created_by)
    WHERE invite_charged = 1 AND both_moved = 0 AND closed_at IS NULL;
  CREATE INDEX IF NOT EXISTS games_established_a_idx ON games(player_a)
    WHERE both_moved = 1;
  CREATE INDEX IF NOT EXISTS games_established_b_idx ON games(player_b)
    WHERE both_moved = 1;
`);

// Older data may contain duplicate open games for the same pair. Keep the most
// recently updated one open and archive the rest.
const openGames = db
  .prepare("SELECT * FROM games WHERE closed_at IS NULL ORDER BY updated_at DESC, created_at DESC")
  .all() as unknown as GameRow[];
const seenPairs = new Set<string>();
const archiveStmt = db.prepare("UPDATE games SET closed_at = ? WHERE id = ?");
const archivedAt = new Date().toISOString();
for (const game of openGames) {
  const pair = game.player_a < game.player_b
    ? `${game.player_a}|${game.player_b}`
    : `${game.player_b}|${game.player_a}`;
  if (seenPairs.has(pair)) {
    archiveStmt.run(archivedAt, game.id);
  } else {
    seenPairs.add(pair);
  }
}

// Games closed before review tracking existed are treated as already reviewed
// so they are not resurrected for both players.
db.exec(`
  INSERT OR IGNORE INTO game_reviews (game_id, pubkey, reviewed_at)
  SELECT id, player_a, closed_at FROM games WHERE closed_at IS NOT NULL;
  INSERT OR IGNORE INTO game_reviews (game_id, pubkey, reviewed_at)
  SELECT id, player_b, closed_at FROM games WHERE closed_at IS NOT NULL;
`);

export function publicGame(
  row: GameRow,
  reviewedAt: string | null = null,
  pairToken: string | null = null,
): GameMeta {
  return {
    id: row.id,
    playerA: row.player_a,
    playerB: row.player_b,
    gameSalt: row.game_salt,
    genesisHash: row.genesis_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSeq: row.last_seq,
    lastHash: row.last_hash,
    closedAt: row.closed_at ?? null,
    keyShare: row.key_share ?? null,
    reviewedAt,
    pairToken,
  };
}

export function publicMove(row: MoveRow): MoveEnvelope {
  return {
    gameId: row.game_id,
    seq: row.seq,
    actorPubkey: row.actor_pubkey,
    ciphertext: row.ciphertext,
    iv: row.iv,
    prevHash: row.prev_hash,
    signature: row.signature,
  };
}

export function publicProfile(row: ProfileRow): ProfileEnvelope {
  return {
    gameId: row.game_id,
    actorPubkey: row.actor_pubkey,
    ciphertext: row.ciphertext,
    iv: row.iv,
    signature: row.signature,
  };
}

export function publicRematch(row: RematchRow): RematchStatus {
  return {
    gameId: row.game_id,
    requestedBy: row.requested_by,
    firstPlayer: row.first_player,
    status: row.status,
    declinedBy: row.declined_by,
    newGameId: row.new_game_id,
    updatedAt: row.updated_at,
  };
}

export function publicMatch(row: MatchRequestRow): MatchStatus {
  return {
    gameId: row.game_id,
    requestedBy: row.requested_by,
    status: row.status,
    declinedBy: row.declined_by,
    updatedAt: row.updated_at,
  };
}

export function publicRestriction(row: MatchRestrictionRow): MatchRestriction {
  return {
    blocker: row.blocker,
    blocked: row.blocked,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  };
}
