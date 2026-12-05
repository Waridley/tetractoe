export interface Identity {
  publicKeyId: string;
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
  fingerprint: string;
}

export interface MoveEnvelope {
  gameId: string;
  seq: number;
  actorPubkey: string;
  ciphertext: string;
  iv: string;
  prevHash: string;
  signature: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const GAME_KEY_DOMAIN = "tetractoe:v1";
const GENESIS_DOMAIN = "tetractoe:genesis";
// Active games created before the rename still use these domains. Keep them
// readable so neither player loses access to an in-progress game.
const LEGACY_GAME_KEY_DOMAIN = "tetralattice:v1";
const LEGACY_GENESIS_DOMAIN = "tetralattice:genesis";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      result[key] = canonicalize(source[key]);
    }
    return result;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function compactPublicJwk(publicJwk: JsonWebKey): JsonWebKey {
  return {
    kty: publicJwk.kty,
    crv: publicJwk.crv,
    x: publicJwk.x,
    y: publicJwk.y,
  };
}

export function publicKeyId(publicJwk: JsonWebKey): string {
  return canonicalJson(compactPublicJwk(publicJwk));
}

async function importPrivateJwk(jwk: JsonWebKey, algorithm: "ECDSA" | "ECDH", usages: KeyUsage[]): Promise<CryptoKey> {
  const clean: JsonWebKey = { ...jwk };
  delete clean.key_ops;
  return crypto.subtle.importKey("jwk", clean, { name: algorithm, namedCurve: "P-256" }, false, usages);
}

async function importPublicJwk(jwk: JsonWebKey, algorithm: "ECDSA" | "ECDH"): Promise<CryptoKey> {
  const clean: JsonWebKey = { ...jwk };
  delete clean.key_ops;
  return crypto.subtle.importKey("jwk", clean, { name: algorithm, namedCurve: "P-256" }, true, algorithm === "ECDSA" ? ["verify"] : []);
}

export async function createIdentity(): Promise<Identity> {
  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey;
  const privateJwk = (await crypto.subtle.exportKey("jwk", keyPair.privateKey)) as JsonWebKey;
  const id = publicKeyId(publicJwk);
  return {
    publicKeyId: id,
    publicJwk: compactPublicJwk(publicJwk),
    privateJwk,
    fingerprint: await fingerprintFromJwk(publicJwk),
  };
}

export async function fingerprintFromJwk(publicJwk: JsonWebKey): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(publicKeyId(publicJwk))));
  const hex = Array.from(digest.slice(0, 4))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
}

export async function signText(privateJwk: JsonWebKey, text: string): Promise<string> {
  const key = await importPrivateJwk(privateJwk, "ECDSA", ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(text));
  return toBase64(new Uint8Array(signature));
}

export async function verifyText(publicJwk: JsonWebKey, text: string, signature: string): Promise<boolean> {
  try {
    const key = await importPublicJwk(publicJwk, "ECDSA");
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromBase64(signature), encoder.encode(text));
  } catch {
    return false;
  }
}

export async function deriveSharedSecret(
  privateJwk: JsonWebKey,
  peerPublicJwk: JsonWebKey,
): Promise<Uint8Array<ArrayBuffer>> {
  const privateKey = await importPrivateJwk(privateJwk, "ECDH", ["deriveBits"]);
  const publicKey = await importPublicJwk(peerPublicJwk, "ECDH");
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  return new Uint8Array(bits);
}

async function deriveGameKeyForDomain(
  privateJwk: JsonWebKey,
  peerPublicJwk: JsonWebKey,
  gameSaltBase64: string,
  gameId: string,
  domain: string,
): Promise<CryptoKey> {
  const shared = await deriveSharedSecret(privateJwk, peerPublicJwk);
  const hkdfKey = await crypto.subtle.importKey("raw", shared, { name: "HKDF" }, false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: fromBase64(gameSaltBase64),
      info: encoder.encode(`${domain}:${gameId}`),
    },
    hkdfKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function deriveGameKey(
  privateJwk: JsonWebKey,
  peerPublicJwk: JsonWebKey,
  gameSaltBase64: string,
  gameId: string,
): Promise<CryptoKey> {
  return deriveGameKeyForDomain(
    privateJwk,
    peerPublicJwk,
    gameSaltBase64,
    gameId,
    GAME_KEY_DOMAIN,
  );
}

export async function deriveLegacyGameKey(
  privateJwk: JsonWebKey,
  peerPublicJwk: JsonWebKey,
  gameSaltBase64: string,
  gameId: string,
): Promise<CryptoKey> {
  return deriveGameKeyForDomain(
    privateJwk,
    peerPublicJwk,
    gameSaltBase64,
    gameId,
    LEGACY_GAME_KEY_DOMAIN,
  );
}

export async function encryptState(
  state: unknown,
  gameKey: CryptoKey,
  aad: string,
): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify(state));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
    gameKey,
    plaintext,
  );
  return { ciphertext: toBase64(new Uint8Array(ciphertext)), iv: toBase64(iv) };
}

export async function decryptState(ciphertext: string, iv: string, gameKey: CryptoKey, aad: string): Promise<unknown> {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv), additionalData: encoder.encode(aad) },
    gameKey,
    fromBase64(ciphertext),
  );
  return JSON.parse(decoder.decode(plaintext));
}

export function envelopeAad(envelope: Pick<MoveEnvelope, "gameId" | "seq" | "actorPubkey" | "prevHash">): string {
  return canonicalJson({
    gameId: envelope.gameId,
    seq: envelope.seq,
    actorPubkey: envelope.actorPubkey,
    prevHash: envelope.prevHash,
  });
}

export function envelopePayload(envelope: Omit<MoveEnvelope, "signature">): string {
  return canonicalJson(envelope);
}

export async function signEnvelope(envelope: Omit<MoveEnvelope, "signature">, privateJwk: JsonWebKey): Promise<string> {
  return signText(privateJwk, envelopePayload(envelope));
}

export async function verifyEnvelope(envelope: MoveEnvelope, actorPublicJwk: JsonWebKey): Promise<boolean> {
  const { signature, ...payload } = envelope;
  return verifyText(actorPublicJwk, envelopePayload(payload), signature);
}

export async function hashEnvelope(envelope: MoveEnvelope): Promise<string> {
  return sha256Base64(canonicalJson(envelope));
}

export async function genesisHash(gameId: string): Promise<string> {
  return sha256Base64(`${GENESIS_DOMAIN}:${gameId}`);
}

export async function legacyGenesisHash(gameId: string): Promise<string> {
  return sha256Base64(`${LEGACY_GENESIS_DOMAIN}:${gameId}`);
}

export async function sha256Base64(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return toBase64(new Uint8Array(digest));
}

export function randomBase64(bytes = 32): string {
  return toBase64(crypto.getRandomValues(new Uint8Array(bytes)));
}

export interface ContactShareEnvelope {
  version: 1;
  kind: "tetractoe-contact-share";
  senderPubkey: string;
  senderName: string;
  recipientPubkey: string;
  createdAt: string;
  salt: string;
  iv: string;
  ciphertext: string;
  signature: string;
}

const CONTACT_SHARE_DOMAIN = "tetractoe:v1:contact-share";

function contactShareInfo(senderPubkey: string, recipientPubkey: string): string {
  return `${CONTACT_SHARE_DOMAIN}:${senderPubkey}:${recipientPubkey}`;
}

function contactShareAad(envelope: Pick<ContactShareEnvelope, "version" | "kind" | "senderPubkey" | "recipientPubkey" | "createdAt">): string {
  return canonicalJson({
    version: envelope.version,
    kind: envelope.kind,
    senderPubkey: envelope.senderPubkey,
    recipientPubkey: envelope.recipientPubkey,
    createdAt: envelope.createdAt,
  });
}

async function deriveContactShareKey(
  privateJwk: JsonWebKey,
  peerPublicJwk: JsonWebKey,
  saltBase64: string,
  senderPubkey: string,
  recipientPubkey: string,
): Promise<CryptoKey> {
  const shared = await deriveSharedSecret(privateJwk, peerPublicJwk);
  const hkdfKey = await crypto.subtle.importKey("raw", shared, { name: "HKDF" }, false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: fromBase64(saltBase64),
      info: encoder.encode(contactShareInfo(senderPubkey, recipientPubkey)),
    },
    hkdfKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/**
 * Bundles contact-level data for one specific recipient. The shared secret is
 * derived from the sender's private key and the recipient's public key, so only
 * that recipient can open the payload. The sender's signature binds the
 * envelope to their identity.
 */
export async function encryptContactShare(
  privateJwk: JsonWebKey,
  senderPubkey: string,
  senderName: string,
  recipientPubkey: string,
  recipientPublicJwk: JsonWebKey,
  payload: unknown,
): Promise<ContactShareEnvelope> {
  const salt = randomBase64();
  const createdAt = new Date().toISOString();
  const key = await deriveContactShareKey(
    privateJwk,
    recipientPublicJwk,
    salt,
    senderPubkey,
    recipientPubkey,
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: encoder.encode(
        contactShareAad({
          version: 1,
          kind: "tetractoe-contact-share",
          senderPubkey,
          recipientPubkey,
          createdAt,
        }),
      ),
    },
    key,
    encoder.encode(JSON.stringify(payload)),
  );

  const unsigned = {
    version: 1 as const,
    kind: "tetractoe-contact-share" as const,
    senderPubkey,
    senderName,
    recipientPubkey,
    createdAt,
    salt,
    iv: toBase64(new Uint8Array(iv)),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
  const signature = await signText(privateJwk, canonicalJson(unsigned));
  return { ...unsigned, signature };
}

export async function decryptContactShare(
  envelope: ContactShareEnvelope,
  privateJwk: JsonWebKey,
  recipientPubkey: string,
  senderPublicJwk: JsonWebKey,
): Promise<unknown> {
  if (envelope.recipientPubkey !== recipientPubkey) {
    throw new Error("This game history was sent to a different player.");
  }

  const { signature, ...unsigned } = envelope;
  if (!(await verifyText(senderPublicJwk, canonicalJson(unsigned), signature))) {
    throw new Error("This game history could not be verified.");
  }

  const key = await deriveContactShareKey(
    privateJwk,
    senderPublicJwk,
    envelope.salt,
    envelope.senderPubkey,
    envelope.recipientPubkey,
  );
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(envelope.iv),
      additionalData: encoder.encode(contactShareAad(envelope)),
    },
    key,
    fromBase64(envelope.ciphertext),
  );
  return JSON.parse(decoder.decode(plaintext));
}
