import {
  fingerprintFromJwk,
  publicKeyId,
  signText,
  verifyText,
} from "@tetractoe/crypto";
import type { StoredIdentity } from "./storage";

export const PLAYER_CODE_PREFIX = "TTP1.";
const PLAYER_CODE_KIND = "tetractoe-player";
const PLAYER_CODE_VERSION = 1;
const PLAYER_CODE_TEST_TEXT = "tetractoe-player-code";
const MAX_DISPLAY_NAME_LENGTH = 60;

interface PlayerCodePayload {
  v: number;
  kind: string;
  privateJwk: JsonWebKey;
  displayName: string;
  createdAt?: string;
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
  };
  return `${PLAYER_CODE_PREFIX}${toBase64Url(JSON.stringify(payload))}`;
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
  if (payload.v !== PLAYER_CODE_VERSION || payload.kind !== PLAYER_CODE_KIND) {
    throw new Error("This player code is not valid.");
  }
  if (!isP256PrivateJwk(payload.privateJwk)) {
    throw new Error("This player code is incomplete.");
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

  return {
    publicKeyId: publicKeyId(publicJwk),
    publicJwk,
    privateJwk: compactPrivateJwk(privateJwk),
    fingerprint: await fingerprintFromJwk(publicJwk),
    displayName: displayName.slice(0, MAX_DISPLAY_NAME_LENGTH),
    createdAt:
      typeof payload.createdAt === "string" && payload.createdAt.trim()
        ? payload.createdAt
        : new Date().toISOString(),
  };
}
