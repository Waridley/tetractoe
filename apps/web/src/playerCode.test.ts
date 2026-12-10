import { describe, expect, it } from "vitest";
import { createIdentity } from "@tetractoe/crypto";
import { createPlayerCode, parsePlayerCode } from "./playerCode";
import type { StoredIdentity } from "./storage";

async function identity(displayName = "Alice"): Promise<StoredIdentity> {
  const created = await createIdentity();
  return {
    ...created,
    displayName,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("player code", () => {
  it("round-trips the identity without contacts or games", async () => {
    const alice = await identity();
    const code = createPlayerCode(alice);
    expect(code.startsWith("TTP1.")).toBe(true);

    const restored = await parsePlayerCode(code);
    expect(restored.publicKeyId).toBe(alice.publicKeyId);
    expect(restored.fingerprint).toBe(alice.fingerprint);
    expect(restored.displayName).toBe("Alice");
    expect(restored.createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(restored.publicJwk).toEqual(alice.publicJwk);
    expect(restored.privateJwk.d).toBe(alice.privateJwk.d);
  });

  it("accepts surrounding whitespace and line breaks", async () => {
    const alice = await identity();
    const code = createPlayerCode(alice);
    const padded = `\n  ${code.slice(0, 20)}\n${code.slice(20)}  \n`;
    const restored = await parsePlayerCode(padded);
    expect(restored.publicKeyId).toBe(alice.publicKeyId);
  });

  it("round-trips Unicode display names", async () => {
    const alice = await identity("Ålice 龍");
    const restored = await parsePlayerCode(createPlayerCode(alice));
    expect(restored.displayName).toBe("Ålice 龍");
  });

  it("rejects a wrong prefix, truncation, and malformed payloads", async () => {
    const alice = await identity();
    const code = createPlayerCode(alice);

    await expect(parsePlayerCode(code.replace("TTP1.", "TTP2."))).rejects.toThrow(
      /not valid/,
    );
    await expect(parsePlayerCode(code.slice(0, code.length - 10))).rejects.toThrow(
      /not valid|incomplete/,
    );
    await expect(parsePlayerCode("TTP1.not-base64!!")).rejects.toThrow(/not valid/);
  });

  it("rejects a tampered private key", async () => {
    const alice = await identity();
    const payload = JSON.parse(
      Buffer.from(
        createPlayerCode(alice).slice("TTP1.".length),
        "base64url",
      ).toString("utf8"),
    );
    payload.privateJwk.d = payload.privateJwk.x;
    const tampered = `TTP1.${Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    )}`;
    await expect(parsePlayerCode(tampered)).rejects.toThrow(/not valid/);
  });

  it("rejects an incomplete payload", async () => {
    const payload = {
      v: 1,
      kind: "tetractoe-player",
      privateJwk: { kty: "EC", crv: "P-256", x: "x" },
      displayName: "Alice",
    };
    const code = `TTP1.${Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    )}`;
    await expect(parsePlayerCode(code)).rejects.toThrow(/incomplete/);
  });
});
