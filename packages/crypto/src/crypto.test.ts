import { describe, expect, it } from "vitest";
import {
  createIdentity,
  decryptState,
  deriveGameKey,
  encryptState,
  genesisHash,
  hashEnvelope,
  randomBase64,
  signEnvelope,
  signText,
  verifyEnvelope,
  verifyText,
} from "./index";

describe("identity", () => {
  it("generates a stable fingerprint", async () => {
    const identity = await createIdentity();
    expect(identity.fingerprint).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(identity.publicKeyId).toContain('"crv":"P-256"');
  });
});

describe("signatures", () => {
  it("signs and verifies a nonce", async () => {
    const identity = await createIdentity();
    const signature = await signText(identity.privateJwk, "nonce-123");
    expect(await verifyText(identity.publicJwk, "nonce-123", signature)).toBe(true);
    expect(await verifyText(identity.publicJwk, "nonce-124", signature)).toBe(false);
  });
});

describe("encryption", () => {
  it("derives the same game key for both players", async () => {
    const alice = await createIdentity();
    const bob = await createIdentity();
    const gameId = "game-1";
    const salt = randomBase64();

    const aliceKey = await deriveGameKey(alice.privateJwk, bob.publicJwk, salt, gameId);
    const bobKey = await deriveGameKey(bob.privateJwk, alice.publicJwk, salt, gameId);

    const state = { board: [1, null], turn: 0 };
    const encrypted = await encryptState(state, aliceKey, "aad");
    const decrypted = await decryptState(encrypted.ciphertext, encrypted.iv, bobKey, "aad");
    expect(decrypted).toEqual(state);
  });

  it("rejects a tampered payload", async () => {
    const alice = await createIdentity();
    const bob = await createIdentity();
    const gameId = "game-1";
    const salt = randomBase64();
    const key = await deriveGameKey(alice.privateJwk, bob.publicJwk, salt, gameId);
    const encrypted = await encryptState({ board: [] }, key, "aad");

    await expect(decryptState(encrypted.ciphertext, encrypted.iv, key, "other-aad")).rejects.toThrow();
  });
});

describe("envelopes", () => {
  it("signs, verifies, and hashes an envelope", async () => {
    const identity = await createIdentity();
    const envelope = {
      gameId: "game-1",
      seq: 1,
      actorPubkey: identity.publicKeyId,
      ciphertext: "abc",
      iv: "def",
      prevHash: await genesisHash("game-1"),
    };
    const signature = await signEnvelope(envelope, identity.privateJwk);
    const complete = { ...envelope, signature };
    expect(await verifyEnvelope(complete, identity.publicJwk)).toBe(true);
    expect(await hashEnvelope(complete)).toMatch(/^[A-Za-z0-9+/=]+$/);
  });
});
