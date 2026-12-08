import { describe, expect, it } from "vitest";
import { createIdentity } from "@tetractoe/crypto";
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
    });
  });
});
