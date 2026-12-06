#!/usr/bin/env node
/**
 * Manual indefinite soak test for the Tetractoe relay.
 *
 * Starts a fresh relay on an isolated port with a temporary database, cycles
 * the number of active user pairs, and prints relay usage at a fixed interval.
 * Each active pair finishes games at a controlled rate so the test can show how
 * the database grows as closed games accumulate inside the retention window.
 *
 * This script is deliberately not part of `npm test`, `npm run test:e2e`, CI, or
 * any automatic agent workflow. Run it manually with `npm run perf:soak` and
 * stop it with Ctrl+C.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createIdentity, deriveGameKey, encryptState, envelopeAad, hashEnvelope, signEnvelope } from "@tetractoe/crypto";
import {
  CLK_TCK,
  DEFAULT_PORT as STRESS_PORT,
  E2E_PORT,
  PRODUCTION_PORT,
  ROOT,
  ApiRequestError,
  RelayClient,
  RequestMetrics,
  authenticate,
  databaseBytes,
  formatBytes,
  formatNumber,
  healthCheck,
  localAddressFor,
  postProfile,
  readServerState,
  sleep,
  stopRelay,
} from "./stress-test.mjs";

const DEFAULT_SOAK_PORT = 3201;
const MAX_USERS = 10_000;

function usage() {
  return `Usage: node scripts/soak-test.mjs [options]

Options:
  --levels <list>        Comma-separated user counts to cycle (default: 10,100,1000,10000)
  --phase <seconds>      Time at each user count (default: 60)
  --interval <seconds>   Usage print interval (default: 5)
  --moves-per-game <n>   Moves before a game is marked over (default: 16)
  --game-interval <sec>  Mean delay before a pair starts its next game (default: 10)
  --move-interval <ms>   Minimum delay between moves per game (default: 500)
  --concurrency <n>      Maximum concurrent requests (default: 200)
  --port <n>             Isolated relay port (default: ${DEFAULT_SOAK_PORT})
  --timeout <ms>         Per-request timeout (default: 30000)
  --no-profiles          Skip game profile posts
  --keep                 Keep the temporary database
  --help                 Show this help

The test runs until Ctrl+C. Every user is created and authenticated before the
first phase, and the provisioning table reports the cost of each tranche
separately. The live phases then reuse those users. Each active pair plays a
synthetic game, marks it over, waits, and starts another. Initial starts are
staggered across the interval and later waits are jittered by +/-50% so requests
do not arrive in bursts. Finished games stay within the relay retention window,
so the output shows how the database grows over time.

Examples:
  npm run perf:soak
  npm run perf:soak -- --levels 10,100,1000 --phase 30 --interval 5
  npm run perf:soak -- --levels 100,1000,10000 --phase 120 --game-interval 300
`;
}

function parseLevels(value) {
  const levels = value
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((item) => item !== 0);
  if (levels.length === 0) {
    throw new Error("--levels must contain at least one user count");
  }
  for (const level of levels) {
    if (!Number.isInteger(level) || level < 2 || level > MAX_USERS) {
      throw new Error(`Invalid user count: ${level}`);
    }
  }
  return [...new Set(levels)];
}

function parseArgs(argv) {
  const options = {
    levels: [10, 100, 1000, 10000],
    phaseSeconds: 60,
    intervalSeconds: 5,
    movesPerGame: 16,
    gameIntervalSeconds: 10,
    moveIntervalMs: 500,
    concurrency: 200,
    port: DEFAULT_SOAK_PORT,
    timeout: 30_000,
    profiles: true,
    keep: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const nextValue = () => {
      if (index + 1 >= argv.length) {
        throw new Error(`${arg} requires a value`);
      }
      index += 1;
      return argv[index];
    };

    switch (arg) {
      case "--levels":
        options.levels = parseLevels(nextValue());
        break;
      case "--phase":
        options.phaseSeconds = Number(nextValue());
        break;
      case "--interval":
        options.intervalSeconds = Number(nextValue());
        break;
      case "--moves-per-game":
        options.movesPerGame = Number(nextValue());
        break;
      case "--game-interval":
        options.gameIntervalSeconds = Number(nextValue());
        break;
      case "--move-interval":
        options.moveIntervalMs = Number(nextValue());
        break;
      case "--concurrency":
        options.concurrency = Number(nextValue());
        break;
      case "--port":
        options.port = Number(nextValue());
        break;
      case "--timeout":
        options.timeout = Number(nextValue());
        break;
      case "--no-profiles":
        options.profiles = false;
        break;
      case "--keep":
        options.keep = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!Number.isFinite(options.phaseSeconds) || options.phaseSeconds <= 0) {
    throw new Error("--phase must be a positive number of seconds");
  }
  if (!Number.isFinite(options.intervalSeconds) || options.intervalSeconds <= 0) {
    throw new Error("--interval must be a positive number of seconds");
  }
  if (!Number.isInteger(options.movesPerGame) || options.movesPerGame < 1) {
    throw new Error("--moves-per-game must be a positive integer");
  }
  if (!Number.isFinite(options.gameIntervalSeconds) || options.gameIntervalSeconds < 0) {
    throw new Error("--game-interval must be zero or a positive number of seconds");
  }
  if (!Number.isFinite(options.moveIntervalMs) || options.moveIntervalMs < 0) {
    throw new Error("--move-interval must be zero or a positive number of milliseconds");
  }
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1) {
    throw new Error("--concurrency must be a positive integer");
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65_535) {
    throw new Error("--port must be a valid TCP port");
  }
  if (!Number.isFinite(options.timeout) || options.timeout < 1_000) {
    throw new Error("--timeout must be at least 1000 ms");
  }
  if (
    options.port === PRODUCTION_PORT ||
    options.port === E2E_PORT ||
    options.port === STRESS_PORT
  ) {
    throw new Error(
      `Port ${options.port} is reserved for production, E2E, or the finite stress test. Use an isolated port such as ${DEFAULT_SOAK_PORT}.`,
    );
  }

  return options;
}

class RequestGate {
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
    this.waiters = [];
    this.closed = false;
  }

  close() {
    this.closed = true;
    for (const resolve of this.waiters.splice(0)) {
      resolve();
    }
  }

  acquire() {
    if (this.closed) {
      return Promise.reject(new Error("request gate closed"));
    }
    return new Promise((resolve) => {
      if (this.active < this.limit) {
        this.active += 1;
        resolve();
      } else {
        this.waiters.push(resolve);
      }
    });
  }

  release() {
    const next = this.waiters.shift();
    if (next) {
      next();
    } else {
      this.active -= 1;
    }
  }

  async run(operation) {
    await this.acquire();
    if (this.closed) {
      throw new Error("request gate closed");
    }
    try {
      return await operation();
    } finally {
      this.release();
    }
  }
}

class ErrorTracker {
  constructor() {
    this.total = 0;
    this.recent = [];
  }

  record(label, error) {
    this.total += 1;
    this.recent.push({
      label,
      message: error instanceof Error ? error.message : String(error),
    });
    if (this.recent.length > 20) {
      this.recent.shift();
    }
  }
}

function makeState() {
  let stopResolve;
  const stopPromise = new Promise((resolve) => {
    stopResolve = resolve;
  });
  return {
    users: [],
    pairs: [],
    errors: new ErrorTracker(),
    stopping: false,
    stopPromise,
    stopResolve,
    phase: 0,
    targetUsers: 0,
    activeUsers: 0,
    startedAt: 0,
    totalRequests: 0,
    peakRssBytes: 0,
    lastSampleErrorTotal: 0,
    initialDbBytes: 0,
    finishedGames: 0,
    provisioning: null,
    stopReason: null,
    gate: null,
  };
}

function requestStop(state, reason) {
  if (state.stopping) {
    return;
  }
  state.stopping = true;
  state.stopReason = reason ?? null;
  if (state.gate) {
    state.gate.close();
  }
  state.stopResolve();
}

function waitForStopOrTimeout(ms, state) {
  if (state.stopping) {
    return Promise.resolve();
  }
  return Promise.race([sleep(ms), state.stopPromise]);
}

function jitteredIntervalMs(baseMs) {
  return baseMs > 0 ? baseMs * (0.5 + Math.random()) : 0;
}

function createLogBuffer(maxBytes = 64 * 1024) {
  let chunks = [];
  let size = 0;

  return {
    append(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const kept = buffer.length > maxBytes ? buffer.subarray(buffer.length - maxBytes) : buffer;
      chunks.push(kept);
      size += kept.length;
      while (size > maxBytes && chunks.length > 0) {
        const first = chunks[0];
        const excess = size - maxBytes;
        if (first.length <= excess) {
          chunks.shift();
          size -= first.length;
        } else {
          chunks[0] = first.subarray(excess);
          size -= excess;
        }
      }
    },
    tail() {
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}

async function waitForRelay(child, port, timeoutMs, logBuffer, state) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (state.stopping) {
      throw new Error("Relay startup stopped");
    }
    if (child.exitCode !== null) {
      const tail = logBuffer.tail().split("\n").slice(-20).join("\n");
      throw new Error(`Relay exited before becoming healthy.\n${tail}`);
    }
    if (await healthCheck(port)) {
      return;
    }
    await sleep(100);
  }
  const tail = logBuffer.tail().split("\n").slice(-20).join("\n");
  throw new Error(`Relay did not become healthy within ${timeoutMs} ms.\n${tail}`);
}

async function derivePairKeys(pair) {
  return Promise.all(
    pair.users.map((player, index) => {
      const peer = pair.users[1 - index];
      return deriveGameKey(
        player.identity.privateJwk,
        JSON.parse(peer.identity.publicKeyId),
        pair.game.gameSalt,
        pair.game.id,
      );
    }),
  );
}

function resetPairGame(pair) {
  pair.game = null;
  pair.gameKeys = null;
  pair.lastSeq = 0;
  pair.lastHash = null;
  pair.moves = 0;
  pair.needsSync = false;
  pair.pendingFinish = false;
  pair.nextMoveAt = 0;
}

async function createGame(pair) {
  const response = await pair.users[0].client.request("POST", "/api/games", {
    peerPubkey: pair.users[1].identity.publicKeyId,
    firstPlayer: pair.users[0].identity.publicKeyId,
  });
  pair.game = response.game;
  pair.gameKeys = await derivePairKeys(pair);
  pair.lastSeq = response.game.lastSeq;
  pair.lastHash = response.game.lastHash;
  pair.moves = response.game.lastSeq;
  pair.needsSync = false;
}

async function syncPair(pair, state) {
  if (!pair.game) {
    return;
  }
  let detail;
  try {
    detail = await pair.users[0].client.request(
      "GET",
      `/api/games/${encodeURIComponent(pair.game.id)}`,
    );
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 404) {
      resetPairGame(pair);
      return;
    }
    throw error;
  }
  if (detail.game.closedAt) {
    if (pair.pendingFinish) {
      state.finishedGames += 1;
    }
    resetPairGame(pair);
    return;
  }
  pair.game = detail.game;
  pair.lastSeq = detail.game.lastSeq;
  pair.lastHash = detail.game.lastHash;
  pair.moves = detail.game.lastSeq;
  pair.gameKeys ??= await derivePairKeys(pair);
  pair.needsSync = false;
}

async function finishGame(pair, state) {
  pair.pendingFinish = true;
  await pair.users[0].client.request(
    "POST",
    `/api/games/${encodeURIComponent(pair.game.id)}/over`,
  );
  state.finishedGames += 1;
  resetPairGame(pair);
}

async function sendMove(pair, state, options) {
  const actorIndex = pair.lastSeq % 2;
  const actor = pair.users[actorIndex];
  const seq = pair.lastSeq + 1;
  const prevHash = pair.lastHash;
  const actorPubkey = actor.identity.publicKeyId;
  const aad = envelopeAad({
    gameId: pair.game.id,
    seq,
    actorPubkey,
    prevHash,
  });
  const { ciphertext, iv } = await encryptState(
    { seq, marker: "tetractoe-soak" },
    pair.gameKeys[actorIndex],
    aad,
  );
  const payload = {
    gameId: pair.game.id,
    seq,
    actorPubkey,
    ciphertext,
    iv,
    prevHash,
  };
  const signature = await signEnvelope(payload, actor.identity.privateJwk);
  const envelope = { ...payload, signature };

  await actor.client.request("POST", `/api/games/${encodeURIComponent(pair.game.id)}/moves`, envelope);

  pair.lastSeq = seq;
  pair.lastHash = await hashEnvelope(envelope);

  if (options.profiles) {
    try {
      await postProfile(pair.game, actor, pair.gameKeys[actorIndex]);
    } catch (error) {
      if (!state.stopping) {
        state.errors.record(`profile pair ${pair.index}`, error);
      }
    }
  }
}

async function pairLoop(pair, state, options) {
  while (pair.desiredActive && !state.stopping) {
    try {
      if (pair.needsSync && pair.game) {
        await syncPair(pair, state);
      }
      if (!pair.game) {
        const waitMs = pair.nextGameAt - performance.now();
        if (waitMs > 0) {
          await waitForStopOrTimeout(waitMs, state);
        }
        if (!pair.desiredActive || state.stopping) {
          break;
        }
        await createGame(pair);
        if (!pair.game) {
          await waitForStopOrTimeout(500, state);
          continue;
        }
      }

      if (pair.moves >= options.movesPerGame) {
        await finishGame(pair, state);
        pair.nextGameAt =
          performance.now() + jitteredIntervalMs(options.gameIntervalSeconds * 1000);
        continue;
      }

      const moveWaitMs = pair.nextMoveAt - performance.now();
      if (moveWaitMs > 0) {
        await waitForStopOrTimeout(moveWaitMs, state);
      }
      if (!pair.desiredActive || state.stopping) {
        break;
      }

      await sendMove(pair, state, options);
      pair.moves += 1;
      pair.nextMoveAt = performance.now() + options.moveIntervalMs;
      pair.failures = 0;
    } catch (error) {
      if (!state.stopping) {
        state.errors.record(`pair ${pair.index}`, error);
      }
      pair.failures += 1;
      pair.needsSync = true;
      await waitForStopOrTimeout(Math.min(5_000, 250 * pair.failures), state);
    }
  }
}

function startPairWorker(pair, state, options) {
  if (pair.worker) {
    return;
  }
  pair.worker = pairLoop(pair, state, options)
    .catch((error) => {
      if (!state.stopping) {
        state.errors.record(`pair ${pair.index}`, error);
      }
    })
    .finally(() => {
      pair.worker = null;
      if (pair.desiredActive && !state.stopping) {
        pair.restartTimer = setTimeout(() => {
          pair.restartTimer = null;
          if (pair.desiredActive && !state.stopping) {
            startPairWorker(pair, state, options);
          }
        }, 250);
      }
    });
}

async function ensureUsers(target, state, options, metrics, gate, onProgress = null) {
  const missing = [];
  for (let index = 0; index < target; index += 1) {
    if (!state.users[index]) {
      missing.push(index);
    }
  }
  if (missing.length === 0) {
    return { requested: 0, created: 0, failed: 0 };
  }

  let next = 0;
  let created = 0;
  let failed = 0;
  let lastProgressAt = 0;
  const report = (done = false) => {
    if (!onProgress) {
      return;
    }
    const now = performance.now();
    if (!done && now - lastProgressAt < 100 && created + failed < missing.length) {
      return;
    }
    lastProgressAt = now;
    onProgress({ created, failed, total: missing.length, done });
  };

  const workers = Array.from(
    { length: Math.min(options.concurrency, missing.length) },
    async () => {
      while (!state.stopping) {
        const position = next;
        next += 1;
        if (position >= missing.length) {
          return;
        }
        const index = missing[position];
        try {
          const identity = await createIdentity();
          const client = new RelayClient(
            options.port,
            localAddressFor(index),
            metrics,
            options.timeout,
            gate,
          );
          try {
            await authenticate(client, identity);
          } catch (error) {
            client.close();
            throw error;
          }
          state.users[index] = { index, identity, client };
          created += 1;
        } catch (error) {
          failed += 1;
          if (!state.stopping) {
            state.errors.record(`auth user ${index}`, error);
          }
        }
        report();
      }
    },
  );
  await Promise.all(workers);
  report(true);
  return { requested: missing.length, created, failed };
}

async function setActivePairs(targetPairs, state, options, metrics, gate) {
  const targetUsers = targetPairs * 2;
  const ensured = await ensureUsers(targetUsers, state, options, metrics, gate);
  if (ensured.created > 0) {
    state.errors.record(
      "phase provisioning",
      new Error(
        `created ${ensured.created} users during phase ${state.phase}; pre-provisioning was incomplete`,
      ),
    );
  }
  if (state.stopping) {
    return;
  }

  for (let index = 0; index < targetPairs; index += 1) {
    const users = [state.users[index * 2], state.users[index * 2 + 1]];
    if (!users[0] || !users[1]) {
      continue;
    }
    let pair = state.pairs[index];
    if (!pair) {
      pair = {
        index,
        users,
        game: null,
        gameKeys: null,
        lastSeq: 0,
        lastHash: null,
        moves: 0,
        needsSync: false,
        pendingFinish: false,
        failures: 0,
        nextMoveAt: 0,
        nextGameAt: 0,
        desiredActive: false,
        worker: null,
        restartTimer: null,
      };
      state.pairs[index] = pair;
    } else {
      pair.users = users;
    }

    if (!pair.desiredActive) {
      const now = performance.now();
      const baseMs = options.gameIntervalSeconds * 1000;
      if (pair.game) {
        pair.nextMoveAt = now + Math.random() * baseMs;
      } else {
        pair.nextGameAt = now + Math.random() * baseMs;
      }
    }

    pair.desiredActive = true;
    startPairWorker(pair, state, options);
  }

  for (let index = targetPairs; index < state.pairs.length; index += 1) {
    const pair = state.pairs[index];
    if (pair) {
      pair.desiredActive = false;
    }
  }

  state.activeUsers = state.pairs.reduce(
    (count, pair) => count + (pair && pair.desiredActive ? 2 : 0),
    0,
  );
}

async function phaseLoop(state, options, metrics, gate) {
  let phase = 0;
  while (!state.stopping) {
    const level = options.levels[phase % options.levels.length];
    phase += 1;
    state.phase = phase;
    state.targetUsers = level;
    const pairCount = Math.floor(level / 2);
    await setActivePairs(pairCount, state, options, metrics, gate);
    if (state.stopping) {
      break;
    }
    await waitForStopOrTimeout(options.phaseSeconds * 1000, state);
  }
}

// TODO: Model player churn instead of a fixed pre-provisioned population.
// Intersperse adding new users (and measuring their auth cost) with letting
// existing users go dormant (mark their pairs inactive but keep the session and
// connections) so the soak reflects players joining and leaving. Not implemented
// yet; the current run provisions everyone once and reuses them.
async function provisionAllUsers(state, options, metrics, gate, child, dbPath) {
  const plan = [...new Set(options.levels)].sort((a, b) => a - b);
  const width = Math.max(40, (process.stdout.columns || 120) - 1);
  const columns = selectProvisionColumns(width);
  const { title, header, rule } = provisionHeaderLines(options, width, columns);
  const rows = [];
  let previousTarget = 0;

  console.log(title);
  console.log(header);
  console.log(rule);

  metrics.takeWindow();

  for (const level of plan) {
    if (state.stopping) {
      break;
    }
    const tranche = level - previousTarget;
    const usersBefore = countUsers(state);
    const errorsBefore = state.errors.total;
    const serverBefore = readServerState(child.pid);
    const dbBefore = databaseBytes(dbPath);
    const progress = makeProvisionProgress(level, tranche, width);
    const startedAt = performance.now();
    await ensureUsers(level, state, options, metrics, gate, progress);
    const elapsedMs = performance.now() - startedAt;
    const summary = metrics.takeWindow();
    const serverAfter = readServerState(child.pid);
    const usersAfter = countUsers(state);
    const dbAfter = databaseBytes(dbPath);
    const added = usersAfter - usersBefore;
    const dbGrowth = dbAfter - dbBefore;
    const cpuDelta =
      serverBefore.cpuJiffies !== null && serverAfter.cpuJiffies !== null
        ? serverAfter.cpuJiffies - serverBefore.cpuJiffies
        : null;
    const cpuPercent =
      cpuDelta !== null && elapsedMs > 0
        ? (cpuDelta / CLK_TCK) / (elapsedMs / 1000) * 100
        : null;

    const row = {
      tranche,
      added,
      have: usersAfter,
      elapsedMs,
      usersPerSecond: elapsedMs > 0 ? added / (elapsedMs / 1000) : 0,
      requests: summary.requests,
      requestsPerSecond: elapsedMs > 0 ? summary.requests / (elapsedMs / 1000) : 0,
      p95: summary.latencyMs.p95,
      errors: state.errors.total - errorsBefore,
      cpuPercent,
      rssBytes: serverAfter.rssBytes,
      dbBytes: dbAfter,
      bytesPerUser: added > 0 ? dbGrowth / added : null,
    };
    rows.push(row);
    process.stdout.write(`${formatProvisionRow(row, columns)}\n`);
    previousTarget = level;
  }

  const totalAdded = rows.reduce((sum, row) => sum + row.added, 0);
  const totalElapsedMs = rows.reduce((sum, row) => sum + row.elapsedMs, 0);
  const totalRequests = rows.reduce((sum, row) => sum + row.requests, 0);
  const totalErrors = rows.reduce((sum, row) => sum + row.errors, 0);
  state.provisioning = {
    users: countUsers(state),
    elapsedMs: totalElapsedMs,
    requests: totalRequests,
    errors: totalErrors,
  };

  if (rows.length > 0) {
    const usersPerSecond = totalElapsedMs > 0 ? totalAdded / (totalElapsedMs / 1000) : null;
    console.log(
      `Provisioned ${totalAdded} users in ${formatDurationMs(totalElapsedMs)} ` +
        `(${formatNumber(usersPerSecond, 1)} users/s, ${totalRequests} auth requests, ${totalErrors} errors). ` +
        "Reusing them for the live phases.\n",
    );
  }

  return rows;
}

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

const SAMPLE_COLUMNS = [
  { key: "elapsed", header: "elapsed", width: 7, value: (sample) => sample.elapsed },
  { key: "phase", header: "phase", width: 5, value: (sample) => sample.phase },
  { key: "users", header: "users t/a", width: 11, value: (sample) => sample.users },
  {
    key: "req",
    header: "req/s",
    width: 5,
    value: (sample) => formatNumber(sample.reqPerSecond, 1),
  },
  { key: "p95", header: "p95", width: 5, value: (sample) => formatNumber(sample.p95, 1) },
  { key: "err", header: "err", width: 4, value: (sample) => String(sample.errors) },
  {
    key: "cpu",
    header: "CPU%",
    width: 5,
    value: (sample) => formatNumber(sample.cpuPercent, 1),
  },
  { key: "rss", header: "RSS", width: 9, value: (sample) => formatBytes(sample.rssBytes) },
  { key: "games", header: "games", width: 5, value: (sample) => String(sample.finishedGames) },
  {
    key: "gpm",
    header: "g/min",
    width: 5,
    value: (sample) => formatNumber(sample.gamesPerMinute, 1),
  },
  { key: "db", header: "DB", width: 9, value: (sample) => formatBytes(sample.dbBytes) },
  {
    key: "dbpm",
    header: "DB/min",
    width: 9,
    value: (sample) => formatBytes(sample.dbPerMinute),
  },
  { key: "bpg", header: "B/game", width: 8, value: (sample) => formatBytes(sample.bytesPerGame) },
];

const SAMPLE_COLUMN_BY_KEY = new Map(SAMPLE_COLUMNS.map((column) => [column.key, column]));
const SAMPLE_COLUMN_SETS = [
  SAMPLE_COLUMNS.map((column) => column.key),
  ["elapsed", "users", "req", "p95", "err", "cpu", "rss", "games", "gpm", "db", "dbpm"],
  ["elapsed", "users", "req", "err", "cpu", "rss", "games", "db", "dbpm"],
  ["elapsed", "users", "req", "cpu", "rss", "games", "db", "dbpm"],
  ["elapsed", "users", "req", "cpu", "rss", "games", "db"],
  ["elapsed", "users", "req", "rss", "games", "db"],
];

function columnsForKeySet(keys) {
  return keys.map((key) => SAMPLE_COLUMN_BY_KEY.get(key));
}

function tableWidth(columns) {
  return columns.reduce((total, column) => total + column.width, 0) + (columns.length - 1) * 2;
}

function selectSampleColumns(width) {
  for (const keys of SAMPLE_COLUMN_SETS) {
    const columns = columnsForKeySet(keys);
    if (tableWidth(columns) <= width) {
      return columns;
    }
  }
  return columnsForKeySet(SAMPLE_COLUMN_SETS[SAMPLE_COLUMN_SETS.length - 1]);
}

function fitLine(text, width) {
  if (width <= 0 || text.length <= width) {
    return text;
  }
  if (width <= 3) {
    return text.slice(0, width);
  }
  return `${text.slice(0, width - 3)}...`;
}

function formatSampleRow(sample, columns) {
  return columns
    .map((column) => {
      const value = column.value(sample);
      return fitLine(value, column.width).padStart(column.width);
    })
    .join("  ");
}

function countUsers(state) {
  let count = 0;
  for (const user of state.users) {
    if (user) {
      count += 1;
    }
  }
  return count;
}

function formatDurationMs(ms) {
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

// One row per provisioning tranche (for the default levels: 10, 90, 900, 9000
// new users). Provisioning happens before the live phases so its cost can be
// measured and reported separately from steady-state game load.
const PROVISION_COLUMNS = [
  { key: "tranche", header: "tranche", width: 7, value: (row) => String(row.tranche) },
  { key: "added", header: "added", width: 5, value: (row) => String(row.added) },
  { key: "have", header: "have", width: 6, value: (row) => String(row.have) },
  { key: "elapsed", header: "elapsed", width: 8, value: (row) => formatDurationMs(row.elapsedMs) },
  {
    key: "rate",
    header: "users/s",
    width: 7,
    value: (row) => formatNumber(row.usersPerSecond, 1),
  },
  { key: "reqs", header: "reqs", width: 6, value: (row) => String(row.requests) },
  {
    key: "reqps",
    header: "req/s",
    width: 7,
    value: (row) => formatNumber(row.requestsPerSecond, 1),
  },
  { key: "p95", header: "p95", width: 6, value: (row) => formatNumber(row.p95, 1) },
  { key: "err", header: "err", width: 4, value: (row) => String(row.errors) },
  { key: "cpu", header: "CPU%", width: 6, value: (row) => formatNumber(row.cpuPercent, 1) },
  { key: "rss", header: "RSS", width: 9, value: (row) => formatBytes(row.rssBytes) },
  { key: "db", header: "DB", width: 9, value: (row) => formatBytes(row.dbBytes) },
  {
    key: "dpu",
    header: "B/user",
    width: 8,
    value: (row) => formatBytes(row.bytesPerUser),
  },
];

const PROVISION_COLUMN_BY_KEY = new Map(
  PROVISION_COLUMNS.map((column) => [column.key, column]),
);

const PROVISION_COLUMN_SETS = [
  PROVISION_COLUMNS.map((column) => column.key),
  [
    "tranche", "added", "have", "elapsed", "rate", "reqs", "reqps", "p95", "err", "cpu", "rss", "db",
  ],
  ["tranche", "added", "have", "elapsed", "rate", "reqs", "p95", "err", "cpu", "rss", "db"],
  ["tranche", "added", "have", "elapsed", "rate", "reqs", "err", "cpu", "rss", "db"],
  ["tranche", "added", "have", "elapsed", "rate", "err", "rss", "db"],
  ["tranche", "added", "have", "elapsed", "rate", "err", "db"],
];

export function selectProvisionColumns(width) {
  for (const keys of PROVISION_COLUMN_SETS) {
    const columns = keys.map((key) => PROVISION_COLUMN_BY_KEY.get(key));
    if (tableWidth(columns) <= width) {
      return columns;
    }
  }
  const keys = PROVISION_COLUMN_SETS[PROVISION_COLUMN_SETS.length - 1];
  return keys.map((key) => PROVISION_COLUMN_BY_KEY.get(key));
}

export function formatProvisionRow(row, columns) {
  return columns
    .map((column) => fitLine(String(column.value(row)), column.width).padStart(column.width))
    .join("  ");
}

function provisionHeaderLines(options, width, columns) {
  const title = fitLine(
    `Provisioning users | ${options.levels.join(" -> ")} | ${options.concurrency} concurrent auths | measured separately from the live phases`,
    width,
  );
  const header = columns.map((column) => column.header.padStart(column.width)).join("  ");
  const rule = columns.map((column) => "-".repeat(column.width)).join("  ");
  return { title, header, rule };
}

function makeProvisionProgress(level, total, width) {
  if (!process.stdout.isTTY) {
    return null;
  }
  let lastAt = 0;
  return ({ created, failed, done }) => {
    if (!done) {
      const now = performance.now();
      if (now - lastAt < 100) {
        return;
      }
      lastAt = now;
    }
    const line = fitLine(
      `  provisioning up to ${level}: ${created}/${total} created${failed > 0 ? `, ${failed} failed` : ""}`,
      width,
    );
    process.stdout.write(`\r${line.padEnd(width, " ")}`);
    if (done) {
      process.stdout.write(`\r${" ".repeat(width)}\r`);
    }
  };
}

export class LiveTableRenderer {
  constructor(options, stream = process.stdout) {
    this.options = options;
    this.stream = stream;
    this.isTTY = Boolean(stream.isTTY);
    this.previousLineCount = 0;
    this.printedHeader = false;
  }

  terminalWidth() {
    return Math.max(40, (this.stream.columns || 120) - 1);
  }

  headerLines(state) {
    const width = this.terminalWidth();
    const columns = selectSampleColumns(width);
    const title = fitLine(
      `Tetractoe soak | port ${this.options.port} | elapsed ${formatElapsed(performance.now() - state.startedAt)} | phase ${state.phase}: target ${state.targetUsers} / active ${state.activeUsers}`,
      width,
    );
    const config = fitLine(
      `temp DB | ${this.options.levels.join(" -> ")} users | ${this.options.phaseSeconds}s/phase | ${this.options.movesPerGame} moves/game | ${this.options.gameIntervalSeconds}s ±50% between games | ${this.options.moveIntervalMs}ms moves | concurrency ${this.options.concurrency} | Ctrl+C to stop`,
      width,
    );
    const header = columns.map((column) => column.header.padStart(column.width)).join("  ");
    const rule = columns.map((column) => "-".repeat(column.width)).join("  ");
    return { title, config, header, rule, columns, width };
  }

  buildLines(state, levelSamples) {
    const { title, config, header, rule, columns, width } = this.headerLines(state);
    const rows = this.options.levels.map((level) => {
      const sample = levelSamples.get(level);
      return sample ? formatSampleRow(sample, columns) : "";
    });
    const latestError = state.errors.recent[state.errors.recent.length - 1];
    const latestMessage = latestError?.message.replace(/\s+/g, " ");
    const status = fitLine(
      latestError
        ? `errors ${state.errors.total} | last ${latestError.label}: ${latestMessage}`
        : `errors ${state.errors.total}`,
      width,
    );
    return [title, config, "", header, rule, ...rows, "", status];
  }

  render(state, levelSamples, newSample = null) {
    if (!this.isTTY) {
      if (!this.printedHeader) {
        const { title, config, header, rule } = this.headerLines(state);
        this.stream.write(`${title}\n${config}\n${header}\n${rule}\n`);
        this.printedHeader = true;
      }
      if (newSample) {
        this.stream.write(
          `${formatSampleRow(newSample, selectSampleColumns(this.terminalWidth()))}\n`,
        );
      }
      return;
    }

    const lines = this.buildLines(state, levelSamples);
    if (this.previousLineCount > 0) {
      this.stream.write(`\x1b[${this.previousLineCount}A`);
    }
    this.stream.write("\x1b[J");
    this.stream.write(`${lines.join("\n")}\n`);
    this.previousLineCount = lines.length;
  }
}

async function sampleLoop(state, options, child, metrics, dbPath, renderer) {
  let lastAt = performance.now();
  let lastCpu = readServerState(child.pid).cpuJiffies;
  let lastFinishedGames = state.finishedGames;
  let lastDbBytes = state.initialDbBytes;
  const levelSamples = new Map();

  while (!state.stopping) {
    await waitForStopOrTimeout(options.intervalSeconds * 1000, state);
    if (state.stopping) {
      break;
    }
    if (child.exitCode !== null) {
      state.errors.record("relay", new Error(`relay exited with code ${child.exitCode}`));
      requestStop(state, "relay exited");
      break;
    }

    const now = performance.now();
    const elapsedMs = now - lastAt;
    const summary = metrics.takeWindow();
    const server = readServerState(child.pid);
    const cpuDelta =
      server.cpuJiffies !== null && lastCpu !== null ? server.cpuJiffies - lastCpu : null;
    lastCpu = server.cpuJiffies;
    lastAt = now;

    const errorDelta = state.errors.total - state.lastSampleErrorTotal;
    state.lastSampleErrorTotal = state.errors.total;
    state.totalRequests += summary.requests;
    if (server.hwmBytes !== null) {
      state.peakRssBytes = Math.max(state.peakRssBytes, server.hwmBytes);
    }

    const reqPerSecond = elapsedMs > 0 ? summary.requests / (elapsedMs / 1000) : 0;
    const cpuPercent =
      cpuDelta !== null && elapsedMs > 0
        ? (cpuDelta / CLK_TCK) / (elapsedMs / 1000) * 100
        : null;
    const dbBytes = databaseBytes(dbPath);
    const finishedDelta = state.finishedGames - lastFinishedGames;
    const dbDelta = dbBytes - lastDbBytes;
    lastFinishedGames = state.finishedGames;
    lastDbBytes = dbBytes;
    const gamesPerMinute = elapsedMs > 0 ? finishedDelta / (elapsedMs / 1000) * 60 : 0;
    const dbPerMinute = elapsedMs > 0 ? dbDelta / (elapsedMs / 1000) * 60 : 0;
    const bytesPerGame = finishedDelta > 0 ? dbDelta / finishedDelta : null;
    const sample = {
      level: state.targetUsers,
      elapsed: formatElapsed(now - state.startedAt),
      phase: String(state.phase),
      users: `${state.targetUsers}/${state.activeUsers}`,
      reqPerSecond,
      p95: summary.latencyMs.p95,
      errors: errorDelta,
      cpuPercent,
      rssBytes: server.rssBytes,
      finishedGames: state.finishedGames,
      gamesPerMinute,
      dbBytes,
      dbPerMinute,
      bytesPerGame,
    };
    levelSamples.set(sample.level, sample);
    renderer.render(state, levelSamples, sample);
  }
}

function printSummary(state, dbPath) {
  if (!state.startedAt) {
    return;
  }
  const elapsed = performance.now() - state.startedAt;
  const dbBytes = databaseBytes(dbPath);
  const dbGrowth = dbBytes - state.initialDbBytes;
  const elapsedHours = elapsed / 3_600_000;
  const dbPerHour = elapsedHours > 0 ? dbGrowth / elapsedHours : null;
  const dbPerDay = dbPerHour !== null ? dbPerHour * 24 : null;
  const bytesPerGame = state.finishedGames > 0 ? dbGrowth / state.finishedGames : null;

  console.log("\nSoak test stopped.");
  if (state.stopReason) {
    console.log(`Reason: ${state.stopReason}`);
  }
  console.log(
    `Elapsed ${formatElapsed(elapsed)} | requests ${state.totalRequests} | errors ${state.errors.total} | finished games ${state.finishedGames} | peak RSS ${formatBytes(state.peakRssBytes)} | DB ${formatBytes(dbBytes)}`,
  );
  console.log(
    `DB growth ${formatBytes(dbGrowth)} | ${formatBytes(dbPerHour)}/hour | ${formatBytes(dbPerDay)}/day | ${formatBytes(bytesPerGame)} per finished game`,
  );
  if (state.provisioning) {
    console.log(
      `Provisioning ${state.provisioning.users} users took ${formatDurationMs(state.provisioning.elapsedMs)} with ${state.provisioning.requests} auth requests and ${state.provisioning.errors} errors.`,
    );
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  const tempRoot = process.env.STRESS_TMP_DIR || "/tmp/opencode";
  fs.mkdirSync(tempRoot, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(tempRoot, "tetractoe-soak-"));
  const dbPath = path.join(workDir, "soak.db");
  const webDist = path.join(workDir, "web-dist");
  const logBuffer = createLogBuffer();
  const metrics = new RequestMetrics();
  const gate = new RequestGate(options.concurrency);
  const renderer = new LiveTableRenderer(options);
  const state = makeState();
  state.gate = gate;
  let child = null;
  process.on("SIGINT", () => requestStop(state));
  process.on("SIGTERM", () => requestStop(state));

  try {
    child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: path.join(ROOT, "apps/server"),
      env: {
        ...process.env,
        PORT: String(options.port),
        HOST: "127.0.0.1",
        DB_PATH: dbPath,
        WEB_DIST: webDist,
        NODE_ENV: "test",
        COOKIE_SECURE: "false",
        CLOSED_GAME_RETENTION_MS:
          process.env.CLOSED_GAME_RETENTION_MS ?? String(30 * 24 * 60 * 60 * 1000),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => logBuffer.append(chunk));
    child.stderr.on("data", (chunk) => logBuffer.append(chunk));
    child.on("error", (error) => state.errors.record("relay spawn", error));

    await waitForRelay(child, options.port, options.timeout, logBuffer, state);

    console.log(`Tetractoe relay soak test on isolated port ${options.port}`);
    console.log(
      "The production relay on port 3000 and its database were not used. This relay uses a temporary database.",
    );
    console.log(
      `Cycle: ${options.levels.join(" -> ")} users | ${options.phaseSeconds}s per phase | ${options.intervalSeconds}s samples | ${options.movesPerGame} moves/game | ${options.gameIntervalSeconds}s ±50% between games | ${options.moveIntervalMs}ms move interval | concurrency ${options.concurrency}`,
    );
    console.log("Every user has a unique loopback source address, so per-IP rate limits apply as they would to separate clients.");
    console.log("Finished games remain within the relay retention window, so DB growth is expected.");
    console.log("The load generator runs on the same machine as the relay; client work competes for CPU.");
    console.log("Press Ctrl+C to stop.\n");

    await provisionAllUsers(state, options, metrics, gate, child, dbPath);

    state.initialDbBytes = databaseBytes(dbPath);
    state.startedAt = performance.now();
    state.phase = 1;
    state.targetUsers = options.levels[0];
    renderer.render(state, new Map(), null);

    const sampler = sampleLoop(state, options, child, metrics, dbPath, renderer).catch((error) => {
      state.errors.record("sampler", error);
      requestStop(state, "sampler failed");
    });

    try {
      await phaseLoop(state, options, metrics, gate);
    } finally {
      requestStop(state);
      await sampler;
    }
  } finally {
    state.stopping = true;
    state.stopResolve();
    for (const pair of state.pairs) {
      if (pair) {
        pair.desiredActive = false;
        if (pair.restartTimer) {
          clearTimeout(pair.restartTimer);
        }
      }
    }
    const workers = state.pairs
      .filter((pair) => pair && pair.worker)
      .map((pair) => pair.worker);
    if (workers.length > 0) {
      await Promise.race([Promise.allSettled(workers), sleep(3_000)]);
    }
    for (const user of state.users) {
      if (user) {
        user.client.close();
      }
    }
    printSummary(state, dbPath);
    await stopRelay(child);
    if (options.keep) {
      console.log(`Kept temporary database: ${workDir}`);
    } else {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
