import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const databasePath = resolve(process.env.DB_PATH ?? "data/tetralattice.db");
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
    last_hash TEXT NOT NULL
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

  CREATE INDEX IF NOT EXISTS games_player_a_idx ON games(player_a);
  CREATE INDEX IF NOT EXISTS games_player_b_idx ON games(player_b);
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

export function publicGame(row: GameRow) {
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
