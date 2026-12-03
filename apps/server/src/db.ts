import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const databasePath = resolve(process.env.DB_PATH ?? "data/tetractoe.db");
mkdirSync(dirname(databasePath), { recursive: true });

export const db = new DatabaseSync(databasePath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS identities (
    pubkey TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );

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
    closed_at TEXT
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
if (!gameColumns.some((column) => column.name === "closed_at")) {
  db.exec("ALTER TABLE games ADD COLUMN closed_at TEXT");
}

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

export function publicGame(row: GameRow, reviewedAt: string | null = null) {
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
    reviewedAt,
  };
}

export function publicMove(row: MoveRow) {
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

export function publicProfile(row: ProfileRow) {
  return {
    gameId: row.game_id,
    actorPubkey: row.actor_pubkey,
    ciphertext: row.ciphertext,
    iv: row.iv,
    signature: row.signature,
  };
}

export function publicRematch(row: RematchRow) {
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

export function publicMatch(row: MatchRequestRow) {
  return {
    gameId: row.game_id,
    requestedBy: row.requested_by,
    status: row.status,
    declinedBy: row.declined_by,
    updatedAt: row.updated_at,
  };
}

export function publicRestriction(row: MatchRestrictionRow) {
  return {
    blocker: row.blocker,
    blocked: row.blocked,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  };
}
