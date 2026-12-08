import { randomBase64 } from "@tetractoe/crypto";
import { meetsDifficulty, sha256Hex } from "@tetractoe/pow";

interface ChallengeRecord {
  actor: string;
  peer: string;
  difficulty: number;
  expires: number;
}

export interface IssuedChallenge {
  challenge: string;
  difficulty: number;
  expiresAt: number;
}

export interface ChallengeStore {
  mint(actor: string, peer: string, difficulty: number, now?: number): IssuedChallenge;
  consume(
    challenge: string,
    actor: string,
    peer: string,
    difficulty: number,
    nonce: unknown,
    now?: number,
  ): boolean;
  cleanup(now?: number): void;
  size(): number;
}

export function createChallengeStore(ttlMs: number, maxEntries = 10_000): ChallengeStore {
  const entries = new Map<string, ChallengeRecord>();

  function pruneExpired(now: number): void {
    for (const [challenge, record] of entries) {
      if (record.expires <= now) {
        entries.delete(challenge);
      }
    }
  }

  return {
    mint(actor, peer, difficulty, now = Date.now()) {
      if (entries.size >= maxEntries) {
        pruneExpired(now);
        if (entries.size >= maxEntries) {
          // Drop the oldest entry so a burst cannot grow memory without bound.
          const oldest = entries.keys().next().value;
          if (oldest !== undefined) {
            entries.delete(oldest);
          }
        }
      }
      const challenge = randomBase64(24);
      const expires = now + ttlMs;
      entries.set(challenge, { actor, peer, difficulty, expires });
      return { challenge, difficulty, expiresAt: expires };
    },

    consume(challenge, actor, peer, difficulty, nonce, now = Date.now()) {
      const record = entries.get(challenge);
      if (!record) {
        return false;
      }
      if (record.expires <= now) {
        entries.delete(challenge);
        return false;
      }
      if (record.actor !== actor || record.peer !== peer || record.difficulty !== difficulty) {
        return false;
      }
      if (typeof nonce !== "string" || nonce.length > 64) {
        return false;
      }
      const hash = sha256Hex(`${challenge}:${nonce}`);
      if (!meetsDifficulty(hash, record.difficulty)) {
        return false;
      }
      entries.delete(challenge);
      return true;
    },

    cleanup(now = Date.now()) {
      pruneExpired(now);
    },

    size() {
      return entries.size;
    },
  };
}
