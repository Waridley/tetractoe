# Deployment

This document covers requirements, configuration, and production deployment for Tetractoe. For an overview of the game, privacy notes, and limitations, see [README.md](README.md). For local development and testing, see [DEVELOPMENT.md](DEVELOPMENT.md).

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
- `MAX_PENDING_ONE_SIDED` / `MAX_OPEN_GAMES` — global open-game caps; defaults `10,000` and `50,000`. At `MAX_OPEN_GAMES`, new-pair invitations are refused while retained pairs and rematches keep working
- `MAX_OPEN_GAMES_HARD` — every new game row is refused at this many open games, bounding the retained-pair carve-out; default is twice `MAX_OPEN_GAMES`
- `ALLOW_INSECURE_BIND` — the relay refuses a non-loopback `HOST` unless `NODE_ENV=production`; set `true` only for a deliberately plain-HTTP local setup
- `MAX_SSE_CONNECTIONS` — maximum simultaneous live-update streams; default `2,000`. New streams beyond the cap receive `503` with `Retry-After: 60` and clients poll more slowly
- `SESSIONS_PER_PUBKEY` — sign-in sessions kept per identity; the soonest to expire is evicted first; default `5`
- `PUSH_SUBSCRIPTIONS_PER_PUBKEY` — push subscriptions kept per identity; the least recently updated is evicted first; default `10`
- `ALERT_LEVEL_FILE` — watched override file for adaptive alert levels; default `<database directory>/alert-level`
- `AUTH_RATE_LIMIT_PER_MINUTE` — per-IP authentication and session attempts per minute at alert levels 0-2; level 3 tightens it to 15; default `120`
- `ALERT_SESSION_GROWTH_PER_MINUTE` / `ALERT_SESSION_GROWTH_TICKS` / `ALERT_AUTH_PUBKEYS_PER_IP` / `ALERT_DOWNGRADE_TICKS` — heuristic tuning; normally leave unset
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

### Adaptive alert levels

The relay can shed new work under load or abuse without taking existing games offline. Levels `0`-`5` raise progressively; the relay samples pressure every 60 seconds.

| Level | Effect |
|---|---|
| 0 | Normal behavior |
| 1 | New-game proof of work gets harder (cold +3 hex digits, established +2) |
| 2 | Retained pairs need moderate work; stale pair tokens use the cold difficulty |
| 3 | Sign-in and push registration need work; per-IP auth limit tightens to 15/min |
| 4 | New-pair invitations return "busy"; existing pairs and rematches still work |
| 5 | Every new game row returns "busy"; reusing an open game still works |

Levels `0`-`2` may be raised automatically by the heuristics (open-game pressure, pending one-sided games, live-stream saturation, sustained session growth, or one address authenticating many identities). Automatic levels step back down one level after ten consecutive safe minutes. Levels `3`-`5` are always manual.

Set a level from the Docker host over SSH:

```bash
./scripts/set-alert-level.sh 3
./scripts/set-alert-level.sh auto
```

The file lives at `/data/alert-level` in the container (`ALERT_LEVEL_FILE` overrides the host-side path for native runs). An integer `0`-`5` pins the level; `auto` or removing the file returns control to the heuristics. Changes apply within one sweep tick.

Reads, moves, nudges, live updates, and push sends are **never** gated. At every level, existing games remain fully playable; the relay only refuses to mint new rows.

### Push endpoint egress

Push registration rejects endpoints whose host is a private, loopback, or link-local IP, and resolves hostnames to reject any that point inside the network. The relay cannot fully stop DNS rebinding because `web-push` resolves the endpoint again at send time. As defense in depth, restrict the relay container's outbound access to reachable push-service hosts where the network allows it.

Docker Compose does not currently implement such an egress ACL; use a host firewall or an egress proxy if that residual matters for your deployment.

### Updating and data

Rebuild and recreate the container after code changes:

```bash
docker compose build --pull
docker compose up -d
```

`docker compose down` stops the services but preserves the named volumes. `docker compose down -v` deletes the database, generated relay secrets, and Caddy certificates, so use it only when discarding all data. Back up the volume contents rather than copying a live SQLite file while the relay is writing to it.

### Backups

Snapshots in `apps/server/data/backups/` are **secret-bearing**: they contain the SQLite database, including sessions, the VAPID private key, pair-token secret, and every stored ciphertext envelope. Treat them like the live database:

- Keep backups outside a shared or synced folder, and never commit them (the data directory is already ignored by git and Docker).
- Delete verification copies after restoring, and restrict file permissions to the relay user.
- A backup cannot decrypt game content, but it can impersonate the relay toward players (send pushes, serve stored state). If a snapshot leaks, rotate `PAIR_TOKEN_SECRET` and the VAPID keys.

