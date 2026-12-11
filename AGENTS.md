# AGENTS.md

This file describes the standard completion routine for agents working on **Tetractoe**.

Tetractoe is an asynchronous, end-to-end encrypted four-in-a-line PWA. The web client is React + TypeScript; the relay is Fastify + SQLite. The relay stores ciphertext and metadata only and must not gain the ability to read game state.

## Definition of done

A change is complete only after:

1. The intended changes are reviewed.
2. Type checking, unit tests, end-to-end tests, and production build all pass.
3. The production relay is running the current code.
4. The result is committed.
5. If a remote is configured, the commit is pushed.
6. The VPS deployment is updated and verified.
7. The final response reports the commands run, test results, commit hash, and production URL.

## Required commands after every change

Run from the repository root:

```bash
npm run typecheck
npm test
npm run test:e2e
npm run build
```

Expected results:

- `npm run typecheck` passes for all workspaces.
- `npm test` passes for Vitest.
- `npm run test:e2e` passes for Playwright.
- `npm run build` completes and generates `apps/web/dist`.

Do not skip a failing suite. Fix the cause and rerun the suite.

## Relay and Playwright isolation

Playwright never reuses the production relay or its database. It starts an isolated relay on port `3100` with `apps/server/data/e2e.db`, and the test web server proxies to that relay. `npm run test:e2e` deletes the E2E database first, so every run starts clean.

The production relay stays on port `3000` with `apps/server/data/tetractoe.db` and is untouched by tests.

After E2E, restart the production relay so the published app uses the current build:

```bash
if lsof -ti tcp:3000 >/dev/null 2>&1; then
  kill "$(lsof -ti tcp:3000)"
fi

NODE_ENV=production nohup npm start >/tmp/tetractoe-relay.log 2>&1 &
```

## Production verification

The local production relay is:

```text
http://127.0.0.1:3000
```

Smoke-test it after building or restarting:

```bash
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/
```

The health endpoint should return `{"ok":true}` and the app root should return `200`.

The production app is served over HTTPS from the VPS. Its public URL is the hostname set in `TETRACTOE_DOMAIN` and served by Caddy.

## Commit and push

Review the working tree before committing:

```bash
git status --short
git diff --check
```

Commit only intended changes. Do not commit generated or local artifacts such as:

- `apps/web/dist`
- `apps/server/data`
- `test-results`
- `.env` files

Use a short, descriptive commit message.

If a remote is configured:

```bash
git remote -v
git push
```

Do not force-push or rewrite history unless explicitly requested.

Preserve unrelated user work. If the working tree contains changes unrelated to the current task, leave them untouched unless the user asks you to include them.

## Deploy to the VPS

After tests, build, commit, and push, pull the commit on the VPS and run:

```bash
./scripts/deploy-docker.sh
```

The script builds the image, starts the relay and Caddy, and waits for the relay health endpoint and app root to respond. Set `TETRACTOE_DOMAIN` in `.env` on the VPS to the public hostname; never commit the real domain. Caddy obtains the certificate and proxies to the relay over the Compose network. Set `TETRACTOE_PUBLIC_URL` to the public HTTPS URL to include it in the script output.

Verify the public deployment:

```bash
curl -fsS https://<public-host>/api/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://<public-host>/
```

Keep the Caddy TLS configuration, `COOKIE_SECURE=true`, and the relay's loopback-only publication intact. Do not expose the relay directly to the public internet without HTTPS.

## UI copy

Write player-facing copy: the text shown in the interface, such as buttons, headings, hints, and messages. Do not expose implementation details or security mechanisms in the interface. Players care about playing the game, not how it is built or protected.

Avoid terms such as relay, server, encryption, decryption, ciphertext, keys, PWA, Web Crypto, IndexedDB, local storage, cached, sync, and signed. Encryption is an anti-MitM and anti-cheat safeguard, not a selling point players need to understand.

Prefer plain outcomes: "you're offline", "saved games", "invite link", "move notifications", "connecting". Name the browser only when the player must act on a browser setting or permission prompt.

## Guardrails

- Keep the end-to-end encryption and blind-relay model intact.
- Keep accessibility behavior and existing UI constraints unless the task explicitly changes them.
- Prefer a single status bar per screen (`ScreenStatus`) and keep contextual feedback next to its action with `InlineFeedback`. Do not add empty reserved slots, a global "connected" banner, or standalone throbbers.
- Keep rule validation on the client; the relay validates envelope integrity and metadata only.
- Do not expose secrets, private keys, or local database contents.
- Report any command that could not be run and why.
