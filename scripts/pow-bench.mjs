import { meetsDifficulty, sha256Hex } from "@tetractoe/pow";

const difficulties = process.argv.slice(2).map(Number).filter((value) => Number.isInteger(value) && value >= 0);
const targets = difficulties.length > 0 ? difficulties : [3, 4, 5, 6];

const sample = "benchmark-sample";
const throughputStart = performance.now();
const samples = 200_000;
for (let index = 0; index < samples; index += 1) {
  sha256Hex(`${sample}:${index}`);
}
const throughputMs = performance.now() - throughputStart;
const hashesPerSecond = samples / (throughputMs / 1000);

console.log(`Synchronous SHA-256 throughput: ${Math.round(hashesPerSecond).toLocaleString()} hashes/s`);
console.log("Expected solve time ≈ 16^difficulty / throughput");
console.log("");

for (const difficulty of targets) {
  const challenge = `bench-${difficulty}`;
  let attempts = 0;
  const started = performance.now();
  while (!meetsDifficulty(sha256Hex(`${challenge}:${attempts}`), difficulty)) {
    attempts += 1;
  }
  const elapsedMs = performance.now() - started;
  const expectedMs = (16 ** difficulty) / hashesPerSecond * 1000;
  console.log(
    `difficulty ${difficulty}: ${attempts.toLocaleString()} attempted nonces, ` +
      `${elapsedMs.toFixed(1)} ms measured (expected ≈ ${expectedMs.toFixed(1)} ms)`,
  );
}
