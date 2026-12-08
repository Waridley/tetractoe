import { describe, expect, it } from "vitest";
import { meetsDifficulty, sha256Hex, solveWork } from "./index";

const NIST_VECTORS: Array<[string, string]> = [
  [
    "",
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  ],
  [
    "abc",
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  ],
  [
    "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
  ],
  [
    "The quick brown fox jumps over the lazy dog",
    "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592",
  ],
];

describe("sha256", () => {
  it("matches the NIST SHA-256 test vectors", () => {
    for (const [input, expected] of NIST_VECTORS) {
      expect(sha256Hex(input)).toBe(expected);
    }
  });

  it("handles messages that cross a block boundary", () => {
    const input = "x".repeat(65);
    expect(sha256Hex(input)).toBe(sha256Hex(input));
    expect(sha256Hex(input)).not.toBe(sha256Hex(input.slice(0, 64)));
  });
});

describe("difficulty", () => {
  it("counts leading zero hex digits", () => {
    expect(meetsDifficulty("0abc", 1)).toBe(true);
    expect(meetsDifficulty("00abc", 2)).toBe(true);
    expect(meetsDifficulty("0abc", 2)).toBe(false);
    expect(meetsDifficulty("12345", 0)).toBe(true);
    expect(meetsDifficulty("12345", -1)).toBe(false);
  });
});

describe("proof of work", () => {
  it("returns a nonce whose hash meets the difficulty", () => {
    for (const difficulty of [0, 1, 2, 3]) {
      const challenge = `challenge-${difficulty}`;
      const nonce = solveWork(challenge, difficulty);
      expect(meetsDifficulty(sha256Hex(`${challenge}:${nonce}`), difficulty)).toBe(true);
    }
  });

  it("rejects malformed input", () => {
    expect(() => solveWork("", 1)).toThrow(TypeError);
    expect(() => solveWork("challenge", -1)).toThrow(RangeError);
    expect(() => solveWork("challenge", 65)).toThrow(RangeError);
  });

  it("stops when aborted", () => {
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      solveWork("challenge", 5, { signal: controller.signal }),
    ).toThrow(/Aborted/);
  });
});
