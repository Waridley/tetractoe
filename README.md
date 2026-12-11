# Tetractoe

An asynchronous, encrypted, two-player four-in-a-line strategy game built as a PWA for Android and desktop browsers.

The repository directory is named `quarto`, but the product name is **Tetractoe** to avoid trademark and SEO collisions.

## What is implemented

- 4×4 board and 16 unique pieces with four binary attributes.
- Opening handoff, placement, handoff, win/draw detection, and forfeit.
- One open game per player pair; fresh matches and rematches are offered before play.
- Finished games stay in a review list until the player presses Done or Rematch. Done files the result in the game log without answering a rematch request; Rematch requests a rematch and opens the rematch game. The other player accepts by making a move in that game. The loser of the finished game opens the rematch. A game log entry can be deleted from the game screen using the red Delete button in the toolbar and confirmation dialog; the relay may retain the encrypted game until its retention window ends.
- Fresh matches can be declined like rematches. Declining opens a dialog with preset pauses from one hour to 30 days, custom durations, a no-pause polite decline, and an indefinite option. The dialog remembers the chosen duration. An indefinite pause blocks the player and moves them to a blocked list with an explicit confirmation and an Unblock action.
- Offline Game mode for passing the device back and forth or practicing solo.
- Practice vs. Automa mode with a local computer opponent and five difficulty levels, separate from offline play and the tutorial.
- Rules overview and a randomly generated, scripted tutorial reachable from the main menu.
- Accessible top-down board and optional lazy-loaded WebGL 3D view.
- Client-held P-256 identity; signed auth; signed invite links.
- Game-creation admission: a new pair needs a signed invite, invite acceptances are limited per player and replenish when the opponent moves, and a stateless pair token lets established contacts rematch without a fresh invite. New-game creation is priced in client CPU rather than relay storage.
- End-to-end encrypted game state; the relay cannot read the board.
- Contact book stored locally per identity for rematches. Contacts are rebuilt from every game the relay still retains, including closed games that were already reviewed, so an identity-only restore recovers contacts without a backup.
- Active, review, and archived game lists cached locally so they survive reloads and relay outages; closed games are removed from the relay after a configurable retention window.
- Every move is kept in the local game history. Histories are never posted to the relay, but they ride along in contact exports, shares, and identity backups so exact statistics and review survive a new device or a relay purge.
- Identity recovery in two forms: a downloaded backup file with contacts and device-only archived games, and a compact one-line player code for copy/paste into a password manager. The player code contains only the identity and display name; contacts rebuild from retained games. Active games and relay-retained archived games sync from the relay; device-only archives are copied in the backup and ignored by the relay if absent.
- Player codes are shown masked with a reveal toggle. Onboarding and Settings can ask the browser's password manager to save one: Chromium uses the Credential Management API, and Firefox captures a transient form submission without navigating. Safari's own prompt requires a real navigation, which is deliberately not used with a private key, so Safari falls back to copy/paste.
- First-run onboarding: choose a display name, accept or regenerate a human-readable generated name, import an existing identity backup file, or paste a player code. Display names can be edited later from the header; contact details show the full player ID, and a short suffix of it disambiguates contacts that share a display name.
- Invite links are bearer and multi-recipient until expiry. The creator chooses 1, 7, or 30 days; the relay enforces a 90-day maximum. There is no invite storage or revocation.
- A returning contact who still holds a pair token can start a new game after the old game is purged; the restored player's client then re-adds that contact automatically. A game created after a manual contact deletion also re-adds the contact, while older games do not.
- Contact game history export: from a contact's details, send a signed, pairwise-encrypted history that only that contact can import, or use the share action to export a plain file for anyone. Imported histories add missing games and overwrite local statistics for the shared games with newer timestamped records; game logs are never shared automatically.
- Statistics are a local ledger incremented as moves are played; an existing record is never recomputed from the game list (games from before statistics counting existed are backfilled once), and deleting log entries never decrements statistics.
- Statistics drift repair: profile updates between players carry a small checksum of that pair's shared statistics. When a peer's checksum disagrees with the local records, cached games with inexact records are refetched from the relay and recomputed exactly. Games deleted locally stay deleted, and divergent logs remain a manual, per-file decision.
- Sanctuary theme by default; system high-contrast preference is honored with a matching light or dark high-contrast theme.
- PWA manifest and service worker.
- Opt-in Web Push notifications, including move alerts and on-demand nudges; notifications open the matching game.
- Native and Docker relay deployment options.

## Requirements

- Node.js 24 or later.
- npm.
- Docker Engine with Docker Compose v2.24 or later for the Docker deployment. Node and npm are not required on the Docker host.
- A VPS or other Docker host, plus a domain or subdomain for public HTTPS.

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

The Playwright suite starts an isolated relay on port `3100` with its own database (`apps/server/data/e2e.db`), plus a dedicated web dev server, then tests the invite flow, asynchronous sync, a full game to a winning line, keyboard play, narrow-screen scaling, rematches, and WCAG checks with axe-core. Specs are grouped by area under `tests/` and run in parallel; each test creates its own player identity and browser context against the shared relay. A stale production build is rebuilt automatically before the PWA check. The relay runs with low proof-of-work difficulty in tests so flows stay fast. Tests never touch the production database.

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
- `TRUST_PROXY` — comma-separated proxy addresses or CIDRs allowed to set `X-Forwarded-For`; leave unset when the relay is directly exposed. Compose sets it to the Caddy network automatically
- `DB_PATH` — SQLite file, default `data/tetractoe.db`
- `WEB_DIST` — built PWA directory, default `../../apps/web/dist`
- `COOKIE_SECURE` — default `true` in production
- `CLOSED_GAME_RETENTION_MS` — how long closed games remain on the relay before cleanup; default 30 days
- `PENDING_GAME_RETENTION_MS` — how long a one-sided open game may sit before it is purged; default 14 days
- `PAIR_TOKEN_TTL` — lifetime of freshly minted pair tokens; default 90 days
- `PAIR_TOKEN_SECRET` — optional relay signing key for pair tokens; if omitted, one is generated and stored in SQLite
- `INVITE_SLOTS` — outstanding invite-acceptance limit per player; default `3`
- `MAX_INVITE_TTL_MS` — longest invite link lifetime the relay accepts; default 90 days
- `POW_HEX_NEW_PAIR_COLD` / `POW_HEX_NEW_PAIR_ESTABLISHED` / `POW_HEX_STALE_PAIR` — leading-zero difficulty for new-game creation; defaults `5`, `3`, `3`
- `POW_CHALLENGE_TTL` — how long a proof-of-work challenge stays valid; default 5 minutes
- `MAX_PENDING_ONE_SIDED` / `MAX_OPEN_GAMES` — global open-game caps; defaults `10,000` and `50,000`
- `MAX_SSE_CONNECTIONS` — maximum simultaneous live-update streams; default `2,000`. New streams beyond the cap receive `503` with `Retry-After: 60` and clients poll more slowly
- `DB_MAX_PAGES` — hard SQLite page ceiling; default `100,000` pages (about 400 MB)
- `NODE_ENV` — set to `production` for CSP and secure cookies
- `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` — optional Web Push keys; if omitted, the relay generates and stores them in SQLite on first start
- `VAPID_SUBJECT` — contact URI used in VAPID headers; defaults to `mailto:tetractoe@example.com`

Load it explicitly if desired:

```bash
node --env-file=.env ./node_modules/.bin/tsx apps/server/src/index.ts
```

## Production deployment

The production deployment runs on a VPS behind an HTTPS reverse proxy. The relay binds to `127.0.0.1:3000` by default and should not be exposed directly.

Build the PWA and start the relay:

```bash
npm run build
NODE_ENV=production npm start
```

A convenience script builds the PWA, restarts the production relay, verifies it is serving the app, and prints the local URL:

```bash
./scripts/deploy-local.sh
```

Point the HTTPS reverse proxy at `http://127.0.0.1:3000`. Set `TETRACTOE_PUBLIC_URL` to the public HTTPS URL so the script prints it. The script raises the relay's open-file limit to `65,535`; if you start the relay another way, raise it yourself (`ulimit -n 65535`) so live-update streams are not capped by the OS. For a Docker-based VPS deployment, see [Docker deployment](#docker-deployment).

On Android, open the public HTTPS URL in Chrome, then use Chrome’s “Install app” or “Add to Home screen” action.

### HTTPS and public access

Terminate TLS at the reverse proxy and forward requests to the relay over loopback. Keep `COOKIE_SECURE=true`; set it to `false` only for local plain-HTTP testing. Do not expose the relay directly to the public internet without HTTPS, auth, and rate limiting.

## Docker deployment

The relay and the built PWA run together in one container. A second Caddy container is the HTTPS entry point. The relay image installs the workspace, runs `npm run build` to produce `apps/web/dist`, removes development tooling, and starts the relay as an unprivileged user.

Prerequisites: Docker Engine and Docker Compose v2.24 or later, plus a domain or subdomain pointed at the host. Node and npm are not required on the Docker host.

```bash
cp docker.env.example .env
# Edit .env and set TETRACTOE_DOMAIN to the public hostname.
docker compose build
docker compose up -d
```

Set the real hostname only in `.env`, which is ignored by git:

```text
TETRACTOE_DOMAIN=your-host.example
```

Point the domain's `A`/`AAAA` records at the VPS and allow inbound TCP `80` and `443` (and UDP `443` for HTTP/3). Caddy obtains and renews the certificate automatically on first start. If `TETRACTOE_DOMAIN` is unset, Caddy serves localhost with its internal certificate instead of a public hostname.

The relay publishes `127.0.0.1:3000` by default and stores the SQLite database at `/data/tetractoe.db` in the named volume `tetractoe-data`. Caddy reaches the relay over the Compose network as `relay:3000`, so the relay itself does not need to be publicly exposed. Both containers raise their open-file limit to `65,535` so live-update streams are not capped by the OS.

Verify the deployment:

```bash
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/
curl -fsS https://your-host.example/api/health
docker compose ps
docker compose logs --tail=50 relay
docker compose logs --tail=50 caddy
```

`./scripts/deploy-docker.sh` performs the build, starts both services, and waits for the relay health endpoint and app root to respond.

If the native relay is already running on port `3000`, stop it before starting the container. Docker and the native `npm start` process cannot both publish the same host port.

### Configuration

`docker.env.example` is the container-oriented counterpart to `.env.example`. Copy it to `.env` and adjust the values that matter for the deployment:

- Set `TETRACTOE_DOMAIN` to the public hostname. Keep the real value in `.env`; the committed `Caddyfile` reads it from that variable.
- Keep `COOKIE_SECURE=true` behind HTTPS. Set it to `false` only for local plain-HTTP testing.
- `TRUST_PROXY` defaults to the Compose network CIDR so Caddy can pass the real client address through `X-Forwarded-For`. Change it only if you replace Caddy or expose the relay differently.
- Retention, invite, capacity, proof-of-work, and push settings work the same as the native relay.
- If `PAIR_TOKEN_SECRET` or `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` are omitted, the relay generates them and stores them in the SQLite volume. Replacing the volume changes these values, invalidating existing pair tokens and push subscriptions.
- Compose always sets `HOST=0.0.0.0`, `PORT=3000`, `DB_PATH=/data/tetractoe.db`, and `WEB_DIST=/app/apps/web/dist` inside the container.

To publish the relay on a different host port, set `TETRACTOE_PORT`. To expose it directly to other hosts instead of loopback, set `TETRACTOE_BIND_ADDRESS=0.0.0.0`; do that only when an HTTPS reverse proxy or firewall already fronts it.

### Caddy and HTTPS

Caddy is part of the Compose stack. It terminates TLS, proxies to the relay over the private Compose network, and is the only service that publishes ports `80` and `443`. The committed `Caddyfile` is a template: it reads the public hostname from `TETRACTOE_DOMAIN`, so the real domain is never stored in the repository.

The relay trusts only the Compose network for `X-Forwarded-For`, so its per-IP limits see the real client address rather than Caddy's container address. Do not set `TRUST_PROXY=true` on a relay that is directly reachable from the internet.

If you replace Caddy with another reverse proxy, point `TRUST_PROXY` at that proxy's address or CIDR, give it an open-file limit of `65535`, and keep `COOKIE_SECURE=true`. Do not expose the relay directly to the public internet without HTTPS, auth, and rate limiting.

### Updating and data

Rebuild and recreate the container after code changes:

```bash
docker compose build --pull
docker compose up -d
```

`docker compose down` stops the services but preserves the named volumes. `docker compose down -v` deletes the database, generated relay secrets, and Caddy certificates, so use it only when discarding all data. Back up the volume contents rather than copying a live SQLite file while the relay is writing to it.

## Data and privacy

- SQLite database: `apps/server/data/tetractoe.db`
- Stored game data: encrypted move envelopes, game salt, hashes, participant public keys, sequence numbers, timestamps, a closed-at marker, and admission metadata (who created a game, whether both sides have moved, and whether an invite slot was charged).
- No identity registry is stored. Established status and outstanding invite counts are derived from game metadata.
- No plaintext board, pieces, turn, winner, or forfeiting player is stored.
- Push subscriptions are stored as a browser endpoint, its encryption keys, and the owning participant public key.
- Notification payloads contain only a generic title/body and a game ID; board state and names are never sent. Each device substitutes the opponent display name it has already decrypted and cached locally.
- Sessions are stored in SQLite so they survive relay restarts.
- The relay stores its VAPID keys and one pair-token signing secret as configuration, not player data. Rotating the pair-token secret invalidates existing tokens; clients then fall back to retained game history or a fresh invite.
- Transport is HTTPS through Caddy.
- An attacker with the database sees ciphertext and metadata only.
- A downloaded identity backup file contains the private key, contacts, and any archived games cached only on that device. Treat it as a secret recovery file.
- A player code contains only the private key, display name, and creation time. It is a bearer secret; anyone with it can play as that identity. It carries no contacts or games, so contacts recover from games the relay still retains.
- Password-manager saves use the short fingerprint as the username, not the display name, so renaming a player updates the same entry instead of creating a second login. Saving never sends the code to the relay.
- Contacts are stored per identity. Restoring a different player code never loads or shows the previous identity's contact book.
- Invite links are bearer secrets that work for anyone who has them until their expiry. There is no revocation list and no invite storage. The relay rejects expiries beyond `MAX_INVITE_TTL_MS`.
- A game history file sent to a contact is encrypted for that contact and signed by the sender; the contact can import it without exposing the sender's private key. A shared history file is plain JSON and can be read by anyone who receives it.
- Statistics records carry a write timestamp taken from the relay-recorded game activity time; imports overwrite local records for shared games only when the imported record is at least as new, so re-importing cannot inflate statistics.

## Current limitations

- Single-VPS hosting; no horizontal scaling.
- Notifications are opt-in per device and require Web Push support from the browser. The browser's push service sees the subscription endpoint and generic notification metadata. The match list still polls while the app is open.
- No native APK or Play Store build.
- No global matchmaking, chat, spectators, or rankings.
- Identity recovery and multi-device setup are export/restore based; losing the local key without a backup or player code loses the identity. Contacts whose games have all been purged and who never start a new game or send an invite cannot be recovered automatically. Devices share the same identity rather than using separate per-device keys, so a name change from one device updates the shared game profiles.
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
