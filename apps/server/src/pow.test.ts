import { describe, expect, it } from "vitest";
import { meetsDifficulty, sha256Hex } from "@tetractoe/pow";
import { createChallengeStore } from "./pow";

function findNonce(challenge: string, difficulty: number): string {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    const value = String(attempt);
    if (meetsDifficulty(sha256Hex(`${challenge}:${value}`), difficulty)) {
      return value;
    }
  }
  throw new Error("could not find a nonce");
}

describe("pow challenge store", () => {
  it("issues and consumes a challenge once", () => {
    const store = createChallengeStore(1000);
    const challenge = store.mint("actor", "peer", 1, 1000);
    expect(challenge.difficulty).toBe(1);

    const nonce = findNonce(challenge.challenge, 1);
    expect(
      store.consume(challenge.challenge, "actor", "peer", 1, nonce, 1000),
    ).toBe(true);
    expect(
      store.consume(challenge.challenge, "actor", "peer", 1, nonce, 1000),
    ).toBe(false);
  });

  it("rejects the wrong actor, peer, difficulty, or nonce", () => {
    const store = createChallengeStore(1000);
    const challenge = store.mint("actor", "peer", 1, 1000);
    expect(store.consume(challenge.challenge, "other", "peer", 1, "0", 1000)).toBe(false);
    expect(store.consume(challenge.challenge, "actor", "other", 1, "0", 1000)).toBe(false);
    expect(store.consume(challenge.challenge, "actor", "peer", 2, "0", 1000)).toBe(false);
    expect(store.consume(challenge.challenge, "actor", "peer", 1, 42, 1000)).toBe(false);
    expect(store.consume(challenge.challenge, "actor", "peer", 1, "x".repeat(65), 1000)).toBe(false);
  });

  it("accepts difficulty zero without work", () => {
    const store = createChallengeStore(1000);
    const challenge = store.mint("actor", "peer", 0, 1000);
    expect(store.consume(challenge.challenge, "actor", "peer", 0, "anything", 1000)).toBe(true);
  });

  it("expires challenges and cleans them up", () => {
    const store = createChallengeStore(1000);
    const challenge = store.mint("actor", "peer", 0, 1000);
    expect(store.consume(challenge.challenge, "actor", "peer", 0, "0", 2001)).toBe(false);
    expect(store.size()).toBe(0);
  });

  it("bounds the in-memory map", () => {
    const store = createChallengeStore(1000, 2);
    store.mint("a", "b", 0, 1000);
    store.mint("a", "c", 0, 1000);
    store.mint("a", "d", 0, 1000);
    expect(store.size()).toBe(2);
  });
});
