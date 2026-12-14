export type SigSuiteId = "es256p-v1";
export type KemSuiteId = "mlkem768-ecdh256-v1" | "ecdh256-v1";

export const DEFAULT_SIG_SUITE: SigSuiteId = "es256p-v1";
export const DEFAULT_KEM_SUITE: KemSuiteId = "ecdh256-v1";
/** Preference order. The first suite both peers support wins. */
export const KEM_SUITES: readonly KemSuiteId[] = [
  "mlkem768-ecdh256-v1",
  "ecdh256-v1",
];

/** Raw ML-KEM-768 key material, base64 encoded. The private value is a seed. */
export interface KemKeyPair {
  publicKey: string;
  privateKey: string;
}

export interface Identity {
  publicKeyId: string;
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
  fingerprint: string;
  /** Record version. Legacy identities omit it and are upgraded lazily. */
  v?: 1 | 2;
  sigSuite?: SigSuiteId;
  /** Advertised KEM suites, most preferred first. */
  kemSuites?: KemSuiteId[];
  /** Present only when the browser supports ML-KEM-768. */
  kem?: KemKeyPair;
}

export function isSigSuite(value: unknown): value is SigSuiteId {
  return value === "es256p-v1";
}

export function isKemSuite(value: unknown): value is KemSuiteId {
  return value === "mlkem768-ecdh256-v1" || value === "ecdh256-v1";
}

export function sigSuiteFor(identity: Pick<Identity, "sigSuite">): SigSuiteId {
  return isSigSuite(identity.sigSuite) ? identity.sigSuite : DEFAULT_SIG_SUITE;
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

export interface ProfileEnvelope {
  gameId: string;
  actorPubkey: string;
  ciphertext: string;
  iv: string;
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

/**
 * Parses a signing public key without trusting any of its fields. The value
 * must be the canonical compact JWK for its own key id, so a caller can use the
 * returned key directly for signature verification.
 */
export function parsePublicKeyId(value: string): JsonWebKey | null {
  try {
    const jwk = JSON.parse(value) as JsonWebKey;
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
      return null;
    }
    return publicKeyId(jwk) === value ? jwk : null;
  } catch {
    return null;
  }
}

interface SigSuite {
  id: SigSuiteId;
  importPrivate: typeof importPrivateJwk;
  importPublic: typeof importPublicJwk;
  algorithm: { name: "ECDSA"; hash: "SHA-256" };
}

const SIG_SUITE_TABLE: Record<SigSuiteId, SigSuite> = {
  "es256p-v1": {
    id: "es256p-v1",
    importPrivate: importPrivateJwk,
    importPublic: importPublicJwk,
    algorithm: { name: "ECDSA", hash: "SHA-256" },
  },
};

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
  const kem = await createKemKeyPair();
  return {
    publicKeyId: id,
    publicJwk: compactPublicJwk(publicJwk),
    privateJwk,
    fingerprint: await fingerprintFromJwk(publicJwk),
    v: 2,
    sigSuite: DEFAULT_SIG_SUITE,
    kemSuites: kem ? [...KEM_SUITES] : [DEFAULT_KEM_SUITE],
    ...(kem ? { kem } : {}),
  };
}

/**
 * Adds the v2 metadata and, when the browser supports it, a long-term ML-KEM
 * keypair. Existing signing keys and the public key string are untouched, so
 * contacts, sessions, pair tokens, and old games keep working.
 */
export async function upgradeIdentity<T extends Identity>(identity: T): Promise<T> {
  const hasKem = Boolean(
    identity.kem &&
      isKemPublicKey(identity.kem.publicKey) &&
      isKemPrivateKey(identity.kem.privateKey),
  );
  const upgradedRecord =
    identity.v === 2 &&
    isSigSuite(identity.sigSuite) &&
    Array.isArray(identity.kemSuites) &&
    identity.kemSuites.length > 0;
  // An identity first seen in a browser without ML-KEM keeps its v2 record;
  // retry the keypair on later boots so a browser update upgrades it in place.
  if (upgradedRecord && (hasKem || !(await mlKemSupported()))) {
    return identity;
  }

  const kem = hasKem ? identity.kem : await createKemKeyPair();
  return {
    ...identity,
    v: 2,
    sigSuite: DEFAULT_SIG_SUITE,
    kemSuites: kem ? [...KEM_SUITES] : [DEFAULT_KEM_SUITE],
    ...(kem ? { kem } : {}),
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

export async function signText(
  privateJwk: JsonWebKey,
  text: string,
  suite: SigSuiteId = DEFAULT_SIG_SUITE,
): Promise<string> {
  const entry = SIG_SUITE_TABLE[suite];
  const key = await entry.importPrivate(privateJwk, "ECDSA", ["sign"]);
  const signature = await crypto.subtle.sign(entry.algorithm, key, encoder.encode(text));
  return toBase64(new Uint8Array(signature));
}

export async function verifyText(
  publicJwk: JsonWebKey,
  text: string,
  signature: string,
  suite: SigSuiteId = DEFAULT_SIG_SUITE,
): Promise<boolean> {
  try {
    const entry = SIG_SUITE_TABLE[suite];
    const key = await entry.importPublic(publicJwk, "ECDSA");
    return await crypto.subtle.verify(
      entry.algorithm,
      key,
      fromBase64(signature),
      encoder.encode(text),
    );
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

export async function signEnvelope(
  envelope: Omit<MoveEnvelope, "signature">,
  privateJwk: JsonWebKey,
  suite: SigSuiteId = DEFAULT_SIG_SUITE,
): Promise<string> {
  return signText(privateJwk, envelopePayload(envelope), suite);
}

export async function verifyEnvelope(
  envelope: MoveEnvelope,
  actorPublicJwk: JsonWebKey,
  suite: SigSuiteId = DEFAULT_SIG_SUITE,
): Promise<boolean> {
  const { signature, ...payload } = envelope;
  return verifyText(actorPublicJwk, envelopePayload(payload), signature, suite);
}

export function profilePayload(profile: Omit<ProfileEnvelope, "signature">): string {
  return canonicalJson({
    gameId: profile.gameId,
    actorPubkey: profile.actorPubkey,
    ciphertext: profile.ciphertext,
    iv: profile.iv,
  });
}

export async function signProfile(
  profile: Omit<ProfileEnvelope, "signature">,
  privateJwk: JsonWebKey,
  suite: SigSuiteId = DEFAULT_SIG_SUITE,
): Promise<string> {
  return signText(privateJwk, profilePayload(profile), suite);
}

export async function verifyProfile(
  profile: ProfileEnvelope,
  actorPublicJwk: JsonWebKey,
  suite: SigSuiteId = DEFAULT_SIG_SUITE,
): Promise<boolean> {
  return verifyText(actorPublicJwk, profilePayload(profile), profile.signature, suite);
}

/** The canonical signed payload for an invite link. */
export function invitePayload(invite: { pk: string; exp: number; kem?: string }): string {
  return invite.kem
    ? canonicalJson({ pk: invite.pk, exp: invite.exp, kem: invite.kem })
    : canonicalJson({ pk: invite.pk, exp: invite.exp });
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

const ML_KEM_ALGORITHM = "ML-KEM-768";
const ML_KEM_PUBLIC_KEY_BYTES = 1184;
const ML_KEM_SEED_BYTES = 64;
const ML_KEM_CIPHERTEXT_BYTES = 1088;
const HYBRID_SECRET_BYTES = 32;
const HYBRID_KEM_DOMAIN = "tetractoe:v3:kem:mlkem768-ecdh256-v1";
const KEM_WRAP_DOMAIN = "tetractoe:v3:kem-wrap:mlkem768-ecdh256-v1";

type WrapDirection = "owner" | "peer" | "recipient";

interface KemWrappedKey {
  ciphertext: string;
  iv: string;
  wrapped: string;
}

export interface HybridKeyShare {
  v: 1;
  suite: "mlkem768-ecdh256-v1";
  /** Public key of the player who created the game and the share. */
  owner: string;
  toOwner: KemWrappedKey;
  toPeer: KemWrappedKey;
}

interface SubtleKemOperations {
  generateKey(
    algorithm: { name: string },
    extractable: boolean,
    keyUsages: string[],
  ): Promise<CryptoKeyPair>;
  encapsulateBits(
    algorithm: { name: string },
    publicKey: CryptoKey,
  ): Promise<{ sharedKey: ArrayBuffer; ciphertext: ArrayBuffer }>;
  decapsulateBits(
    algorithm: { name: string },
    privateKey: CryptoKey,
    ciphertext: BufferSource,
  ): Promise<ArrayBuffer>;
  exportKey(format: string, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey>;
  importKey(
    format: string,
    keyData: BufferSource,
    algorithm: { name: string },
    extractable: boolean,
    keyUsages: string[],
  ): Promise<CryptoKey>;
}

function kemOperations(): SubtleKemOperations {
  return crypto.subtle as unknown as SubtleKemOperations;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function decodedByteLength(value: unknown): number | null {
  if (typeof value !== "string") {
    return null;
  }
  try {
    return fromBase64(value).byteLength;
  } catch {
    return null;
  }
}

export function isKemPublicKey(value: unknown): value is string {
  return decodedByteLength(value) === ML_KEM_PUBLIC_KEY_BYTES;
}

export function isKemPrivateKey(value: unknown): value is string {
  return decodedByteLength(value) === ML_KEM_SEED_BYTES;
}

let mlKemSupport: Promise<boolean> | null = null;

/** Feature detection is cached; `SubtleCrypto.supports` is not portable yet. */
export function mlKemSupported(): Promise<boolean> {
  mlKemSupport ??= detectMlKem();
  return mlKemSupport;
}

async function detectMlKem(): Promise<boolean> {
  const subtle = kemOperations();
  if (
    typeof subtle.encapsulateBits !== "function" ||
    typeof subtle.decapsulateBits !== "function"
  ) {
    return false;
  }
  try {
    const pair = await subtle.generateKey(
      { name: ML_KEM_ALGORITHM },
      true,
      ["encapsulateBits", "decapsulateBits"],
    );
    const publicKey = await subtle.exportKey("raw-public", pair.publicKey);
    const seed = await subtle.exportKey("raw-seed", pair.privateKey);
    return (
      publicKey instanceof ArrayBuffer &&
      seed instanceof ArrayBuffer &&
      publicKey.byteLength === ML_KEM_PUBLIC_KEY_BYTES &&
      seed.byteLength === ML_KEM_SEED_BYTES
    );
  } catch {
    return false;
  }
}

/** Returns null when this browser cannot create ML-KEM keys. */
export async function createKemKeyPair(): Promise<KemKeyPair | null> {
  if (!(await mlKemSupported())) {
    return null;
  }
  try {
    const subtle = kemOperations();
    const pair = await subtle.generateKey(
      { name: ML_KEM_ALGORITHM },
      true,
      ["encapsulateBits", "decapsulateBits"],
    );
    const publicKey = await subtle.exportKey("raw-public", pair.publicKey);
    const seed = await subtle.exportKey("raw-seed", pair.privateKey);
    if (
      !(publicKey instanceof ArrayBuffer) ||
      !(seed instanceof ArrayBuffer) ||
      publicKey.byteLength !== ML_KEM_PUBLIC_KEY_BYTES ||
      seed.byteLength !== ML_KEM_SEED_BYTES
    ) {
      return null;
    }
    return {
      publicKey: toBase64(new Uint8Array(publicKey)),
      privateKey: toBase64(new Uint8Array(seed)),
    };
  } catch {
    return null;
  }
}

function wrapAad(direction: WrapDirection): string {
  return `${KEM_WRAP_DOMAIN}:${direction}`;
}

function equalBytes(first: Uint8Array, second: Uint8Array): boolean {
  if (first.byteLength !== second.byteLength) {
    return false;
  }
  let equal = 0;
  for (let index = 0; index < first.byteLength; index += 1) {
    equal |= first[index] ^ second[index];
  }
  return equal === 0;
}

/** A full encapsulate/decapsulate round trip, used to validate recovery codes. */
export async function verifyKemKeyPair(kem: KemKeyPair): Promise<boolean> {
  if (!isKemPublicKey(kem.publicKey) || !isKemPrivateKey(kem.privateKey)) {
    return false;
  }
  try {
    const subtle = kemOperations();
    const publicKey = await importKemPublicKey(kem.publicKey);
    const encapsulated = await subtle.encapsulateBits(
      { name: ML_KEM_ALGORITHM },
      publicKey,
    );
    const privateKey = await importKemPrivateKey(kem.privateKey);
    const decapsulated = await subtle.decapsulateBits(
      { name: ML_KEM_ALGORITHM },
      privateKey,
      encapsulated.ciphertext,
    );
    return equalBytes(
      new Uint8Array(encapsulated.sharedKey),
      new Uint8Array(decapsulated),
    );
  } catch {
    return false;
  }
}

async function importKemPublicKey(publicKeyBase64: string): Promise<CryptoKey> {
  return kemOperations().importKey(
    "raw-public",
    fromBase64(publicKeyBase64),
    { name: ML_KEM_ALGORITHM },
    true,
    ["encapsulateBits"],
  );
}

async function importKemPrivateKey(seedBase64: string): Promise<CryptoKey> {
  return kemOperations().importKey(
    "raw-seed",
    fromBase64(seedBase64),
    { name: ML_KEM_ALGORITHM },
    true,
    ["decapsulateBits"],
  );
}

async function deriveWrapKey(
  sharedSecret: ArrayBuffer,
  direction: WrapDirection,
): Promise<CryptoKey> {
  const hkdfKey = await crypto.subtle.importKey(
    "raw",
    sharedSecret,
    { name: "HKDF" },
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encoder.encode(wrapAad(direction)),
    },
    hkdfKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function wrapSecret(
  publicKeyBase64: string,
  secret: Uint8Array<ArrayBuffer>,
  direction: WrapDirection,
): Promise<KemWrappedKey> {
  const subtle = kemOperations();
  const publicKey = await importKemPublicKey(publicKeyBase64);
  const encapsulated = await subtle.encapsulateBits(
    { name: ML_KEM_ALGORITHM },
    publicKey,
  );
  const key = await deriveWrapKey(encapsulated.sharedKey, direction);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: encoder.encode(wrapAad(direction)),
    },
    key,
    secret,
  );
  return {
    ciphertext: toBase64(new Uint8Array(encapsulated.ciphertext)),
    iv: toBase64(iv),
    wrapped: toBase64(new Uint8Array(wrapped)),
  };
}

async function unwrapSecret(
  privateSeedBase64: string,
  wrapped: KemWrappedKey,
  direction: WrapDirection,
): Promise<Uint8Array<ArrayBuffer>> {
  const subtle = kemOperations();
  const privateKey = await importKemPrivateKey(privateSeedBase64);
  const shared = await subtle.decapsulateBits(
    { name: ML_KEM_ALGORITHM },
    privateKey,
    fromBase64(wrapped.ciphertext),
  );
  const key = await deriveWrapKey(shared, direction);
  const secret = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(wrapped.iv),
      additionalData: encoder.encode(wrapAad(direction)),
    },
    key,
    fromBase64(wrapped.wrapped),
  );
  const bytes = new Uint8Array(secret);
  if (bytes.byteLength !== HYBRID_SECRET_BYTES) {
    throw new Error("This game key has an unexpected length.");
  }
  return bytes;
}

function isWrappedKey(value: unknown): value is KemWrappedKey {
  if (!isRecord(value)) {
    return false;
  }
  return (
    decodedByteLength(value.ciphertext) === ML_KEM_CIPHERTEXT_BYTES &&
    decodedByteLength(value.iv) === 12 &&
    (decodedByteLength(value.wrapped) ?? 0) >= 16
  );
}

export function parseHybridKeyShare(value: string): HybridKeyShare | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  if (parsed.v !== 1 || parsed.suite !== "mlkem768-ecdh256-v1") {
    return null;
  }
  if (typeof parsed.owner !== "string" || !parsed.owner) {
    return null;
  }
  if (!isWrappedKey(parsed.toOwner) || !isWrappedKey(parsed.toPeer)) {
    return null;
  }
  return {
    v: 1,
    suite: "mlkem768-ecdh256-v1",
    owner: parsed.owner,
    toOwner: parsed.toOwner,
    toPeer: parsed.toPeer,
  };
}

function concatBytes(
  first: Uint8Array<ArrayBuffer>,
  second: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(first.byteLength + second.byteLength);
  result.set(first, 0);
  result.set(second, first.byteLength);
  return result;
}

/**
 * Encapsulates a random 32-byte secret for both participants and returns the
 * opaque metadata stored with the game. The secret is wrapped to the creator
 * and to the peer, so either side can re-derive the game key later from its
 * long-term ML-KEM key. ML-KEM ciphertexts are public; the wrapped secret is
 * not recoverable without one of the two private KEM keys.
 */
export async function createHybridKeyShare(
  owner: Pick<Identity, "publicKeyId" | "kem">,
  peerKemPublicKey: string,
): Promise<string | null> {
  if (!owner.kem || !isKemPublicKey(owner.kem.publicKey) || !isKemPublicKey(peerKemPublicKey)) {
    return null;
  }
  if (!(await mlKemSupported())) {
    return null;
  }
  const secret = crypto.getRandomValues(new Uint8Array(HYBRID_SECRET_BYTES));
  const toOwner = await wrapSecret(owner.kem.publicKey, secret, "owner");
  const toPeer = await wrapSecret(peerKemPublicKey, secret, "peer");
  const share: HybridKeyShare = {
    v: 1,
    suite: "mlkem768-ecdh256-v1",
    owner: owner.publicKeyId,
    toOwner,
    toPeer,
  };
  return JSON.stringify(share);
}

export function hybridGameKeyInfo(gameId: string): string {
  return `${HYBRID_KEM_DOMAIN}:${gameId}`;
}

/**
 * Derives the hybrid game key from ECDH plus the ML-KEM-wrapped per-game
 * secret. A tampered share fails closed: the wrong KEM private key produces a
 * wrong wrapping key, so AES-GCM rejects it.
 */
export async function deriveHybridGameKey(
  identity: Pick<Identity, "publicKeyId" | "privateJwk" | "kem">,
  peerPublicJwk: JsonWebKey,
  keyShare: string,
  gameSaltBase64: string,
  gameId: string,
): Promise<CryptoKey> {
  const share = parseHybridKeyShare(keyShare);
  if (!share) {
    throw new Error("This game's key is not readable.");
  }
  if (!identity.kem || !identity.kem.privateKey) {
    throw new Error("This player code does not include the newer game key.");
  }

  const direction: WrapDirection =
    share.owner === identity.publicKeyId ? "owner" : "peer";
  const wrapped = direction === "owner" ? share.toOwner : share.toPeer;
  const secret = await unwrapSecret(identity.kem.privateKey, wrapped, direction);
  const ecdh = await deriveSharedSecret(identity.privateJwk, peerPublicJwk);
  const hkdfKey = await crypto.subtle.importKey(
    "raw",
    concatBytes(ecdh, secret),
    { name: "HKDF" },
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: fromBase64(gameSaltBase64),
      info: encoder.encode(hybridGameKeyInfo(gameId)),
    },
    hkdfKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export interface ContactShareEnvelope {
  version: 1 | 2;
  kind: "tetractoe-contact-share";
  senderPubkey: string;
  senderName: string;
  recipientPubkey: string;
  createdAt: string;
  salt: string;
  iv: string;
  ciphertext: string;
  /** Present on version 2 hybrid shares. */
  suite?: "mlkem768-ecdh256-v1";
  kem?: KemWrappedKey;
  signature: string;
}

const CONTACT_SHARE_DOMAIN = "tetractoe:v1:contact-share";
const CONTACT_SHARE_HYBRID_DOMAIN =
  "tetractoe:v3:contact-share:mlkem768-ecdh256-v1";

function contactShareInfo(
  senderPubkey: string,
  recipientPubkey: string,
  hybrid = false,
): string {
  const domain = hybrid ? CONTACT_SHARE_HYBRID_DOMAIN : CONTACT_SHARE_DOMAIN;
  return `${domain}:${senderPubkey}:${recipientPubkey}`;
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
  hybridSecret?: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
  const shared = await deriveSharedSecret(privateJwk, peerPublicJwk);
  const input = hybridSecret ? concatBytes(shared, hybridSecret) : shared;
  const hkdfKey = await crypto.subtle.importKey("raw", input, { name: "HKDF" }, false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: fromBase64(saltBase64),
      info: encoder.encode(
        contactShareInfo(senderPubkey, recipientPubkey, Boolean(hybridSecret)),
      ),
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
  recipientKemPublicKey?: string | null,
): Promise<ContactShareEnvelope> {
  const salt = randomBase64();
  const createdAt = new Date().toISOString();

  // One-way export: only the recipient needs to re-derive the key. A single
  // ML-KEM wrap transports a random secret alongside the ECDH secret.
  const hybrid =
    Boolean(recipientKemPublicKey) &&
    isKemPublicKey(recipientKemPublicKey) &&
    (await mlKemSupported());
  let kem: KemWrappedKey | undefined;
  let hybridSecret: Uint8Array<ArrayBuffer> | undefined;
  if (hybrid) {
    hybridSecret = crypto.getRandomValues(new Uint8Array(HYBRID_SECRET_BYTES));
    kem = await wrapSecret(recipientKemPublicKey!, hybridSecret, "recipient");
  }

  const version: 1 | 2 = hybrid ? 2 : 1;
  const key = await deriveContactShareKey(
    privateJwk,
    recipientPublicJwk,
    salt,
    senderPubkey,
    recipientPubkey,
    hybridSecret,
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: encoder.encode(
        contactShareAad({
          version,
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
    version,
    kind: "tetractoe-contact-share" as const,
    senderPubkey,
    senderName,
    recipientPubkey,
    createdAt,
    salt,
    iv: toBase64(new Uint8Array(iv)),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
    ...(hybrid && kem
      ? { suite: "mlkem768-ecdh256-v1" as const, kem }
      : {}),
  };
  const signature = await signText(privateJwk, canonicalJson(unsigned));
  return { ...unsigned, signature };
}

export async function decryptContactShare(
  envelope: ContactShareEnvelope,
  privateJwk: JsonWebKey,
  recipientPubkey: string,
  senderPublicJwk: JsonWebKey,
  recipientKem?: KemKeyPair,
): Promise<unknown> {
  if (envelope.recipientPubkey !== recipientPubkey) {
    throw new Error("This game history was sent to a different player.");
  }

  const { signature, ...unsigned } = envelope;
  if (!(await verifyText(senderPublicJwk, canonicalJson(unsigned), signature))) {
    throw new Error("This game history could not be verified.");
  }

  const hybrid =
    envelope.version === 2 &&
    envelope.suite === "mlkem768-ecdh256-v1" &&
    isWrappedKey(envelope.kem);
  let hybridSecret: Uint8Array<ArrayBuffer> | undefined;
  if (hybrid) {
    if (!recipientKem || !isKemPrivateKey(recipientKem.privateKey)) {
      throw new Error("This player code does not include the newer game key.");
    }
    hybridSecret = await unwrapSecret(
      recipientKem.privateKey,
      envelope.kem!,
      "recipient",
    );
  }

  const key = await deriveContactShareKey(
    privateJwk,
    senderPublicJwk,
    envelope.salt,
    envelope.senderPubkey,
    envelope.recipientPubkey,
    hybridSecret,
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
