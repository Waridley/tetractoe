import {
  fingerprintFromJwk,
  isKemPrivateKey,
  isKemPublicKey,
  isKemSuite,
  isSigSuite,
  publicKeyId,
  signText,
  upgradeIdentity,
  verifyKemKeyPair,
  verifyText,
  type KemKeyPair,
  type KemSuiteId,
  type SigSuiteId,
} from "@tetractoe/crypto";
import type { StoredIdentity } from "./storage";

export const PLAYER_CODE_PREFIX = "TTP1.";
const PLAYER_CODE_KIND = "tetractoe-player";
const PLAYER_CODE_VERSION = 2;
const PLAYER_CODE_TEST_TEXT = "tetractoe-player-code";
const MAX_DISPLAY_NAME_LENGTH = 60;

interface PlayerCodePayload {
  v: number;
  kind: string;
  privateJwk: JsonWebKey;
  displayName: string;
  createdAt?: string;
  sigSuite?: SigSuiteId;
  kemSuites?: KemSuiteId[];
  kem?: KemKeyPair;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(value: string): string {
  const bytes = encoder.encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): string {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return decoder.decode(bytes);
}

function compactPrivateJwk(privateJwk: JsonWebKey): JsonWebKey {
  return {
    kty: privateJwk.kty,
    crv: privateJwk.crv,
    x: privateJwk.x,
    y: privateJwk.y,
    d: privateJwk.d,
  };
}

function compactPublicJwk(privateJwk: JsonWebKey): JsonWebKey {
  return {
    kty: privateJwk.kty,
    crv: privateJwk.crv,
    x: privateJwk.x,
    y: privateJwk.y,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseKemKeyPair(value: unknown): KemKeyPair | null {
  if (!isRecord(value)) {
    return null;
  }
  if (!isKemPublicKey(value.publicKey) || !isKemPrivateKey(value.privateKey)) {
    return null;
  }
  return { publicKey: value.publicKey, privateKey: value.privateKey };
}

function parseKemSuites(value: unknown): KemSuiteId[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const suites = value.filter(isKemSuite);
  return suites.length > 0 ? suites : undefined;
}

function isP256PrivateJwk(value: unknown): value is JsonWebKey {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.kty === "EC" &&
    value.crv === "P-256" &&
    typeof value.x === "string" &&
    value.x.length > 0 &&
    typeof value.y === "string" &&
    value.y.length > 0 &&
    typeof value.d === "string" &&
    value.d.length > 0
  );
}

/**
 * A compact, copy/paste-friendly recovery secret for one player. It carries
 * only the identity, never contacts, games, or statistics.
 */
export function createPlayerCode(identity: StoredIdentity): string {
  const payload: PlayerCodePayload = {
    v: PLAYER_CODE_VERSION,
    kind: PLAYER_CODE_KIND,
    privateJwk: compactPrivateJwk(identity.privateJwk),
    displayName: identity.displayName,
    createdAt: identity.createdAt,
    sigSuite: identity.sigSuite,
    kemSuites: identity.kemSuites,
    kem: identity.kem,
  };
  return `${PLAYER_CODE_PREFIX}${toBase64Url(JSON.stringify(payload))}`;
}

export interface PasswordManagerScope {
  PasswordCredential?: new (init: {
    id: string;
    name?: string;
    password: string;
  }) => Credential;
  navigator?: {
    credentials?: {
      store?: (credential: Credential) => Promise<unknown>;
    };
  };
  document?: Document;
}

export type PlayerCodeSaveOutcome = "credential-api" | "form" | "unsupported";

export interface PlayerCodeCredential {
  id: string;
  name: string;
  password: string;
}

/**
 * The credential a password manager should store. The username is the short
 * fingerprint rather than the mutable display name: managers key logins by
 * username, so a rename would otherwise create a second entry.
 */
export function playerCodeCredential(identity: StoredIdentity): PlayerCodeCredential {
  return {
    id: identity.fingerprint,
    name: identity.displayName,
    password: createPlayerCode(identity),
  };
}

function setInputValue(input: HTMLInputElement, value: string): void {
  // Set the IDL value without touching the `value` content attribute so Firefox
  // sees `value !== defaultValue` and treats the field as user-modified.
  const descriptor =
    typeof HTMLInputElement === "undefined"
      ? undefined
      : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  if (descriptor?.set) {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
}

/**
 * Firefox captures a login synchronously when a connected form is submitted,
 * before the submit event and before any navigation. A transient form submitted
 * with `requestSubmit()` and cancelled in the submit handler therefore triggers
 * the save prompt without ever sending the player code anywhere.
 *
 * WebKit only captures on a real committing navigation, so Safari's own prompt
 * cannot be reached this way. The form is still safe there: the submit is
 * cancelled and the element is removed immediately. In-app iOS browsers that
 * observe `submit` may still offer to save it.
 */
function submitPlayerCodeForm(documentRef: Document, identity: StoredIdentity): boolean {
  const body = documentRef.body;
  if (!body) {
    return false;
  }

  const { id, name, password } = playerCodeCredential(identity);

  const form = documentRef.createElement("form");
  form.autocomplete = "on";
  form.noValidate = true;
  form.setAttribute("aria-hidden", "true");
  // Keep the form rendered but offscreen; a display:none form is ignored by
  // several password managers.
  form.style.cssText =
    "position:fixed;left:-9999px;top:0;width:300px;height:200px;pointer-events:none;";
  form.addEventListener("submit", (event) => event.preventDefault(), { once: true });

  const username = documentRef.createElement("input");
  username.type = "text";
  username.name = "username";
  username.autocomplete = "username";
  username.setAttribute("aria-label", name);
  setInputValue(username, id);

  const secret = documentRef.createElement("input");
  secret.type = "password";
  secret.name = "password";
  secret.autocomplete = "new-password";
  secret.setAttribute("aria-label", "Player code");
  setInputValue(secret, password);

  form.appendChild(username);
  form.appendChild(secret);
  body.appendChild(form);

  try {
    if (typeof form.requestSubmit !== "function") {
      return false;
    }
    form.requestSubmit();
    return true;
  } catch {
    return false;
  } finally {
    form.remove();
  }
}

/**
 * Asks the browser to offer saving the player code in its password manager.
 *
 * Chromium uses the Credential Management API. Other browsers get a transient
 * form submission, which Firefox captures synchronously without navigation.
 * Always keep the copy fallback: Safari's own prompt requires a real navigation,
 * which would send the private key to the relay, so it is deliberately not
 * attempted.
 */
export async function savePlayerCodeToPasswordManager(
  identity: StoredIdentity,
  scope: PasswordManagerScope = globalThis as unknown as PasswordManagerScope,
): Promise<PlayerCodeSaveOutcome> {
  const Constructor = scope.PasswordCredential;
  const credentials = scope.navigator?.credentials;
  const store = credentials?.store?.bind(credentials);

  if (typeof Constructor === "function" && store) {
    try {
      const { id, name, password } = playerCodeCredential(identity);
      await store(new Constructor({ id, name, password }));
      return "credential-api";
    } catch {
      return "unsupported";
    }
  }

  const documentRef =
    scope.document ?? (typeof document === "undefined" ? undefined : document);
  if (!documentRef) {
    return "unsupported";
  }

  return submitPlayerCodeForm(documentRef, identity) ? "form" : "unsupported";
}

export async function parsePlayerCode(input: string): Promise<StoredIdentity> {
  const cleaned = input.replace(/\s+/g, "");
  if (!cleaned.startsWith(PLAYER_CODE_PREFIX)) {
    throw new Error("This player code is not valid.");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(fromBase64Url(cleaned.slice(PLAYER_CODE_PREFIX.length)));
  } catch {
    throw new Error("This player code is not valid.");
  }

  if (!isRecord(payload)) {
    throw new Error("This player code is not valid.");
  }
  if (
    (payload.v !== 1 && payload.v !== PLAYER_CODE_VERSION) ||
    payload.kind !== PLAYER_CODE_KIND
  ) {
    throw new Error("This player code is not valid.");
  }
  if (!isP256PrivateJwk(payload.privateJwk)) {
    throw new Error("This player code is incomplete.");
  }
  const kem = payload.kem === undefined ? null : parseKemKeyPair(payload.kem);
  if (payload.kem !== undefined && !kem) {
    throw new Error("This player code is incomplete.");
  }
  if (kem && !(await verifyKemKeyPair(kem))) {
    throw new Error("This player code is not valid.");
  }

  const privateJwk = payload.privateJwk;
  const publicJwk = compactPublicJwk(privateJwk);

  let verified = false;
  try {
    const signature = await signText(privateJwk, PLAYER_CODE_TEST_TEXT);
    verified = await verifyText(publicJwk, PLAYER_CODE_TEST_TEXT, signature);
  } catch {
    verified = false;
  }
  if (!verified) {
    throw new Error("This player code is not valid.");
  }

  const displayName =
    typeof payload.displayName === "string" ? payload.displayName.trim() : "";
  if (!displayName) {
    throw new Error("This player code is incomplete.");
  }

  return upgradeIdentity({
    publicKeyId: publicKeyId(publicJwk),
    publicJwk,
    privateJwk: compactPrivateJwk(privateJwk),
    fingerprint: await fingerprintFromJwk(publicJwk),
    displayName: displayName.slice(0, MAX_DISPLAY_NAME_LENGTH),
    createdAt:
      typeof payload.createdAt === "string" && payload.createdAt.trim()
        ? payload.createdAt
        : new Date().toISOString(),
    ...(isSigSuite(payload.sigSuite) ? { sigSuite: payload.sigSuite } : {}),
    ...(parseKemSuites(payload.kemSuites)
      ? { kemSuites: parseKemSuites(payload.kemSuites) }
      : {}),
    ...(kem ? { kem } : {}),
  });
}
