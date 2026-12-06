#!/usr/bin/env node
/**
 * Manual performance stress test for the Tetractoe relay.
 *
 * This script starts a fresh relay on an isolated port with a temporary
 * database, replays a synthetic workload, and reports how relay CPU, memory,
 * and storage scale with the number of users.
 *
 * It is deliberately not part of `npm test`, `npm run test:e2e`, CI, or any
 * automatic agent workflow. Run it manually with `npm run perf:stress`.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  canonicalJson,
  createIdentity,
  deriveGameKey,
  encryptState,
  envelopeAad,
  hashEnvelope,
  signEnvelope,
  signText,
} from "@tetractoe/crypto";
import { applyMove, createInitialState, legalMoves } from "@tetractoe/rules";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PRODUCTION_PORT = 3000;
export const E2E_PORT = 3100;
export const DEFAULT_PORT = 3200;
export const CLK_TCK = 100; // Linux USER_HZ; /proc/<pid>/stat CPU fields use this.

function usage() {
  return `Usage: node scripts/stress-test.mjs [options]

Options:
  --levels <list>    Comma-separated user counts (default: 10,100,1000,10000)
  --moves <n>        Maximum moves per game (default: 8)
  --polls <n>        Match-list polls per user (default: 3)
  --concurrency <n>  Maximum concurrent users/games (default: 200)
  --port <n>         Isolated relay port (default: ${DEFAULT_PORT})
  --timeout <ms>     Per-request timeout (default: 30000)
  --no-profiles      Skip game profile posts
  --json             Print machine-readable results only
  --keep             Keep the temporary database and relay log
  --help             Show this help

Examples:
  npm run perf:stress
  npm run perf:stress -- --levels 1000,10000 --moves 12 --polls 4
  npm run perf:stress -- --levels 10000 --concurrency 500 --json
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
    if (!Number.isInteger(level) || level < 2 || level > 10_000) {
      throw new Error(`Invalid user count: ${level}`);
    }
  }
  return [...new Set(levels)].sort((a, b) => a - b);
}

function parseArgs(argv) {
  const options = {
    levels: [10, 100, 1000, 10000],
    moves: 8,
    polls: 3,
    concurrency: 200,
    port: DEFAULT_PORT,
    timeout: 30_000,
    profiles: true,
    json: false,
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
      case "--moves":
        options.moves = Number(nextValue());
        break;
      case "--polls":
        options.polls = Number(nextValue());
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
      case "--json":
        options.json = true;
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

  if (!Number.isInteger(options.moves) || options.moves < 1) {
    throw new Error("--moves must be a positive integer");
  }
  if (!Number.isInteger(options.polls) || options.polls < 0) {
    throw new Error("--polls must be a non-negative integer");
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
  if (options.port === PRODUCTION_PORT || options.port === E2E_PORT) {
    throw new Error(
      `Port ${options.port} is reserved for production or E2E. Use an isolated port such as ${DEFAULT_PORT}.`,
    );
  }

  return options;
}

export class ApiRequestError extends Error {
  constructor(status, body, method, pathname) {
    const detail =
      body && typeof body === "object" && "error" in body ? String(body.error) : "request failed";
    super(`${method} ${pathname} returned ${status}: ${detail}`);
    this.name = "ApiRequestError";
    this.status = status;
    this.body = body;
  }
}

export class RequestMetrics {
  constructor() {
    this.durations = [];
    this.statusCounts = new Map();
    this.routeCounts = new Map();
  }

  record(route, status, durationMs) {
    this.durations.push(durationMs);
    const statusKey = String(status);
    this.statusCounts.set(statusKey, (this.statusCounts.get(statusKey) ?? 0) + 1);
    this.routeCounts.set(route, (this.routeCounts.get(route) ?? 0) + 1);
  }

  summary() {
    const sorted = [...this.durations].sort((a, b) => a - b);
    const count = sorted.length;
    const percentile = (fraction) => {
      if (count === 0) {
        return 0;
      }
      const position = Math.min(count - 1, Math.max(0, Math.ceil(fraction * count) - 1));
      return sorted[position];
    };
    const total = sorted.reduce((sum, value) => sum + value, 0);

    return {
      requests: count,
      statusCounts: Object.fromEntries([...this.statusCounts.entries()].sort()),
      routeCounts: Object.fromEntries([...this.routeCounts.entries()].sort()),
      latencyMs: {
        min: count > 0 ? sorted[0] : 0,
        mean: count > 0 ? total / count : 0,
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99),
        max: count > 0 ? sorted[count - 1] : 0,
      },
    };
  }

  takeWindow() {
    const summary = this.summary();
    this.durations = [];
    this.statusCounts = new Map();
    this.routeCounts = new Map();
    return summary;
  }
}

function routeLabel(method, pathname) {
  if (pathname === "/api/auth/challenge") {
    return "auth.challenge";
  }
  if (pathname === "/api/auth/session") {
    return "auth.session";
  }
  if (pathname === "/api/games") {
    return method === "POST" ? "game.create" : "game.list";
  }
  if (/^\/api\/games\/[^/]+\/moves$/.test(pathname)) {
    return "game.move";
  }
  if (/^\/api\/games\/[^/]+\/profile$/.test(pathname)) {
    return "game.profile";
  }
  if (/^\/api\/games\/[^/]+\/over$/.test(pathname)) {
    return "game.over";
  }
  if (/^\/api\/games\/[^/]+\/review$/.test(pathname)) {
    return "game.review";
  }
  if (/^\/api\/games\/[^/]+$/.test(pathname)) {
    return "game.detail";
  }
  return pathname;
}

export class RelayClient {
  constructor(port, localAddress, metrics, timeoutMs, gate = null) {
    this.port = port;
    this.metrics = metrics;
    this.timeoutMs = timeoutMs;
    this.gate = gate;
    this.cookie = null;
    this.agent = new http.Agent({
      keepAlive: true,
      maxSockets: 1,
      localAddress,
    });
  }

  async request(method, pathname, payload) {
    if (this.gate) {
      return this.gate.run(() => this.send(method, pathname, payload));
    }
    return this.send(method, pathname, payload);
  }

  async send(method, pathname, payload) {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    const headers = { accept: "application/json" };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(Buffer.byteLength(body));
    }
    if (this.cookie) {
      headers.cookie = this.cookie;
    }

    const started = performance.now();
    const result = await new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: "127.0.0.1",
          port: this.port,
          method,
          path: pathname,
          headers,
          agent: this.agent,
          timeout: this.timeoutMs,
        },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => {
            text += chunk;
          });
          response.on("end", () => {
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              text,
            });
          });
        },
      );
      request.on("timeout", () => {
        request.destroy(new Error(`request timed out after ${this.timeoutMs} ms`));
      });
      request.on("error", reject);
      if (body !== undefined) {
        request.write(body);
      }
      request.end();
    });

    const durationMs = performance.now() - started;
    this.metrics.record(routeLabel(method, pathname), result.status, durationMs);

    const setCookie = result.headers["set-cookie"];
    if (setCookie) {
      const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
      const match = cookieHeader.match(/(?:^|;\s*)tl_session=([^;]+)/);
      if (match) {
        this.cookie = `tl_session=${match[1]}`;
      }
    }

    let parsed = null;
    if (result.text) {
      try {
        parsed = JSON.parse(result.text);
      } catch {
        parsed = result.text;
      }
    }

    if (result.status < 200 || result.status >= 300) {
      throw new ApiRequestError(result.status, parsed, method, pathname);
    }

    return parsed;
  }

  close() {
    this.agent.destroy();
  }
}

export function localAddressFor(index) {
  // Use a unique loopback address per user. The relay rate-limits by source IP,
  // and 10,000 users cannot share the small 127.0.0.x range without tripping
  // limits that real distributed users would not share.
  const value = index + 2;
  const a = (value >>> 16) & 0xff;
  const b = (value >>> 8) & 0xff;
  const c = value & 0xff;
  return `127.${a}.${b}.${c}`;
}

export async function authenticate(client, identity) {
  const challenge = await client.request("POST", "/api/auth/challenge", {
    pubkey: identity.publicKeyId,
  });
  const signature = await signText(identity.privateJwk, challenge.nonce);
  await client.request("POST", "/api/auth/session", {
    pubkey: identity.publicKeyId,
    nonce: challenge.nonce,
    signature,
  });
}

export async function postProfile(game, player, gameKey) {
  const actorPubkey = player.identity.publicKeyId;
  const aad = canonicalJson({ gameId: game.id, actorPubkey, purpose: "display-name" });
  const { ciphertext, iv } = await encryptState(
    {
      displayName: `Stress ${actorPubkey.slice(0, 6)}`,
      statsDigest: "",
    },
    gameKey,
    aad,
  );
  const payload = { gameId: game.id, actorPubkey, ciphertext, iv };
  const signature = await signText(player.identity.privateJwk, canonicalJson(payload));
  await player.client.request("POST", `/api/games/${encodeURIComponent(game.id)}/profile`, {
    ...payload,
    signature,
  });
}

async function playGame(game, players, options) {
  const gameKeys = await Promise.all(
    players.map((player, index) => {
      const peer = players[1 - index];
      return deriveGameKey(
        player.identity.privateJwk,
        JSON.parse(peer.identity.publicKeyId),
        game.gameSalt,
        game.id,
      );
    }),
  );

  let state = createInitialState();
  let latestEnvelope = null;
  let previousHash = game.genesisHash;
  let lastActor = null;

  for (let step = 0; step < options.moves && state.status === "active"; step += 1) {
    const actorIndex = state.turn;
    const actor = players[actorIndex];
    const legal = legalMoves(state);
    if (legal.length === 0) {
      break;
    }

    const next = applyMove(state, legal[0]);
    if (latestEnvelope) {
      previousHash = await hashEnvelope(latestEnvelope);
    }

    const actorPubkey = actor.identity.publicKeyId;
    const aad = envelopeAad({
      gameId: game.id,
      seq: next.seq,
      actorPubkey,
      prevHash: previousHash,
    });
    const { ciphertext, iv } = await encryptState(next, gameKeys[actorIndex], aad);
    const payload = {
      gameId: game.id,
      seq: next.seq,
      actorPubkey,
      ciphertext,
      iv,
      prevHash: previousHash,
    };
    const signature = await signEnvelope(payload, actor.identity.privateJwk);

    await actor.client.request("POST", `/api/games/${encodeURIComponent(game.id)}/moves`, {
      ...payload,
      signature,
    });

    state = next;
    latestEnvelope = { ...payload, signature };
    lastActor = actor;

    if (options.profiles) {
      await postProfile(game, actor, gameKeys[actorIndex]);
    }
  }

  if (state.status !== "active" && lastActor) {
    await lastActor.client.request("POST", `/api/games/${encodeURIComponent(game.id)}/over`);
  }

  await Promise.all(
    players.map((player) =>
      player.client.request("GET", `/api/games/${encodeURIComponent(game.id)}`),
    ),
  );

  return state.status;
}

async function safe(label, operation, errors) {
  try {
    return await operation();
  } catch (error) {
    errors.push({
      label,
      status: error instanceof ApiRequestError ? error.status : null,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workerCount = Math.min(limit, items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function readServerState(pid) {
  try {
    const statusText = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const rssMatch = statusText.match(/^VmRSS:\s+(\d+)\s+kB/m);
    const hwmMatch = statusText.match(/^VmHWM:\s+(\d+)\s+kB/m);
    const statText = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = statText.slice(statText.lastIndexOf(")") + 2).split(" ");
    const utime = Number(fields[11]);
    const stime = Number(fields[12]);
    return {
      rssBytes: rssMatch ? Number(rssMatch[1]) * 1024 : null,
      hwmBytes: hwmMatch ? Number(hwmMatch[1]) * 1024 : null,
      cpuJiffies: Number.isFinite(utime + stime) ? utime + stime : null,
    };
  } catch {
    return { rssBytes: null, hwmBytes: null, cpuJiffies: null };
  }
}

export function databaseBytes(databasePath) {
  let total = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      total += fs.statSync(`${databasePath}${suffix}`).size;
    } catch {
      // Missing WAL/SHM files are normal before checkpointing.
    }
  }
  return total;
}

export async function healthCheck(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) {
      return false;
    }
    const body = await response.json();
    return body && body.ok === true;
  } catch {
    return false;
  }
}

async function waitForHealth(child, port, timeoutMs, logPath) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const tail = fs.existsSync(logPath)
        ? fs.readFileSync(logPath, "utf8").split("\n").slice(-20).join("\n")
        : "";
      throw new Error(`Relay exited before becoming healthy.\n${tail}`);
    }
    if (await healthCheck(port)) {
      return;
    }
    await sleep(100);
  }
  throw new Error(`Relay did not become healthy within ${timeoutMs} ms.`);
}

export async function stopRelay(child) {
  if (!child || child.exitCode !== null) {
    return;
  }
  child.kill("SIGTERM");
  const deadline = Date.now() + 5_000;
  while (child.exitCode === null && Date.now() < deadline) {
    await sleep(50);
  }
  if (child.exitCode === null) {
    child.kill("SIGKILL");
  }
}

async function runLevel(users, options, tempRoot) {
  const workDir = fs.mkdtempSync(path.join(tempRoot, "tetractoe-stress-"));
  const dbPath = path.join(workDir, "stress.db");
  const logPath = path.join(workDir, "relay.log");
  const webDist = path.join(workDir, "web-dist");
  const logFd = fs.openSync(logPath, "w");
  const metrics = new RequestMetrics();
  const errors = [];
  let child = null;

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
      },
      stdio: ["ignore", logFd, logFd],
    });
    child.on("error", (error) => {
      errors.push({
        label: "relay spawn",
        status: null,
        message: error.message,
      });
    });

    await waitForHealth(child, options.port, options.timeout, logPath);

    const baseline = readServerState(child.pid);
    const identities = await mapLimit(
      Array.from({ length: users }),
      options.concurrency,
      () => createIdentity(),
    );
    const clients = identities.map(
      (_identity, index) =>
        new RelayClient(options.port, localAddressFor(index), metrics, options.timeout),
    );
    const pairs = Math.floor(users / 2);
    const pairPlayers = Array.from({ length: pairs }, (_, pairIndex) => {
      const left = pairIndex * 2;
      return [
        { client: clients[left], identity: identities[left] },
        { client: clients[left + 1], identity: identities[left + 1] },
      ];
    });

    const workloadStarted = performance.now();
    const cpuStart = baseline.cpuJiffies;
    let games = [];
    try {
      await mapLimit(clients, options.concurrency, (client, index) =>
        safe(`auth user ${index}`, () => authenticate(client, identities[index]), errors),
      );

      games = await mapLimit(pairPlayers, options.concurrency, (players, pairIndex) =>
        safe(
          `create game ${pairIndex}`,
          () =>
            players[0].client.request("POST", "/api/games", {
              peerPubkey: players[1].identity.publicKeyId,
              firstPlayer: players[0].identity.publicKeyId,
            }),
          errors,
        ),
      );

      await mapLimit(pairPlayers, options.concurrency, (players, pairIndex) => {
        const created = games[pairIndex];
        if (!created || !created.game) {
          return Promise.resolve();
        }
        return safe(
          `play game ${pairIndex}`,
          () => playGame(created.game, players, options),
          errors,
        );
      });

      const pollTasks = [];
      for (const client of clients) {
        for (let poll = 0; poll < options.polls; poll += 1) {
          pollTasks.push(() =>
            safe("game list poll", () => client.request("GET", "/api/games"), errors),
          );
        }
      }
      await mapLimit(pollTasks, options.concurrency, (poll) => poll());
    } finally {
      const workloadDurationMs = performance.now() - workloadStarted;
      const ended = readServerState(child.pid);
      const cpuEnd = ended.cpuJiffies;
      const cpuSeconds =
        cpuStart !== null && cpuEnd !== null ? (cpuEnd - cpuStart) / CLK_TCK : null;
      const peakRssBytes = ended.hwmBytes ?? ended.rssBytes;
      const incrementalRssBytes =
        baseline.rssBytes !== null && peakRssBytes !== null
          ? Math.max(0, peakRssBytes - baseline.rssBytes)
          : null;
      const dbBytes = databaseBytes(dbPath);
      const summary = metrics.summary();

      const cpuPercent =
        cpuSeconds !== null && workloadDurationMs > 0
          ? (cpuSeconds / (workloadDurationMs / 1000)) * 100
          : null;

      for (const client of clients) {
        client.close();
      }

      const result = {
        users,
        pairedUsers: pairs * 2,
        gamesCreated: games.filter((entry) => entry && entry.game).length,
        workloadDurationMs,
        metrics: summary,
        errors,
        server: {
          baselineRssBytes: baseline.rssBytes,
          peakRssBytes,
          incrementalRssBytes,
          cpuSeconds,
          cpuPercent,
          databaseBytes: dbBytes,
          cpuSecondsPerUser: cpuSeconds !== null ? cpuSeconds / users : null,
          cpuSecondsPer1000Requests:
            cpuSeconds !== null && summary.requests > 0
              ? (cpuSeconds / summary.requests) * 1000
              : null,
          peakRssBytesPerUser: peakRssBytes !== null ? peakRssBytes / users : null,
          incrementalRssBytesPerUser:
            incrementalRssBytes !== null ? incrementalRssBytes / users : null,
          databaseBytesPerUser: dbBytes / users,
        },
        workDir: options.keep ? workDir : null,
      };

      return result;
    }
  } finally {
    await stopRelay(child);
    fs.closeSync(logFd);
    if (!options.keep) {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) {
    return "n/a";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatNumber(value, digits = 2) {
  return value === null || value === undefined ? "n/a" : value.toFixed(digits);
}

function pad(value, width) {
  return String(value).padStart(width);
}

function buildTable(headers, rows, widths) {
  const lines = [];
  lines.push(headers.map((header, index) => pad(header, widths[index])).join("  "));
  lines.push(widths.map((width) => "-".repeat(width)).join("  "));
  for (const row of rows) {
    lines.push(row.map((value, index) => pad(value, widths[index])).join("  "));
  }
  return lines.join("\n");
}

function printReport(results, options) {
  console.log("");
  console.log(`Tetractoe relay stress test on isolated port ${options.port}`);
  console.log(
    "The production relay on port 3000 and its database were not used. Each level starts a fresh relay with a temporary database.",
  );
  console.log(`Concurrency cap: ${options.concurrency} in-flight users or games per phase.`);

  const throughputRows = results.map((result) => [
    result.users,
    result.gamesCreated,
    result.metrics.requests,
    result.errors.length,
    formatNumber(result.workloadDurationMs / 1000),
    formatNumber(result.metrics.requests / (result.workloadDurationMs / 1000)),
    formatNumber(result.metrics.latencyMs.p50),
    formatNumber(result.metrics.latencyMs.p95),
    formatNumber(result.metrics.latencyMs.p99),
  ]);
  console.log("\nThroughput and latency");
  console.log(
    buildTable(
      ["users", "games", "requests", "errors", "dur s", "req/s", "p50 ms", "p95 ms", "p99 ms"],
      throughputRows,
      [7, 7, 10, 8, 8, 9, 8, 8, 8],
    ),
  );

  const hardwareRows = results.map((result) => [
    result.users,
    formatNumber(result.server.cpuSeconds),
    formatNumber(result.server.cpuPercent, 1),
    formatNumber(result.server.cpuSecondsPerUser, 4),
    formatBytes(result.server.peakRssBytes),
    formatBytes(result.server.incrementalRssBytes),
    formatBytes(result.server.peakRssBytesPerUser),
    formatBytes(result.server.databaseBytes),
    formatBytes(result.server.databaseBytesPerUser),
    formatNumber(result.server.cpuSecondsPer1000Requests, 4),
  ]);
  console.log("\nRelay hardware use");
  console.log(
    buildTable(
      [
        "users",
        "CPU s",
        "CPU %",
        "CPU s/user",
        "peak RSS",
        "RSS growth",
        "RSS/user",
        "DB size",
        "DB/user",
        "CPU s/1k req",
      ],
      hardwareRows,
      [7, 8, 7, 10, 10, 11, 10, 9, 9, 12],
    ),
  );

  console.log("\nNotes");
  console.log("- CPU % is the share of one core during the workload; values above 100 mean more than one core was used.");
  console.log("- Peak RSS includes the Node runtime baseline. RSS growth is peak RSS minus the baseline after startup.");
  console.log("- Per-user values are measured, not projected; use them to estimate how CPU, memory, and storage grow with real user counts.");
  console.log("- The workload simulates paired users creating games, posting moves and profiles, marking finished games over, and polling the match list.");
  console.log("- Every simulated user uses a unique loopback source address, so per-IP rate limits behave like they would for separate clients.");
  console.log("- The load generator runs on the same machine as the relay, so client crypto and socket work compete for CPU; use relay CPU/RSS for sizing and run the generator elsewhere for cleaner throughput numbers.");

  if (results.some((result) => result.errors.length > 0)) {
    console.log("\nRecorded errors");
    for (const result of results) {
      for (const error of result.errors) {
        console.log(`- ${result.users} users: ${error.label}: ${error.message}`);
      }
    }
  }

  if (options.keep) {
    console.log("\nKept temporary directories:");
    for (const result of results) {
      if (result.workDir) {
        console.log(`- ${result.workDir}`);
      }
    }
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

  const results = [];
  for (const users of options.levels) {
    if (!options.json) {
      console.error(`Running level: ${users} users...`);
    }
    const result = await runLevel(users, options, tempRoot);
    results.push(result);
    if (!options.json) {
      console.error(
        `  ${result.metrics.requests} requests, ${result.errors.length} errors, ${formatNumber(
          result.workloadDurationMs / 1000,
        )} s`,
      );
    }
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          config: {
            levels: options.levels,
            movesPerGame: options.moves,
            pollsPerUser: options.polls,
            concurrency: options.concurrency,
            profiles: options.profiles,
            port: options.port,
          },
          results,
        },
        null,
        2,
      ),
    );
    return;
  }

  printReport(results, options);

  const totalErrors = results.reduce((sum, result) => sum + result.errors.length, 0);
  if (totalErrors > 0) {
    process.exitCode = 1;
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
