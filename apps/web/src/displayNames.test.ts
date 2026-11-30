import { describe, expect, it } from "vitest";
import { generateDisplayName } from "./displayNames";

describe("generateDisplayName", () => {
  it("builds a two-word display name from the word lists", () => {
    const name = generateDisplayName();
    expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
  });

  it("does not produce the old fingerprint-based fallback", () => {
    for (let index = 0; index < 25; index += 1) {
      expect(generateDisplayName()).not.toMatch(/^Player /);
    }
  });

  it("generates a variety of names", () => {
    const names = new Set<string>();
    for (let index = 0; index < 100; index += 1) {
      names.add(generateDisplayName());
    }
    expect(names.size).toBeGreaterThan(30);
  });
});
