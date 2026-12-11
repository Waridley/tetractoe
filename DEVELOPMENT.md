# Development

This document covers local development, testing, continuous integration, and performance tooling for Tetractoe. For an overview of the game, privacy notes, and limitations, see [README.md](README.md). For deployment and configuration, see [DEPLOYMENT.md](DEPLOYMENT.md).

## Requirements

- Node.js 24 or later.
- npm.

See [DEPLOYMENT.md](DEPLOYMENT.md#requirements) for hosting and Docker requirements.

## Install

```bash
npm install
```

## Development

```bash
npm run dev
```

This starts:

- web: `http://127.0.0.1:5173`
- relay: `http://127.0.0.1:3000`

The Vite dev server proxies `/api` to the relay.

## Tests

```bash
npm test
npm run test:e2e
npm run typecheck
npm run build
```

The Playwright suite starts an isolated relay on port `3100` with its own database (`apps/server/data/e2e.db`), plus a dedicated web dev server, then tests the invite flow, asynchronous sync, a full game to a winning line, keyboard play, narrow-screen scaling, rematches, and WCAG checks with axe-core. Specs are grouped by area under `tests/` and run in parallel; each test creates its own player identity and browser context against the shared relay. A stale production build is rebuilt automatically before the PWA check. The relay runs with low proof-of-work difficulty in tests so flows stay fast. Tests never touch the production database.

## Continuous integration

GitHub Actions runs the same checks on every push to `main` and every pull request. The `check` job installs the workspace, typechecks all packages, runs the Vitest suite, and builds the production PWA. The `e2e` job installs Chromium and runs the full Playwright suite against its own isolated relay and database. Failing end-to-end runs upload the Playwright report and traces for seven days.

The workflow lives in `.github/workflows/ci.yml`.

### Manual performance stress test

For capacity planning, run the manual stress test:

```bash
npm run perf:stress
```

It starts a fresh relay on an isolated port (`3200` by default) with a temporary database, replays a synthetic two-player workload, and reports throughput, latency, relay CPU time, peak memory, and database size for each user level. The default levels are `10`, `100`, `1,000`, and `10,000` users, with eight moves per game and three match-list polls per user. Work is capped at `200` concurrent users or games per phase so the test can scale to 10,000 users without exhausting the client; override that with `--concurrency`.

Every simulated user has a unique loopback source address, so the relay's per-IP rate limits behave as they would for separate clients rather than blocking a single local address.

This command is not part of `npm test`, `npm run test:e2e`, CI, or any automatic agent workflow. Run it manually only when you want to measure the relay. It never uses the production relay on port `3000` or the production database. Use `--json` for machine-readable output, `--keep` to preserve the temporary database, and override the workload with options such as:

```bash
npm run perf:stress -- --levels 1000,10000 --moves 12 --polls 4 --concurrency 500 --json
```

### Manual indefinite soak test

To watch relay usage over time while the active user count changes, run:

```bash
npm run perf:soak
```

This starts its own relay on port `3201` with a temporary database and runs until you press Ctrl+C. Before the first phase it creates and authenticates every simulated user, then prints a provisioning table with one row per tranche — by default `10`, `90`, `900`, and `9,000` new users for the `10`/`100`/`1,000`/`10,000` levels. Each row shows elapsed time, users per second, auth requests, auth p95 latency, errors, relay CPU, RSS, database size, and bytes per user. Provisioning is measured separately from the live phases, and the live database-growth baseline is taken after it finishes so auth rows do not count as game growth.

The live phases reuse the pre-provisioned users, so each level now spends its full configured time at the target user count. It cycles through the default user counts `10`, `100`, `1,000`, and `10,000`, spending 60 seconds at each level. Every active pair plays a synthetic 16-move game, marks it over, waits around 10 seconds, and starts another game. Initial starts are staggered across the interval, and later waits are jittered to roughly 50–150% of `--game-interval`, so requests do not arrive in synchronized bursts. Finished games stay within the relay retention window, so the database grows over time instead of staying bounded. The total finished-game rate scales with the number of active pairs. Increase `--game-interval` to slow that growth, or lower it to collect DB-growth data faster.

Every 5 seconds it redraws a live table in place instead of appending a new line. The table has one row per configured user level, updated with the latest sample from that level. Columns include active users, requests per second, p95 latency, errors, relay CPU, RSS, finished games, games per minute, database size, DB growth per minute, and bytes per finished game. It uses ANSI cursor movement, not the alternate screen, so the output stays in your normal terminal scrollback; when output is redirected, it falls back to plain rows. The final summary reports total DB growth per hour and per day, which is useful for sizing retention storage. Lowering `--move-interval` increases load but may hit per-user move/profile rate limits.

Users that become inactive stay signed in with their sessions and connections, so the RSS column includes idle users as well as active load. Everyone is provisioned up front and reused for every phase; the run does not yet add new users or retire existing ones mid-run. The relay's default closed-game retention is 30 days, so closed games from a normal soak run remain in the database.

Like the finite stress test, this command is manual-only and never uses the production relay or database. Override the cycle and timing with options such as:

```bash
npm run perf:soak -- --levels 10,100,1000 --phase 30 --game-interval 300 --moves-per-game 16 --concurrency 500
```
