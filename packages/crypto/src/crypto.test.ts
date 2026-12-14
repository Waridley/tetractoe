import { describe, expect, it } from "vitest";
import {
  createHybridKeyShare,
  createIdentity,
  decryptContactShare,
  decryptState,
  deriveGameKey,
  deriveHybridGameKey,
  deriveLegacyGameKey,
  deriveSharedSecret,
  encryptContactShare,
  encryptState,
  genesisHash,
  hashEnvelope,
  hybridGameKeyInfo,
  invitePayload,
  isKemPublicKey,
  legacyGenesisHash,
  mlKemSupported,
  parseHybridKeyShare,
  parsePublicKeyId,
  publicKeyId,
  randomBase64,
  sha256Base64,
  signEnvelope,
  signProfile,
  signText,
  upgradeIdentity,
  verifyEnvelope,
  verifyProfile,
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

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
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

describe("signed payloads", () => {
  it("parses only canonical signing public keys", async () => {
    const identity = await createIdentity();
    const parsed = parsePublicKeyId(identity.publicKeyId);
    expect(parsed).not.toBeNull();
    expect(publicKeyId(parsed!)).toBe(identity.publicKeyId);
    expect(parsePublicKeyId(JSON.stringify(identity.publicJwk))).toBeNull();
    expect(parsePublicKeyId("not json")).toBeNull();
    expect(parsePublicKeyId(JSON.stringify({ ...identity.publicJwk, x: "AA" }))).toBeNull();
  });

  it("signs and verifies a profile envelope", async () => {
    const identity = await createIdentity();
    const profile = {
      gameId: "game-1",
      actorPubkey: identity.publicKeyId,
      ciphertext: "ciphertext",
      iv: "iv",
    };
    const signature = await signProfile(profile, identity.privateJwk);
    expect(await verifyProfile({ ...profile, signature }, identity.publicJwk)).toBe(true);
    expect(
      await verifyProfile(
        { ...profile, ciphertext: "tampered", signature },
        identity.publicJwk,
      ),
    ).toBe(false);
  });

  it("covers the optional KEM key in the invite payload", () => {
    expect(invitePayload({ pk: "pk", exp: 1 })).toBe('{"exp":1,"pk":"pk"}');
    expect(invitePayload({ pk: "pk", exp: 1, kem: "kem" })).toBe(
      '{"exp":1,"kem":"kem","pk":"pk"}',
    );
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

describe("hybrid ML-KEM game keys", () => {
  async function identities() {
    const alice = await createIdentity();
    const bob = await createIdentity();
    return { alice, bob };
  }

  it("detects ML-KEM support and publishes a raw public key", async () => {
    if (!(await mlKemSupported())) {
      return;
    }
    const identity = await createIdentity();
    expect(identity.v).toBe(2);
    expect(identity.sigSuite).toBe("es256p-v1");
    expect(identity.kemSuites?.[0]).toBe("mlkem768-ecdh256-v1");
    expect(isKemPublicKey(identity.kem?.publicKey)).toBe(true);
  });

  it("derives the same hybrid key for both players", async () => {
    if (!(await mlKemSupported())) {
      return;
    }
    const { alice, bob } = await identities();
    const gameId = "hybrid-game";
    const salt = randomBase64();
    const share = await createHybridKeyShare(alice, bob.kem!.publicKey);
    expect(share).not.toBeNull();
    expect(parseHybridKeyShare(share!)?.owner).toBe(alice.publicKeyId);

    const aliceKey = await deriveHybridGameKey(
      alice,
      bob.publicJwk,
      share!,
      salt,
      gameId,
    );
    const bobKey = await deriveHybridGameKey(
      bob,
      alice.publicJwk,
      share!,
      salt,
      gameId,
    );

    const state = { board: [1, null, 4], turn: 0 };
    const encrypted = await encryptState(state, aliceKey, "aad");
    expect(
      await decryptState(encrypted.ciphertext, encrypted.iv, bobKey, "aad"),
    ).toEqual(state);
  });

  it("fails closed when the key share is tampered with", async () => {
    if (!(await mlKemSupported())) {
      return;
    }
    const { alice, bob } = await identities();
    const share = parseHybridKeyShare(
      (await createHybridKeyShare(alice, bob.kem!.publicKey))!,
    )!;
    const ciphertext = fromBase64(share.toPeer.ciphertext);
    ciphertext[0] ^= 1;
    const tampered = JSON.stringify({
      ...share,
      toPeer: { ...share.toPeer, ciphertext: toBase64(ciphertext) },
    });

    await expect(
      deriveHybridGameKey(bob, alice.publicJwk, tampered, randomBase64(), "g"),
    ).rejects.toThrow();
  });

  it("requires the player's own ML-KEM key", async () => {
    if (!(await mlKemSupported())) {
      return;
    }
    const { alice, bob } = await identities();
    const share = (await createHybridKeyShare(alice, bob.kem!.publicKey))!;
    const withoutKem = { ...bob, kem: undefined };
    await expect(
      deriveHybridGameKey(withoutKem, alice.publicJwk, share, randomBase64(), "g"),
    ).rejects.toThrow(/newer game key/);
  });

  it("rejects malformed shares and non-ML-KEM publics", async () => {
    const { alice, bob } = await identities();
    expect(parseHybridKeyShare("not json")).toBeNull();
    expect(parseHybridKeyShare(JSON.stringify({ v: 1, suite: "other" }))).toBeNull();
    expect(await createHybridKeyShare(alice, "not-a-key")).toBeNull();
    const withoutKem = { ...bob, kem: undefined };
    expect(await createHybridKeyShare(withoutKem, bob.kem?.publicKey ?? "")).toBeNull();
  });

  it("pins the suite-tagged HKDF info string", () => {
    expect(hybridGameKeyInfo("game-1")).toBe(
      "tetractoe:v3:kem:mlkem768-ecdh256-v1:game-1",
    );
  });

  it("adds a KEM key to an existing v2 record when support appears", async () => {
    if (!(await mlKemSupported())) {
      return;
    }
    const identity = await createIdentity();
    const withoutKem = {
      ...identity,
      kem: undefined,
      kemSuites: ["ecdh256-v1" as const],
    };
    const upgraded = await upgradeIdentity(withoutKem);
    expect(upgraded.kem).toBeDefined();
    expect(upgraded.kemSuites?.[0]).toBe("mlkem768-ecdh256-v1");
    expect(upgraded.publicKeyId).toBe(identity.publicKeyId);
  });

  it("keeps the signing public key stable when upgrading an identity", async () => {
    const identity = await createIdentity();
    const legacy = {
      ...identity,
      v: undefined,
      sigSuite: undefined,
      kemSuites: undefined,
      kem: undefined,
    };
    const upgraded = await upgradeIdentity(legacy);
    expect(upgraded.publicKeyId).toBe(identity.publicKeyId);
    expect(upgraded.privateJwk).toEqual(identity.privateJwk);
    expect(upgraded.v).toBe(2);
    if (await mlKemSupported()) {
      expect(upgraded.kem).toBeDefined();
    }
  });
});

describe("hybrid contact shares", () => {
  it("wraps the share secret to the recipient's ML-KEM key", async () => {
    if (!(await mlKemSupported())) {
      return;
    }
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
      bob.kem!.publicKey,
    );
    expect(envelope.version).toBe(2);
    expect(envelope.suite).toBe("mlkem768-ecdh256-v1");
    expect(
      await decryptContactShare(
        envelope,
        bob.privateJwk,
        bob.publicKeyId,
        alice.publicJwk,
        bob.kem,
      ),
    ).toEqual(payload);
  });

  it("refuses a hybrid share without the recipient's KEM key", async () => {
    if (!(await mlKemSupported())) {
      return;
    }
    const alice = await createIdentity();
    const bob = await createIdentity();
    const envelope = await encryptContactShare(
      alice.privateJwk,
      alice.publicKeyId,
      "Alice",
      bob.publicKeyId,
      bob.publicJwk,
      { games: [] },
      bob.kem!.publicKey,
    );

    await expect(
      decryptContactShare(
        envelope,
        bob.privateJwk,
        bob.publicKeyId,
        alice.publicJwk,
      ),
    ).rejects.toThrow(/newer game key/);
  });

  it("rejects a tampered wrapped secret", async () => {
    if (!(await mlKemSupported())) {
      return;
    }
    const alice = await createIdentity();
    const bob = await createIdentity();
    const envelope = await encryptContactShare(
      alice.privateJwk,
      alice.publicKeyId,
      "Alice",
      bob.publicKeyId,
      bob.publicJwk,
      { games: [] },
      bob.kem!.publicKey,
    );
    const wrapped = fromBase64(envelope.kem!.wrapped);
    wrapped[0] ^= 1;

    await expect(
      decryptContactShare(
        {
          ...envelope,
          kem: { ...envelope.kem!, wrapped: toBase64(wrapped) },
        },
        bob.privateJwk,
        bob.publicKeyId,
        alice.publicJwk,
        bob.kem,
      ),
    ).rejects.toThrow();
  });
});
