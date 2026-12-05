import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const sourceRoot = dirname(fileURLToPath(import.meta.url));

function componentFiles(): string[] {
  return readdirSync(join(sourceRoot, "components"))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => join(sourceRoot, "components", name));
}

describe("UI stability conventions", () => {
  it("does not reintroduce a standalone throbber outside the persistent status primitives", () => {
    const offenders = [...componentFiles(), join(sourceRoot, "App.tsx")].filter((file) => {
      const source = readFileSync(file, "utf8");
      return /from\s+["'][^"']*Throbber["']/.test(source) || /<Throbber\b/.test(source);
    });

    expect(offenders).toEqual([]);
  });
});
