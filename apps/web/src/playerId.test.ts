import { describe, expect, it } from "vitest";
import {
  displayNameKey,
  duplicateDisplayNameKeys,
  shortPlayerId,
} from "./playerId";

describe("shortPlayerId", () => {
  it("uses the final four characters of the public key material", () => {
    const pubkey = JSON.stringify({
      crv: "P-256",
      kty: "EC",
      x: "abcdefghijklmnop",
      y: "qrstuvwxyz",
    });

    expect(shortPlayerId(pubkey)).toBe("mnop");
  });

  it("falls back to the raw identifier for malformed keys", () => {
    expect(shortPlayerId("not-a-json-key-1234")).toBe("1234");
  });
});

describe("duplicateDisplayNameKeys", () => {
  it("finds names that repeat after trimming and case folding", () => {
    const duplicates = duplicateDisplayNameKeys([
      { name: "Ada" },
      { name: " ada " },
      { name: "Bo" },
    ]);

    expect(duplicates.has(displayNameKey("Ada"))).toBe(true);
    expect(duplicates.has(displayNameKey("Bo"))).toBe(false);
  });

  it("returns no duplicate keys when every name is unique", () => {
    const duplicates = duplicateDisplayNameKeys([
      { name: "Ada" },
      { name: "Bo" },
      { name: "Cy" },
    ]);

    expect(duplicates.size).toBe(0);
  });
});
