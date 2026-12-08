import { createHmac, timingSafeEqual } from "node:crypto";
import { canonicalJson } from "@tetractoe/crypto";

interface PairTokenPayload {
  v: number;
  a: string;
  b: string;
  exp: number;
}

export interface PairTokenVerification {
  valid: boolean;
  fresh: boolean;
}

function sortedPair(playerA: string, playerB: string): [string, string] {
  return playerA < playerB ? [playerA, playerB] : [playerB, playerA];
}

function safeEqualBase64Url(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }
  try {
    return timingSafeEqual(
      Buffer.from(left, "base64url"),
      Buffer.from(right, "base64url"),
    );
  } catch {
    return false;
  }
}

export function mintPairToken(
  secret: string,
  playerA: string,
  playerB: string,
  ttlMs: number,
  now = Date.now(),
): string {
  const [a, b] = sortedPair(playerA, playerB);
  const payload = canonicalJson({ v: 1, a, b, exp: now + ttlMs });
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${Buffer.from(payload, "utf8").toString("base64url")}.${signature}`;
}

export function verifyPairToken(
  secret: string,
  token: unknown,
  actor: string,
  peer: string,
  now = Date.now(),
): PairTokenVerification {
  if (typeof token !== "string" || token.length === 0) {
    return { valid: false, fresh: false };
  }

  const separator = token.indexOf(".");
  if (separator <= 0 || separator === token.length - 1) {
    return { valid: false, fresh: false };
  }

  const payloadPart = token.slice(0, separator);
  const signaturePart = token.slice(separator + 1);

  let payloadText: string;
  try {
    payloadText = Buffer.from(payloadPart, "base64url").toString("utf8");
  } catch {
    return { valid: false, fresh: false };
  }

  const expected = createHmac("sha256", secret).update(payloadText).digest("base64url");
  if (!safeEqualBase64Url(signaturePart, expected)) {
    return { valid: false, fresh: false };
  }

  let payload: PairTokenPayload;
  try {
    payload = JSON.parse(payloadText) as PairTokenPayload;
  } catch {
    return { valid: false, fresh: false };
  }

  if (payload.v !== 1) {
    return { valid: false, fresh: false };
  }
  if (typeof payload.a !== "string" || typeof payload.b !== "string") {
    return { valid: false, fresh: false };
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    return { valid: false, fresh: false };
  }

  const [a, b] = sortedPair(actor, peer);
  if (payload.a !== a || payload.b !== b) {
    return { valid: false, fresh: false };
  }

  return { valid: true, fresh: payload.exp > now };
}
