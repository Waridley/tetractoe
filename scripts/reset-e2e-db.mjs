import { rmSync } from "node:fs";
import path from "node:path";

const databasePath = path.resolve("apps/server/data/e2e.db");

for (const suffix of ["", "-wal", "-shm"]) {
  rmSync(`${databasePath}${suffix}`, { force: true });
}
