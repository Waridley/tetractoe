import { existsSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distEntry = path.join(root, "apps/web/dist/index.html");

const watched = [
  "apps/web/index.html",
  "apps/web/package.json",
  "apps/web/tsconfig.json",
  "apps/web/vite.config.ts",
  "package.json",
  "package-lock.json",
  "packages/crypto/package.json",
  "packages/crypto/src",
  "packages/pow/package.json",
  "packages/pow/src",
  "packages/rules/package.json",
  "packages/rules/src",
  "apps/web/public",
  "apps/web/src",
];

function newestMtime(target) {
  if (!existsSync(target)) return 0;
  const stats = statSync(target);
  if (!stats.isDirectory()) return stats.mtimeMs;

  return readdirSync(target).reduce((newest, entry) => {
    return Math.max(newest, newestMtime(path.join(target, entry)));
  }, stats.mtimeMs);
}

const newestSource = Math.max(...watched.map((entry) => newestMtime(path.join(root, entry))));
const buildTime = existsSync(distEntry) ? statSync(distEntry).mtimeMs : 0;

if (buildTime >= newestSource) {
  console.log("Web build is up to date.");
  process.exit(0);
}

console.log("Web build is missing or stale; building before e2e.");
const result = spawnSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
process.exit(result.status ?? 1);
