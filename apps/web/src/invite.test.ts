import { describe, expect, it } from "vitest";
import { canonicalJson, createIdentity, signText } from "@tetractoe/crypto";
import { createInvite, inviteProof, verifyInvite } from "./invite";
import type { StoredIdentity } from "./storage";

async function alice(): Promise<StoredIdentity> {
  const identity = await createIdentity();
  return {
    ...identity,
    displayName: "Alice",
    createdAt: "2026-01-01T00:00:00Z",
  };
}

describe("invite links", () => {
  it("signs only the key and expiry, leaving the name cosmetic", async () => {
    const identity = await alice();
    const invite = await createInvite(identity);

    expect(invite.pk).toBe(identity.publicKeyId);
    expect(invite.name).toBe("Alice");
    expect(invite.exp).toBeGreaterThan(Date.now());

    // Changing the unsigned display name does not affect verification.
    const renamed = { ...invite, name: "Someone else" };
    const verified = await verifyInvite(renamed);
    expect(verified.pk).toBe(identity.publicKeyId);
    expect(verified.name).toBe("Someone else");
  });

  it("rejects an expired invite", async () => {
    const identity = await alice();
    const invite = { ...(await createInvite(identity)), exp: Date.now() - 1 };
    await expect(verifyInvite(invite)).rejects.toThrow(/expired/);
  });

  it("rejects a tampered signature", async () => {
    const identity = await alice();
    const invite = await createInvite(identity);
    const tampered = { ...invite, sig: invite.sig.slice(0, -2) + "AA" };
    await expect(verifyInvite(tampered)).rejects.toThrow(/invalid signature/);
  });

  it("rejects an invite whose public key is invalid", async () => {
    const identity = await alice();
    const invite = { ...(await createInvite(identity)), pk: "not a key" };
    await expect(verifyInvite(invite)).rejects.toThrow(/not valid/);
  });

  it("exposes exactly the signed proof for relay acceptance", async () => {
    const identity = await alice();
    const invite = await createInvite(identity);
    expect(inviteProof(invite)).toEqual({
      pk: invite.pk,
      exp: invite.exp,
      sig: invite.sig,
      ...(invite.kem ? { kem: invite.kem } : {}),
    });
  });

  it("advertises the ML-KEM public key inside the signature", async () => {
    const identity = await alice();
    if (!identity.kem) {
      return;
    }
    const invite = await createInvite(identity);
    expect(invite.kem).toBe(identity.kem.publicKey);
    expect((await verifyInvite(invite)).kem).toBe(identity.kem.publicKey);

    const first = invite.kem![0] === "A" ? "B" : "A";
    const tampered = { ...invite, kem: first + invite.kem!.slice(1) };
    await expect(verifyInvite(tampered)).rejects.toThrow(/invalid signature/);
  });

  it("still accepts invites signed without a KEM public key", async () => {
    const identity = await alice();
    const exp = Date.now() + 60_000;
    const sig = await signText(
      identity.privateJwk,
      canonicalJson({ pk: identity.publicKeyId, exp }),
    );
    const invite = {
      pk: identity.publicKeyId,
      name: "Alice",
      exp,
      sig,
    };
    const verified = await verifyInvite(invite);
    expect(verified.pk).toBe(identity.publicKeyId);
    expect(verified.kem).toBeUndefined();
  });

  it("uses the requested lifetime", async () => {
    const identity = await alice();
    for (const days of [1, 7, 30]) {
      const before = Date.now();
      const invite = await createInvite(identity, days * 24 * 60 * 60 * 1000);
      const dayMs = 24 * 60 * 60 * 1000;
      expect(invite.exp).toBeGreaterThanOrEqual(before + days * dayMs);
      expect(invite.exp).toBeLessThanOrEqual(Date.now() + days * dayMs);
    }
  });

  it("defaults to seven days", async () => {
    const identity = await alice();
    const before = Date.now();
    const invite = await createInvite(identity);
    const dayMs = 24 * 60 * 60 * 1000;
    expect(invite.exp).toBeGreaterThanOrEqual(before + 7 * dayMs);
    expect(invite.exp).toBeLessThanOrEqual(Date.now() + 7 * dayMs);
  });

  it("rejects a lifetime beyond the supported maximum", async () => {
    const identity = await alice();
    await expect(
      createInvite(identity, 91 * 24 * 60 * 60 * 1000),
    ).rejects.toThrow(/not available/);
  });
});
