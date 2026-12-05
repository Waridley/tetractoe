import { describe, expect, it } from "vitest";
import {
  createIdentity,
  decryptContactShare,
  decryptState,
  deriveGameKey,
  deriveLegacyGameKey,
  deriveSharedSecret,
  encryptContactShare,
  encryptState,
  genesisHash,
  hashEnvelope,
  legacyGenesisHash,
  randomBase64,
  sha256Base64,
  signEnvelope,
  signText,
  verifyEnvelope,
  verifyText,
} from "./index";

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function legacyGameKey(
  privateJwk: JsonWebKey,
  peerPublicJwk: JsonWebKey,
  gameSaltBase64: string,
  gameId: string,
): Promise<CryptoKey> {
  const shared = await deriveSharedSecret(privateJwk, peerPublicJwk);
  const hkdfKey = await crypto.subtle.importKey("raw", shared, { name: "HKDF" }, false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: fromBase64(gameSaltBase64),
      info: new TextEncoder().encode(`tetralattice:v1:${gameId}`),
    },
    hkdfKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt"]);
}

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

  it("still decrypts games created before the rename", async () => {
    const alice = await createIdentity();
    const bob = await createIdentity();
    const gameId = "legacy-game";
    const salt = randomBase64();
    const state = { board: [1, null, 4], turn: 0 };

    const oldKey = await legacyGameKey(alice.privateJwk, bob.publicJwk, salt, gameId);
    const encrypted = await encryptState(state, oldKey, "aad");

    const legacyKey = await deriveLegacyGameKey(
      alice.privateJwk,
      bob.publicJwk,
      salt,
      gameId,
    );
    expect(await decryptState(encrypted.ciphertext, encrypted.iv, legacyKey, "aad")).toEqual(
      state,
    );
  });

  it("keeps the legacy genesis hash stable", async () => {
    expect(await legacyGenesisHash("game-1")).toBe(
      await sha256Base64("tetralattice:genesis:game-1"),
    );
  });
});

describe("contact shares", () => {
  it("lets the addressed player decrypt a signed share", async () => {
    const alice = await createIdentity();
    const bob = await createIdentity();
    const payload = { games: [{ id: "game-1" }], stats: [{ wins: 1 }] };

    const envelope = await encryptContactShare(
      alice.privateJwk,
      alice.publicKeyId,
      "Alice",
      bob.publicKeyId,
      bob.publicJwk,
      payload,
    );
    expect(await decryptContactShare(envelope, bob.privateJwk, bob.publicKeyId, alice.publicJwk)).toEqual(
      payload,
    );
    expect(envelope.ciphertext).not.toContain("game-1");
  });

  it("rejects a share addressed to someone else", async () => {
    const alice = await createIdentity();
    const bob = await createIdentity();
    const carol = await createIdentity();
    const envelope = await encryptContactShare(
      alice.privateJwk,
      alice.publicKeyId,
      "Alice",
      bob.publicKeyId,
      bob.publicJwk,
      { games: [] },
    );

    await expect(
      decryptContactShare(envelope, carol.privateJwk, carol.publicKeyId, alice.publicJwk),
    ).rejects.toThrow("different player");
  });

  it("rejects a share with tampered contents", async () => {
    const alice = await createIdentity();
    const bob = await createIdentity();
    const envelope = await encryptContactShare(
      alice.privateJwk,
      alice.publicKeyId,
      "Alice",
      bob.publicKeyId,
      bob.publicJwk,
      { games: [] },
    );

    await expect(
      decryptContactShare(
        { ...envelope, ciphertext: `${envelope.ciphertext}AAAA` },
        bob.privateJwk,
        bob.publicKeyId,
        alice.publicJwk,
      ),
    ).rejects.toThrow();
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
