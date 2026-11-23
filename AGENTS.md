# AGENTS.md

This file describes the standard completion routine for agents working on **Tetralattice**.

Tetralattice is an asynchronous, end-to-end encrypted four-in-a-line PWA. The web client is React + TypeScript; the relay is Fastify + SQLite. The relay stores ciphertext and metadata only and must not gain the ability to read game state.

## Definition of done

A change is complete only after:

1. The intended changes are reviewed.
2. Type checking, unit tests, end-to-end tests, and production build all pass.
3. The production relay is running the current code.
4. The result is committed.
5. If a remote is configured, the commit is pushed.
6. The tailnet deployment is updated and verified.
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

## Relay and Playwright caveat

`playwright.config.ts` uses `reuseExistingServer: true`. If a production relay is already running on port `3000`, Playwright will reuse it instead of starting the development relay.

Therefore:

- If server code changed, stop the relay on port `3000` before `npm run test:e2e`, or restart it with the current code first. Otherwise the E2E suite may test stale server behavior.
- If only client code changed, reusing the existing relay is normally fine.
- After E2E, restart the production relay so the published app uses the current code.

Example restart:

```bash
if lsof -ti tcp:3000 >/dev/null 2>&1; then
  kill "$(lsof -ti tcp:3000)"
fi

NODE_ENV=production nohup npm start >/tmp/tetralattice-relay.log 2>&1 &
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

The tailnet URL is:

```text
https://x570.gecko-anaconda.ts.net
```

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

## Publish with Tailscale

After tests, build, commit, and push, verify the relay is running and publish the current build:

```bash
tailscale serve status
```

If the intended deployment is tailnet-only Serve, use:

```bash
./scripts/deploy-tailnet.sh
```

The script builds the PWA, checks that the relay is healthy, and runs:

```bash
sudo tailscale serve --bg 3000
```

If Serve is already configured, do not reconfigure it unnecessarily. Check `tailscale serve status` and preserve the existing exposure mode. Do not switch between tailnet-only Serve and public Funnel unless the user explicitly asks for that change.

The app is reachable through the configured Tailscale HTTPS endpoint:

```text
https://x570.gecko-anaconda.ts.net
```

## Guardrails

- Keep the end-to-end encryption and blind-relay model intact.
- Keep accessibility behavior and existing UI constraints unless the task explicitly changes them.
- Keep rule validation on the client; the relay validates envelope integrity and metadata only.
- Do not expose secrets, private keys, or local database contents.
- Report any command that could not be run and why.
