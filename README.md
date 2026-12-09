# Tetractoe

An asynchronous, encrypted, two-player four-in-a-line strategy game. This is an MVP built as a PWA and designed for Android and desktop browsers.

The repository directory is named `quarto`, but the product name is **Tetractoe** to avoid trademark and SEO collisions.

## What is implemented

- 4×4 board and 16 unique pieces with four binary attributes.
- Opening handoff, placement, handoff, win/draw detection, and forfeit.
- One open game per player pair; fresh matches and rematches are offered before play.
- Finished games stay in a review list until the player presses Done or Rematch. Done files the result in the game log without answering a rematch request; Rematch requests a rematch and opens the rematch game. The other player accepts by making a move in that game. The loser of the finished game opens the rematch. A game log entry can be deleted from the game screen using the red Delete button in the toolbar and confirmation dialog; the relay may retain the encrypted game until its retention window ends.
- Fresh matches can be declined like rematches. Declining opens a dialog with preset pauses from one hour to 30 days, custom durations, a no-pause polite decline, and an indefinite option. The dialog remembers the chosen duration. An indefinite pause blocks the player and moves them to a blocked list with an explicit confirmation and an Unblock action.
- Offline Game mode for passing the device back and forth or practicing solo.
- Practice vs. Automa mode with a local computer opponent, separate from offline play and the tutorial.
- Rules overview and a randomly generated, scripted tutorial reachable from the main menu.
- Accessible top-down board and optional lazy-loaded WebGL 3D view.
- Client-held P-256 identity; signed auth; signed invite links.
- Game-creation admission: a new pair needs a signed invite, invite acceptances are limited per player and replenish when the opponent moves, and a stateless pair token lets established contacts rematch without a fresh invite. New-game creation is priced in client CPU rather than relay storage.
- End-to-end encrypted game state; the relay cannot read the board.
- Contact book stored locally for rematches.
- Active, review, and archived game lists cached locally so they survive reloads and relay outages; closed games are removed from the relay after a configurable retention window.
- Every move is kept in the local game history. Histories are never posted to the relay, but they ride along in contact exports, shares, and identity backups so exact statistics and review survive a new device or a relay purge.
- Identity backup download and file restore, including contacts and device-only archived games, so the same identity can be used from multiple devices. Active games and relay-retained archived games sync from the relay; device-only archives are copied in the backup and ignored by the relay if absent.
- First-run onboarding: choose a display name, accept or regenerate a human-readable generated name, or import an existing identity backup file. Display names can be edited later from the header; contact details show the full player ID, and a short suffix of it disambiguates contacts that share a display name.
- Contact game history export: from a contact's details, send a signed, pairwise-encrypted history that only that contact can import, or use the share action to export a plain file for anyone. Imported histories add missing games and overwrite local statistics for the shared games with newer timestamped records; game logs are never shared automatically.
- Statistics are a local ledger incremented as moves are played; an existing record is never recomputed from the game list (games from before statistics counting existed are backfilled once), and deleting log entries never decrements statistics.
- Statistics drift repair: profile updates between players carry a small checksum of that pair's shared statistics. When a peer's checksum disagrees with the local records, cached games with inexact records are refetched from the relay and recomputed exactly. Games deleted locally stay deleted, and divergent logs remain a manual, per-file decision.
- Sanctuary theme by default; system high-contrast preference is honored with a matching light or dark high-contrast theme.
- PWA manifest and service worker.
- Opt-in Web Push notifications, including move alerts and on-demand nudges; notifications open the matching game.
- Tailnet-friendly relay deployment.

## Requirements

- Node.js 24 or later.
- npm.
- Tailscale for the MVP deployment (already present on this machine).
- Android Chrome with Tailscale active, if using the Android PWA.

No Android SDK or JDK is needed for the PWA.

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

The Playwright suite starts an isolated relay on port `3100` with its own database (`apps/server/data/e2e.db`), plus a dedicated web dev server, then tests the invite flow, asynchronous sync, a full game to a winning line, keyboard play, narrow-screen scaling, rematches, and WCAG checks with axe-core. The relay runs with low proof-of-work difficulty in tests so flows stay fast. Tests never touch the production database.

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

## Configuration

`.env.example` lists the relay settings:

- `PORT` — relay port, default `3000`
- `HOST` — bind address, default `127.0.0.1`
- `DB_PATH` — SQLite file, default `data/tetractoe.db`
- `WEB_DIST` — built PWA directory, default `../../apps/web/dist`
- `COOKIE_SECURE` — default `true` in production
- `CLOSED_GAME_RETENTION_MS` — how long closed games remain on the relay before cleanup; default 30 days
- `PENDING_GAME_RETENTION_MS` — how long a one-sided open game may sit before it is purged; default 14 days
- `PAIR_TOKEN_TTL` — lifetime of freshly minted pair tokens; default 90 days
- `PAIR_TOKEN_SECRET` — optional relay signing key for pair tokens; if omitted, one is generated and stored in SQLite
- `INVITE_SLOTS` — outstanding invite-acceptance limit per player; default `3`
- `POW_HEX_NEW_PAIR_COLD` / `POW_HEX_NEW_PAIR_ESTABLISHED` / `POW_HEX_STALE_PAIR` — leading-zero difficulty for new-game creation; defaults `5`, `3`, `3`
- `POW_CHALLENGE_TTL` — how long a proof-of-work challenge stays valid; default 5 minutes
- `MAX_PENDING_ONE_SIDED` / `MAX_OPEN_GAMES` — global open-game caps; defaults `10,000` and `50,000`
- `DB_MAX_PAGES` — hard SQLite page ceiling; default `100,000` pages (about 400 MB)
- `NODE_ENV` — set to `production` for CSP and secure cookies
- `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` — optional Web Push keys; if omitted, the relay generates and stores them in SQLite on first start
- `VAPID_SUBJECT` — contact URI used in VAPID headers; defaults to `mailto:tetractoe@example.com`

Load it explicitly if desired:

```bash
node --env-file=.env ./node_modules/.bin/tsx apps/server/src/index.ts
```

## Production / Tailnet deployment

Build the PWA:

```bash
npm run build
```

Start the relay on the local machine:

```bash
NODE_ENV=production npm start
```

The relay listens on `127.0.0.1:3000` by default. Expose it only inside the tailnet:

```bash
sudo tailscale serve --bg 3000
```

If `sudo` is not desired, enable operator access once:

```bash
sudo tailscale set --operator=$USER
```

Then `tailscale serve --bg 3000` works without root.

The app is then reachable at the MagicDNS name, for example:

```
https://x570.gecko-anaconda.ts.net
```

A convenience script builds the PWA, starts the production relay, verifies it is serving the app, and configures Tailscale to expose it:

```bash
./scripts/deploy-tailnet.sh
```

The script restarts the relay so it uses the current code. It leaves an existing Tailscale exposure configured for port `3000` in place; otherwise `sudo` may prompt when configuring Funnel.

On Android, install Tailscale, open that URL in Chrome, then use Chrome’s “Install app” or “Add to Home screen” action. No NAT traversal, port forwarding, cloud hosting, or public DNS is involved.

### Public access

For players outside the tailnet, use `tailscale funnel` or a public reverse proxy. That makes the relay public; the E2EE state remains unreadable by the server, but auth and rate limiting still matter.

## Data and privacy

- SQLite database: `apps/server/data/tetractoe.db`
- Stored game data: encrypted move envelopes, game salt, hashes, participant public keys, sequence numbers, timestamps, a closed-at marker, and admission metadata (who created a game, whether both sides have moved, and whether an invite slot was charged).
- No identity registry is stored. Established status and outstanding invite counts are derived from game metadata.
- No plaintext board, pieces, turn, winner, or forfeiting player is stored.
- Push subscriptions are stored as a browser endpoint, its encryption keys, and the owning participant public key.
- Notification payloads contain only a generic title/body and a game ID; board state and names are never sent. Each device substitutes the opponent display name it has already decrypted and cached locally.
- Sessions are stored in SQLite so they survive relay restarts.
- The relay stores its VAPID keys and one pair-token signing secret as configuration, not player data. Rotating the pair-token secret invalidates existing tokens; clients then fall back to retained game history or a fresh invite.
- Transport is HTTPS via Tailscale Serve in production.
- An attacker with the database sees ciphertext and metadata only.
- A downloaded identity backup file contains the private key, contacts, and any archived games cached only on that device. Treat it as a secret recovery file.
- A game history file sent to a contact is encrypted for that contact and signed by the sender; the contact can import it without exposing the sender's private key. A shared history file is plain JSON and can be read by anyone who receives it.
- Statistics records carry a write timestamp taken from the relay-recorded game activity time; imports overwrite local records for shared games only when the imported record is at least as new, so re-importing cannot inflate statistics.

## Current limitations

- Tailnet-only multiplayer for the MVP.
- Notifications are opt-in per device and require Web Push support from the browser. The browser's push service sees the subscription endpoint and generic notification metadata. The match list still polls while the app is open.
- No native APK or Play Store build.
- No global matchmaking, chat, spectators, or rankings.
- Identity recovery and multi-device setup are export/restore based; losing the local key without a backup loses the identity. Devices share the same identity rather than using separate per-device keys, so a name change from one device updates the shared game profiles.
- Local rule validation only; the relay does not adjudicate game logic.

## Notifications

Open “Settings” and press **Enable notifications** on each device where you want alerts. The first time you send a move to another player, the game also offers to enable notifications. The browser requests notification permission. When an opponent posts a move, the relay sends a generic Web Push message containing the game ID. The service worker looks up the opponent name this device already decrypted, shows “Name made a move” for an ongoing game, and decrypts the final move locally to show the result when the game has ended. Clicking the notification opens that game. Use the same button to disable notifications for that device.

Nudges are on-demand, not scheduled. If your opponent has been waiting for your move for six hours, the game shows a **Nudge** button. Pressing it asks the relay to send a generic reminder to that opponent; the relay stores no reminder schedule and no nudge history. Opponents receive nudges only on devices where notifications are enabled. Nudges appear as “Name is waiting for your move” when the local opponent name is known.

Nudges can be turned off per device with **Allow nudges** in Settings, even while other notifications stay on. The setting is enforced on the receiving device: the service worker drops nudge notifications when it is off. Your moves also carry the preference so opponents can hide the nudge button, but a nudge is always dropped locally when you have opted out.

Web Push requires an installed PWA with an active service worker. On iOS this requires iOS 16.4 or later and the app added to the Home Screen. The relay generates and persists VAPID keys in SQLite unless `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are set.

## Accessibility

- User interface scale from 25% to 300%, set in a fixed-size dialog by slider or typed percentage.
- Browser zoom and Android display scaling supported; zoom is not disabled.
- Reflowing layout and internal board scrolling at large scales.
- 48 px touch targets at 100% interface scale.
- Sanctuary, dark, light, high-contrast dark, and high-contrast light themes.
- Redundant attribute cues: piece diameter for size, shape, Hollow/Solid, outlines, and optional text labels.
- Screen-reader labels on every board cell and every piece.
- Keyboard navigation with arrow keys, focus rings, and live status announcements.
- Optional 3D view; the top-down view is always available.
- Reduced motion honored.
