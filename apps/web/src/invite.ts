import {
  canonicalJson,
  fingerprintFromJwk,
  isKemPublicKey,
  signText,
  verifyText,
} from "@tetractoe/crypto";
import type { StoredIdentity } from "./storage";

export interface Invite {
  pk: string;
  name: string;
  exp: number;
  sig: string;
  /** Optional ML-KEM-768 public key advertised for future games. */
  kem?: string;
}

export interface VerifiedInvite {
  pk: string;
  name: string;
  exp: number;
  fingerprint: string;
  kem?: string;
}

function signedInvitePayload(
  invite: Pick<Invite, "pk" | "exp" | "kem">,
): string {
  return invite.kem
    ? canonicalJson({ pk: invite.pk, exp: invite.exp, kem: invite.kem })
    : canonicalJson({ pk: invite.pk, exp: invite.exp });
}

const DAY_MS = 1000 * 60 * 60 * 24;

export const INVITE_TTL_OPTIONS = [
  { days: 1, label: "1 day" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;

export const DEFAULT_INVITE_TTL_DAYS = 7;
/** Matches the relay's default maximum invite lifetime. */
export const MAX_INVITE_TTL_DAYS = 90;

const DEFAULT_INVITE_TTL = DEFAULT_INVITE_TTL_DAYS * DAY_MS;
const MAX_INVITE_TTL = MAX_INVITE_TTL_DAYS * DAY_MS;

export async function createInvite(
  identity: StoredIdentity,
  ttlMs: number = DEFAULT_INVITE_TTL,
): Promise<Invite> {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_INVITE_TTL) {
    throw new Error("That invite duration is not available.");
  }
  const exp = Date.now() + ttlMs;
  const kem = identity.kem?.publicKey;
  // The signature covers the public key, expiry, and optional KEM public key.
  // The display name rides unsigned in the link for presentation; the relay
  // never receives it.
  const invite: Invite = {
    pk: identity.publicKeyId,
    name: identity.displayName,
    exp,
    sig: await signText(
      identity.privateJwk,
      signedInvitePayload({ pk: identity.publicKeyId, exp, kem }),
    ),
    ...(kem ? { kem } : {}),
  };
  return invite;
}

export async function verifyInvite(invite: Invite): Promise<VerifiedInvite> {
  if (!Number.isFinite(invite.exp) || invite.exp < Date.now()) {
    throw new Error("This invite link has expired.");
  }

  if (invite.kem !== undefined && !isKemPublicKey(invite.kem)) {
    throw new Error("This invite link is not valid.");
  }

  let publicJwk: JsonWebKey;
  try {
    publicJwk = JSON.parse(invite.pk) as JsonWebKey;
  } catch {
    throw new Error("This invite link is not valid.");
  }
  if (!(await verifyText(publicJwk, signedInvitePayload(invite), invite.sig))) {
    throw new Error("This invite link has an invalid signature.");
  }

  const fingerprint = await fingerprintFromJwk(publicJwk);
  return {
    pk: invite.pk,
    name: invite.name,
    exp: invite.exp,
    fingerprint,
    ...(invite.kem ? { kem: invite.kem } : {}),
  };
}

/** The signed part of an invite, forwarded to the relay for acceptance. */
export function inviteProof(invite: Invite): {
  pk: string;
  exp: number;
  sig: string;
  kem?: string;
} {
  return {
    pk: invite.pk,
    exp: invite.exp,
    sig: invite.sig,
    ...(invite.kem ? { kem: invite.kem } : {}),
  };
}

export function inviteUrl(invite: Invite): string {
  return `${window.location.origin}/?join=${encodeURIComponent(JSON.stringify(invite))}`;
}

export function parseInviteFromLocation(): Invite | null {
  const value = new URLSearchParams(window.location.search).get("join");
  if (!value) {
    return null;
  }
  try {
    return JSON.parse(value) as Invite;
  } catch {
    return null;
  }
}
