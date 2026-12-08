import {
  canonicalJson,
  fingerprintFromJwk,
  signText,
  verifyText,
} from "@tetractoe/crypto";
import type { StoredIdentity } from "./storage";

export interface Invite {
  pk: string;
  name: string;
  exp: number;
  sig: string;
}

export interface VerifiedInvite {
  pk: string;
  name: string;
  exp: number;
  fingerprint: string;
}

const INVITE_TTL = 1000 * 60 * 60 * 24 * 7;

export async function createInvite(identity: StoredIdentity): Promise<Invite> {
  const exp = Date.now() + INVITE_TTL;
  // The signature covers only the public key and expiry. The display name rides
  // unsigned in the link for presentation; the relay never receives it.
  const sig = await signText(
    identity.privateJwk,
    canonicalJson({ pk: identity.publicKeyId, exp }),
  );
  return {
    pk: identity.publicKeyId,
    name: identity.displayName,
    exp,
    sig,
  };
}

export async function verifyInvite(invite: Invite): Promise<VerifiedInvite> {
  if (!Number.isFinite(invite.exp) || invite.exp < Date.now()) {
    throw new Error("This invite link has expired.");
  }

  let publicJwk: JsonWebKey;
  try {
    publicJwk = JSON.parse(invite.pk) as JsonWebKey;
  } catch {
    throw new Error("This invite link is not valid.");
  }
  if (!(await verifyText(publicJwk, canonicalJson({ pk: invite.pk, exp: invite.exp }), invite.sig))) {
    throw new Error("This invite link has an invalid signature.");
  }

  const fingerprint = await fingerprintFromJwk(publicJwk);
  return { pk: invite.pk, name: invite.name, exp: invite.exp, fingerprint };
}

/** The signed part of an invite, forwarded to the relay for acceptance. */
export function inviteProof(invite: Invite): { pk: string; exp: number; sig: string } {
  return { pk: invite.pk, exp: invite.exp, sig: invite.sig };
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
