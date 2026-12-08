import { describe, expect, it } from "vitest";
import { mintPairToken, verifyPairToken } from "./pairToken";

const SECRET = "test-secret";

describe("pair tokens", () => {
  it("mints a token that verifies for the sorted pair", () => {
    const token = mintPairToken(SECRET, "bob", "alice", 1000);
    expect(verifyPairToken(SECRET, token, "alice", "bob", Date.now())).toEqual({
      valid: true,
      fresh: true,
    });
    expect(verifyPairToken(SECRET, token, "bob", "alice", Date.now())).toEqual({
      valid: true,
      fresh: true,
    });
  });

  it("returns the same token throughout a minting window", () => {
    const first = mintPairToken(SECRET, "alice", "bob", 8000, 1000);
    const second = mintPairToken(SECRET, "alice", "bob", 8000, 1999);
    expect(second).toBe(first);
    expect(verifyPairToken(SECRET, first, "alice", "bob", 1999)).toEqual({
      valid: true,
      fresh: true,
    });
  });

  it("marks an expired token as valid but stale", () => {
    const token = mintPairToken(SECRET, "alice", "bob", 1000, 1_000);
    expect(verifyPairToken(SECRET, token, "alice", "bob", 5_000)).toEqual({
      valid: true,
      fresh: false,
    });
  });

  it("rejects a token for a different pair", () => {
    const token = mintPairToken(SECRET, "alice", "bob", 1000);
    expect(verifyPairToken(SECRET, token, "alice", "carol", Date.now())).toEqual({
      valid: false,
      fresh: false,
    });
  });

  it("rejects a token signed with a different secret", () => {
    const token = mintPairToken("other-secret", "alice", "bob", 1000);
    expect(verifyPairToken(SECRET, token, "alice", "bob")).toEqual({
      valid: false,
      fresh: false,
    });
  });

  it("rejects tampered payloads and malformed tokens", () => {
    const token = mintPairToken(SECRET, "alice", "bob", 1000);
    const [payload, signature] = token.split(".");
    const tampered = Buffer.from(
      JSON.stringify({ v: 1, a: "alice", b: "bob", exp: Number.MAX_SAFE_INTEGER }),
    ).toString("base64url");
    expect(verifyPairToken(SECRET, `${tampered}.${signature}`, "alice", "bob")).toEqual({
      valid: false,
      fresh: false,
    });
    expect(verifyPairToken(SECRET, payload, "alice", "bob")).toEqual({
      valid: false,
      fresh: false,
    });
    expect(verifyPairToken(SECRET, null, "alice", "bob")).toEqual({
      valid: false,
      fresh: false,
    });
  });
});
