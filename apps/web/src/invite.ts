import {
  canonicalJson,
  fingerprintFromJwk,
  signText,
  verifyText,
} from "@tetralattice/crypto";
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
  const payload = {
    pk: identity.publicKeyId,
    name: identity.displayName,
    exp,
  };
  const sig = await signText(identity.privateJwk, canonicalJson(payload));
  return { ...payload, sig };
}

export async function verifyInvite(invite: Invite): Promise<VerifiedInvite> {
  if (!Number.isFinite(invite.exp) || invite.exp < Date.now()) {
    throw new Error("This invite link has expired.");
  }

  const payload = {
    pk: invite.pk,
    name: invite.name,
    exp: invite.exp,
  };

  const publicJwk = JSON.parse(invite.pk) as JsonWebKey;
  if (!(await verifyText(publicJwk, canonicalJson(payload), invite.sig))) {
    throw new Error("This invite link has an invalid signature.");
  }

  const fingerprint = await fingerprintFromJwk(publicJwk);
  return { pk: invite.pk, name: invite.name, exp: invite.exp, fingerprint };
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
