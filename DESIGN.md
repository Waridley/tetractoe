# Tetractoe — Design Document

Working title: **Tetractoe** (tetra + tic-tac-toe — four in a line).
Status: first-release design, implemented.
Last updated: 2026-12-11.

> The repository directory is currently `quarto`, but the product, package names, UI, and marketing must not use the name “Quarto” or “Tessera,” which are existing game/product names.

## 1. Overview

Tetractoe is a two-player, asynchronous abstract strategy game inspired by the mechanics of Quarto.

The game uses a 4×4 board and 16 unique pieces. Each piece has four binary attributes:

- Light / Dark
- Big / Small
- Round / Triangle
- Hollow / Solid

On a turn, a player:

1. places the piece handed to them by their opponent, then
2. chooses one of the remaining pieces to hand to their opponent.

The first player only chooses the initial piece. A player wins when four pieces in a row, column, or diagonal share at least one attribute. A full board with no winning line is a draw.

The game is asynchronous: players do not need to be online at the same time. Games persist on a relay server, and players are notified when it is their turn. Rematches can be started from a persistent contact book.

## 2. Product decisions

| Area | Decision |
|---|---|
| Client | React + TypeScript PWA built with Vite |
| Android | Installable PWA via Android Chrome first; Capacitor/Play Store later |
| Views | Top-down default; optional 3D view |
| Hosting | VPS behind Caddy in Docker Compose; local development on the developer machine |
| Identity | Client-held P-256 signing keypair plus an optional ML-KEM-768 keypair; no email/password |
| Invites | Signed invite links; the relay verifies the signed key and expiry on acceptance |
| Game state | End-to-end encrypted relay; server cannot read state |
| Validation | Client-side rules validation; server validates envelope integrity only |
| Storage | SQLite for the first release; Postgres later if needed |
| Notifications | Live update hints over Server-Sent Events with polling fallback, plus opt-in Web Push notifications and on-demand nudges |

## 3. Goals and non-goals

### Goals

- Fully playable asynchronous two-player games.
- Works on Android as an installable PWA.
- Works in modern desktop and mobile browsers.
- Both top-down and 3D views derived from the same accessible board controls.
- Strong low-vision accessibility: large scalable text, reflow, high contrast, large targets.
- Screen-reader and keyboard playability.
- Server cannot read game state.
- Players can reconnect and rematch indefinitely through a contact book.
- No dependence on public hosting, NAT traversal, or cloud identity providers for the first release.

### Non-goals

- Public matchmaking across independent deployments.
- Native APK or Play Store distribution.
- Chat, spectators, rankings, tournaments.
- Server-side rule validation.
- Full multi-device contact sync beyond key export/device linking.
- True anti-cheat.

## 4. Rules engine

### Piece model

Each piece is a 4-bit value. All 16 combinations are present exactly once:

```
bit 0: color   0 = Light, 1 = Dark
bit 1: size    0 = Small, 1 = Big
bit 2: shape   0 = Round, 1 = Triangle
bit 3: fill    0 = Hollow, 1 = Solid
```

Piece IDs are stable `0..15`.

### State

```ts
type Piece = number; // 0..15

interface GameState {
  board: Array<Piece | null>; // length 16, index 0..15
  remaining: Piece[];         // pieces still available for handoff
  currentPiece: Piece | null;  // piece handed to the player whose turn it is
  turn: 0 | 1;                // player index
  status: "active" | "won" | "draw" | "forfeit";
  winnerLine: number[] | null; // four board indices
  winnerAttribute: Attribute | null;
  forfeitBy: 0 | 1 | null;    // player who forfeited
  seq: number;
}
```

### Turn transitions

- Game start: `turn = 0`, `currentPiece = null`, all 16 pieces remaining.
- Player 0’s first move: choose a piece for player 1. No placement.
- Every subsequent move:
  1. Place `currentPiece` on an empty square.
  2. Check for a winning line.
  3. If won or draw, game ends.
  4. Otherwise choose a remaining piece to hand to the opponent.
- The move is atomic: placement + handoff are committed together when the player presses the dedicated Hand over button.
- Either player may forfeit while the game is active, including while waiting for the opponent. The forfeit is an encrypted terminal state and identifies who forfeited.

### Win detection

Check all 10 lines (4 rows, 4 columns, 2 diagonals). A line wins if all four pieces share at least one attribute value. A line may satisfy more than one attribute; report one deterministic attribute.

### Draw

If all 16 squares are filled and no winning line exists, the game is a draw.

### Local validation

Both clients validate every decrypted state against the previous state and the rules. Invalid or inconsistent states are treated as bugs or communication errors, not as cheating accusations.

## 5. Architecture

```
apps/web          React PWA
apps/server       Relay API and encrypted storage
packages/rules    Pure rules engine
packages/crypto   Key generation, ECDH/HKDF, AES-GCM, signatures
packages/shared   Types, schemas, canonicalization
```

The client is the only place where game rules are evaluated. The server is a blind relay.

## 6. Identity and authentication

### Identity

- On first launch, generate a P-256 keypair using Web Crypto.
- The public key is the identity.
- The private key is stored locally in IndexedDB.
- A display name is a local label, not a unique account name.
- First launch shows onboarding before the identity is persisted: the player can enter a display name, accept or regenerate a generated two-word name, import an existing identity backup, or paste a player code.
- Generated display names are human-readable adjective + animal pairs, not fingerprint-derived hex labels.
- Contact lists show only the display name. When local contacts share a display name, append a short suffix of the player ID; otherwise hide it. Contact details show the full player ID.

### Authentication

1. Client requests a nonce from `POST /api/auth/challenge`.
2. Client signs the nonce with its private key.
3. Client posts the signature to `POST /api/auth/session`.
4. Server verifies the signature and creates a short-lived session.
5. Session is carried in an HttpOnly, SameSite cookie.

No email, password, or central account provider is required.

### Invite links

Invite links act as bearer magic links:

```
https://host/?join=<url-encoded JSON>
```

The JSON carries `{pk, name, exp, sig}`. The signature covers only `{pk, exp}`;
`name` is cosmetic and is never sent to the relay. On acceptance the client
forwards the signed proof `{pk, exp, sig}`, the relay verifies the signature,
expiry, and `pk`, then creates the game. The invite is not stored.

The creator chooses a 1-, 7-, or 30-day lifetime (default 7 days). The relay
rejects an expiry beyond `MAX_INVITE_TTL_MS` (default 90 days). Links are
bearer and multi-recipient: anyone who has an unexpired link can start a game
with the inviter, and the same link can be accepted more than once. There is no
revocation list and no invite storage. The inviter can decline or block
unwanted games through the normal match flow.

A player cannot start a game with an unknown identity without such a proof.
Each accepted invite also consumes one of the accepting player’s invite slots
(see §8, “Game-creation admission”).

The relay does not need a contact graph; participant public keys are sufficient
to route games. Both clients keep each other in a local contact book.

### Recovery and device linking

Key loss is the main risk of decentralized identity.

Required UX:

- Export a recovery code and/or QR.
- Allow an existing device to authorize a new device via QR or one-time token.
- Always provide copyable text for QR codes; QR-only recovery is inaccessible.
- Warn that clearing browser storage can destroy the identity and games.
- The implemented backup/restore path downloads a JSON recovery file and restores it via file upload, carrying the identity, local contacts, and device-only archived games to another device. Contacts carry their pair tokens, so a restored device keeps frictionless play with existing contacts. Multiple devices may share the same identity; this is deliberate for asynchronous play, not a single-device security model.
- A compact player code provides identity-only recovery through copy/paste instead of a file. It is a versioned one-line value (`TTP1.` plus base64url JSON) containing the private key, display name, and creation time. It carries no contacts, games, or statistics. Import validates the keypair by signing a test value before replacing the identity.
- The player code is displayed masked with a reveal toggle.
- Saving the player code to a password manager is best-effort. Chromium uses `navigator.credentials.store(new PasswordCredential(...))`. Firefox captures a transient, non-navigating form submission synchronously, so the code is never sent to the relay. WebKit only captures on a real committing navigation; that is deliberately not attempted because it would POST the private key to the relay. Safari and any other unsupported browser fall back to copy/paste. The saved username is the short fingerprint, not the display name, so a rename updates the same entry.
- Contacts are stored per identity, so restoring a different player code never loads or shows the previous identity's contact book.
- On restore, contacts are rebuilt from every game the relay still retains. This includes closed games that were already reviewed and are not cached on the device. The closed game itself is not added back to the visible log.
- Active games and non-expired archived games are restored from the relay. Device-only archived games remain in the local cache, are copied through the backup when possible, and are ignored gracefully by the relay if they are not present.
- A contact who still holds a pair token can start a new game after the original game has been purged. The restored player's client sees that game and re-adds the contact automatically. A game created after a manual contact deletion overrides the deletion; an older game does not.

## 7. End-to-end encrypted game state

### Suite registry

Every cryptographic choice is named by a stable suite ID. Identities and games
carry the suite they use, so a future switch is a registry change rather than a
migration project.

| Kind | Suite ID | Primitives | Preference | Availability |
|---|---|---|---|---|
| Signing | `es256p-v1` | ECDSA P-256 + SHA-256 | 1 | Every supported browser |
| Game KEM | `mlkem768-ecdh256-v1` | ECDH P-256 ‖ ML-KEM-768 wrapped secret → HKDF-SHA256 → AES-256-GCM | 1 | Chrome/Edge 155+, Node 24 relay; Firefox release and Safari stay classical until native ML-KEM ships |
| Game KEM | `ecdh256-v1` | ECDH P-256 → HKDF-SHA256 → AES-256-GCM | 2 | Every supported browser |
| Read-only | `tetralattice` domains | Pre-rename game keys | n/a | Existing games only |

Suite IDs are part of the HKDF info strings, so a key derived for one suite can
never be confused with another.

### Identity v2

- The signing key remains ECDSA P-256. Existing identities keep their exact
  public key string and private key, so contacts, sessions, pair tokens, and old
  games keep working when the record is upgraded in place.
- A v2 identity may also carry a long-term ML-KEM-768 keypair. The private value
  is stored and exported as a raw seed; the public key is advertised out of band
  in signed invites, contact shares, game profiles, backups, and player codes.
- The KEM key is generated only when the browser supports ML-KEM. Firefox
  release and Safari continue with `ecdh256-v1` and advertise no KEM key.
- Identity recovery must be current: restoring a pre-v2 backup creates a new
  KEM keypair, so hybrid games created under the old KEM key become unreadable.
  Contact and game data are unaffected.

### Key derivation

Both players know each other’s signing public keys and, when advertised, their
ML-KEM public keys. For each game:

1. Derive the classical pairwise secret with ECDH.
2. Choose the first suite both peers support. If `mlkem768-ecdh256-v1` is
   available, the creator generates a random 32-byte secret and wraps it to both
   participants with ML-KEM-768. The two wrapped copies are stored as the game’s
   opaque `keyShare` metadata, so either side can re-derive the key from its own
   long-term KEM key without relying on hidden device state.
3. Derive the game key with HKDF:
   - salt = random per-game `game_salt` (stored as metadata),
   - input keying material = ECDH secret, or ECDH ‖ per-game secret for the
     hybrid suite,
   - info = `tetractoe:v3:kem:mlkem768-ecdh256-v1:<gameId>` for the hybrid suite,
     `tetractoe:v1:<gameId>` for `ecdh256-v1`, and `tetralattice:v1:<gameId>` for
     pre-rename games.
4. Use the derived key for AES-256-GCM.

The relay stores `game_salt` and `keyShare` but cannot derive the key. It never
parses `keyShare`. ML-KEM decapsulation of a tampered ciphertext returns a
different secret rather than an error; the wrapped secret then fails AES-GCM
authentication, so a tampered share is rejected. A game with a `keyShare` never
falls back to a classical key; that would hide a stripped or altered share.

Contact shares use the same negotiation. A version 2 share wraps a random secret
to the recipient’s advertised ML-KEM key and mixes it into the ECDH-derived key;
version 1 shares keep their original derivation. Web Push stays on P-256 because
RFC 8291/8292 requires it; that layer is independent of board encryption.

### Future suite switching

To add or reorder a suite:

1. Add its constants and primitives to `packages/crypto`, plus a registry entry
   and preference position.
2. Teach negotiation which peers support it. Game creation and rematches already
   pick the first common KEM suite; signing suites are selected from the
   identity record.
3. If a signature suite changes, add it to the relay’s accepted-suite whitelist
   and raise the envelope/profile signature schema cap to fit it. The relay only
   verifies signatures; it never derives game keys.
4. Keep old suites in the decrypt fallback forever. Old games keep their suite
   through the stored domain, `keyShare`, or legacy genesis hash; no game or
   identity migration is needed.

**ML-DSA identities are deliberately deferred.** The P-256 signature stays the
only accepted signing suite for now. It turns on by:

1. *Default trigger:* Safari and Firefox release ship ML-DSA in WebCrypto. Add
   the registry entry, relay whitelist, and a signature cap of roughly 6200
   characters, then dual-sign new envelopes.
2. *Early activation:* a vetted, pinned PQClean-WASM or `@noble/post-quantum`
   implementation lazy-loaded only when native support is missing. It must pass
   NIST ACVP known-answer vectors and prove browser-native ↔ polyfill ↔ Node
   relay interoperability in CI. Do not hand-roll classical ECDSA; a single
   biased-nonce leak there is catastrophic.
3. Dual-sign only if the ML-DSA half is mandatory for identities that advertise
   it. Otherwise a malicious relay could strip the extra signature and the layer
   would be decorative. Cost: about 4.4 KB per signature and longer invites that
   carry the ML-DSA public key.

Key-at-rest passphrase wrapping remains deferred; the v2 identity record is the
natural hook if that changes.

### Envelope

Each move is an encrypted full-state snapshot:

```ts
interface MoveEnvelope {
  gameId: string;
  seq: number;
  actorPubkey: string;
  ciphertext: string; // base64 AES-GCM output
  iv: string;         // base64
  prevHash: string;   // hash of previous envelope, or genesis hash
  signature: string;  // actor signature over canonical envelope fields
}
```

AAD binds the ciphertext to:

- game ID,
- sequence,
- actor public key,
- previous hash.

The `prevHash` chain lets clients detect reordering, substitution, or truncation.

### Server verification

The server verifies only:

- actor is a participant,
- signature is valid for that actor,
- `seq` is exactly `last_seq + 1`,
- `prevHash` matches the stored previous hash,
- payload sizes are within limits.

The server does not inspect plaintext, validate moves, or determine winners.

### Client sync

- Fetch the newest encrypted snapshots; older move snapshots are not retained by the relay.
- While the app is open, a metadata-only update hint arrives over Server-Sent Events; the client then fetches the snapshot through the normal API. Hints carry only a game ID and its sequence/closed state, never ciphertext.
- The stream is optional. A global connection cap sheds new streams under load instead of dropping established ones. Rejected or failed streams make the client back off with jitter and fall back to slower polling, so capacity pressure does not turn into a polling flood; while the stream is held, polling continues at a slower safety cadence.
- Append every decrypted state to the device’s local game history.
- Decrypt with the derived game key.
- Validate signatures and hash chain; use the local history as the previous state when the relay returns only the newest snapshot.
- Validate rules against the previous state.
- Render.
- On move: encrypt new state, sign, post with expected sequence.
- On `409`: refetch, decrypt, reconcile, retry.
- On decrypt/validation failure: show a neutral sync error and reload.

### Debug/dev mode

Production never decrypts server-side. A separate dev mode may store plaintext or use test keys for debugging. This must not be enabled in production.

## 8. Server API

### Auth

- `POST /api/auth/challenge` → nonce
- `POST /api/auth/session` → session cookie

### Players

- There is no per-player table and no identity registry. Established status and
  outstanding invite counts are derived from game metadata.
- Display names remain client-side.

### Game-creation admission

New games are priced in client CPU and bounded per identity.

- An existing open game for the pair is reused; no row is written, so it costs
  nothing.
- A fresh pair token, or any retained game between the pair, allows play without
  work. A first game can only exist because a valid invite was accepted, so the
  game itself proves the contact relationship.
- A valid but expired pair token still proves the pair; it requires a moderate
  proof of work and no invite.
- A new pair requires a valid invite proof. Work is moderate when both identities
  are established and heavier when either is new. It consumes one invite slot.
- Anything else is rejected.

The relay mints an in-memory challenge in `POST /api/pow/challenge` and in the
`428` response from `POST /api/games`. The client solves it in a Web Worker and
retries once; the server verifies a single hash.

Pair tokens are stateless HMACs over `{v, a, b, exp}` for the sorted pair. They
are fresh-minted in every response that exposes a game, so active pairs never
see them expire. They remain valid as proof of the pair forever; once stale, they
only add proof-of-work friction. Token lifetime is separate from game retention.

Invite slots: at most three outstanding charged games per player. A slot frees
when the opponent first moves in that charged game (making it two-sided) or when
the game closes or is purged. Moves by the creator never free their own slots.

### Games

- `POST /api/games` — create or reopen the single open game for a participant
  pair. The body may carry `invite`, `pairToken`, and `pow`. If an open game
  already exists, it is returned instead of creating a duplicate.
- `GET /api/games` — list games where the current identity is a participant, with metadata only.
- `GET /api/games/:id` — return latest encrypted move and game metadata.
- `POST /api/games/:id/moves` — append an encrypted move envelope. Closed games reject moves.
- `POST /api/games/:id/close` — mark a finished game closed so it leaves the active list and cannot be reused as an active game.
- `POST /api/games/:id/profile` — replace the authenticated participant's encrypted display-name profile. Profiles on retained archived games can also be updated so old games do not keep stale names.
- `POST /api/games/:id/nudge` — send an on-demand reminder to the opponent if the game is open, the opponent owns the turn, and the last move is at least six hours old. No nudge schedule or history is stored.
- Forfeiture is an encrypted state transition, not a server adjudication action.

### Live updates

- `GET /api/events` — an authenticated Server-Sent Events stream. After a move, rematch, match response, or game close, the relay sends a metadata-only hint (`kind`, `gameId`, `lastSeq`, `updatedAt`, `closedAt`). The client then fetches the encrypted snapshot from the normal API. Hints never carry ciphertext or decrypted state.
- Streams are capped per identity because multiple devices may share one identity, and globally so the relay can shed new streams while keeping established ones open. A rejected stream receives `503` with `Retry-After`; clients back off with jitter and poll more slowly. Heartbeats keep streams alive and close streams whose session has expired.

### Notifications

- The match list and game screen receive live update hints over Server-Sent Events while the app is open. Polling remains the fallback when the stream is unavailable, so sync still works without it; while the client is backing off from a failed or shed stream, that polling slows to a minute.
- After the first remote move sent from a device, the game offers to enable notifications. Accepting asks the browser for notification permission, stores the push subscription, and turns notifications on for that device; declining leaves them off and the offer is not repeated.
- Opt-in Web Push subscriptions are tied to participant public keys. The relay sends the other participant a generic notification containing only a game ID; board state and names are never sent.
- Notifications have no server-side schedule or preference. The relay stores only the push subscriptions needed to deliver them.
- A player whose opponent has been waiting for six hours can press **Nudge**. The relay verifies that the requester is a participant, the game is open, the opponent owns the turn, and the last move is at least six hours old, then sends a generic push to the opponent. Duplicate nudges for the same turn are suppressed in memory only.
- Nudges are optional even when notifications are on. Each device stores an `Allow nudges` preference in the app's local IndexedDB. The service worker reads it and silently drops nudge pushes when it is off; the relay never learns the preference.
- Each encrypted move carries the sender's nudge preference. The recipient reads it from the decrypted move and hides the nudge button when the opponent has opted out. This is advisory for the sender's UI; delivery is still enforced by the recipient's service worker.
- The relay stores no nudge preference and no scheduled reminder.
- The receiving device keeps a local game-ID-to-opponent-name index. The service worker reads it to show the decrypted display name in the notification, falling back to the generic relay text when no local name exists. For a nudge, it shows “Name is waiting for your move.”
- A service worker displays the notification and opens the matching game when clicked, reusing an open app window when possible.
- VAPID keys are persisted by the relay unless supplied through environment variables.
- The browser's push service necessarily sees the subscription endpoint and generic notification metadata.

## 9. Data model

```sql
CREATE TABLE games (
  id TEXT PRIMARY KEY,
  player_a TEXT NOT NULL,
  player_b TEXT NOT NULL,
  game_salt BLOB NOT NULL,
  genesis_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  last_hash TEXT NOT NULL,
  closed_at TEXT,
  last_actor TEXT,
  both_moved INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  invite_charged INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE relay_secrets (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pair_token_secret TEXT NOT NULL
);

CREATE TABLE moves (
  game_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  actor_pubkey TEXT NOT NULL,
  ciphertext BLOB NOT NULL,
  iv BLOB NOT NULL,
  prev_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (game_id, seq)
);
```

No plaintext board, pieces, turn, or result is stored.

The previous `identities` table is gone. `both_moved`, `created_by`, and
`invite_charged` are metadata derived from games: they let the relay tell whether
a pair has played both sides, who accepted an invite, and how many outstanding
invite slots a player is using. No per-player counters are stored.
`relay_secrets` holds a single relay signing key, not player data.

Open games that never become two-sided are purged after 14 days by default;
closed games after 30 days. This bounds creation-side storage to request rate ×
retention.

The `moves` table is a sync buffer, not the game log. The relay keeps the two newest encrypted snapshots for each game so a client can validate the latest transition, and drops older snapshots after every move. The complete move history lives in each client’s local game cache and travels only in exports, shares, and identity backups.

## 10. Client architecture

### Main screens

- Onboarding / identity creation.
- Contact book.
- Match list (“Your turn” filter).
- Game screen.
- Invite acceptance.
- Recovery/export/device linking.
- Rules/help.
- Settings: theme, UI scale, notifications, backups, blocked players, deleted-game recovery. The Settings screen is reachable from every screen and stacks above the screen it was opened from, so Back returns there. The 3D view toggle sits below the board as a compact control.

### State management

- Local UI state: React.
- Server state: TanStack Query or a small custom cache.
- Contact book and private key: IndexedDB.
- Game state: decrypted locally; the current state and every locally observed move are kept in IndexedDB so review, statistics, exports, and backups do not depend on the relay retaining old moves.
- Move history is device-only data. It is never uploaded to the relay, but travels in contact exports, shares, and identity backups.

### Rendering

The default board is a real DOM grid of 16 `<button>` elements.

- **Top-down view:** flat CSS/SVG pieces; default.
- **3D view:** a real WebGL renderer built with Three.js. The renderer module is dynamically imported only when the player switches to 3D view, so its code and dependencies are not part of the initial client load. It renders a three-dimensional board with three-dimensional pieces, lighting, and shadows.
- In 3D view, transparent DOM buttons are positioned over the projected board cells. They carry the same accessible labels and keyboard behavior as the top-down board. The WebGL canvas itself is `aria-hidden`.

Both views use the same accessible controls, labels, and keyboard behavior. Decorative 3D layers are `aria-hidden`.

The top-down view must encode size redundantly:

- the actual painted diameter of the piece,
- the full attribute description in the accessible label.

The 3D view is optional and never required to play.

## 11. Accessibility requirements

Accessibility is a primary requirement, not a polish step.

### Scaling and layout

- All sizing in `rem`, derived from a user-controlled UI scale (25–300%).
- The scale control opens in a fixed-size dialog that accepts a typed percentage, so the page can rescale live without moving the slider under the pointer.
- Respect browser zoom and Android font/display scaling.
- Do not disable zoom; use `user-scalable=yes`.
- Allow page and board scrolling/panning at large scales.
- Never shrink text or controls to fit a viewport.
- Use fluid layouts, wrapping, and container queries.
- Minimum touch target: 48×48 CSS px at 100%, scaling proportionally with the user's choice.
- No text truncation without an accessible expansion.

### UI stability

- Prefer one status bar per screen. `ScreenStatus` carries the most important message: an error first, then a pending label, then normal status copy.
- Connection text is only shown when something is wrong or still connecting. There is no persistent global "connected" banner.
- Do not leave empty reserved slots around screen titles. If space is genuinely needed while data loads, use a placeholder that resembles the content it replaces, such as a card skeleton, the statistics grid, or a board-sized block.
- Keep contextual information next to its context. The current piece, piece pool, and turn guidance stay in the game panel; rematch and match offers keep their notices and controls together in the offer panel.
- Short confirmations for copy, share, backup, and similar actions use `InlineFeedback` only where that action lives. It renders nothing when empty.
- User-initiated panels and modal dialogs may still change size. Automatic loading and connection changes should not create empty gaps.
- Add a Playwright bounding-box check when adding a new asynchronous status surface.

### Contrast and redundant encoding

- WCAG 2.2 AA: 4.5:1 text, 3:1 non-text, visible focus indicators.
- Sanctuary, dark, light, high-contrast dark, and high-contrast light themes.
- Sanctuary is the default theme. Honor `prefers-contrast` (selecting the high-contrast theme that matches `prefers-color-scheme`) and `prefers-reduced-motion`.
- Never rely on color alone:
  - color: strong outlines and optional text badges,
  - shape: circle (3-axis bored sphere in 3D) vs triangle (tetrahedron in 3D),
  - size: actual piece diameter in top-down and 3D views,
  - Hollow/Solid: visible hole.
- Use vector shapes and strokes that scale cleanly; avoid thin lines.

### Screen reader and keyboard

- `role="grid"` with rows and gridcells.
- Arrow-key navigation; roving tabindex.
- Each cell announces coordinates and contents, e.g. “C2, Big Round Dark Solid.” Coordinates are exposed in accessible labels but are not printed visibly on the board.
- The piece pool is a 4×4 grid of buttons matching the board cell size. Used pieces remain visible but are disabled and greyed out.
- A live region announces turns, placements, handoffs, wins, and errors.
- All actions are keyboard-operable.
- No hover-only affordances and no drag gestures.

### Motor and cognitive

- Large targets and generous spacing.
- No timed moves.
- Optional “confirm move” step.
- Clear turn state: what to place, what to choose next.
- Accessible rules/help.
- Reduced motion honored; no auto-spinning board.

### Identity and recovery accessibility

- Invite links, recovery codes, and player IDs shown as large selectable text.
- QR codes always have a copyable text equivalent.
- Contact cards announce the display name, plus a short player-ID suffix when names collide.
- Error and retry states announced in a live region.

## 12. PWA and production deployment

### PWA

- Vite + PWA plugin; manifest and service worker.
- Installable on Android Chrome.
- Offline app shell and Offline Game mode.
- Async games require network.
- Request persistent storage and warn about key loss.

### Production

- Relay binds to `127.0.0.1:3000` on the VPS behind Caddy in the same Compose stack.
- Caddy terminates TLS, renews certificates, and proxies to the relay over the private Compose network.
- The public hostname comes from `TETRACTOE_DOMAIN` at deploy time; the real domain is never stored in the repository.
- The relay trusts only the Compose network for `X-Forwarded-For`, so per-IP limits see the real client address.
- Android device installs the PWA over HTTPS.
- No native app store packaging is required.
- Transport is HTTPS, not identity; keep keypair signatures.

### Later Android packaging

- Capacitor wrapper for APK/Play Store.
- Requires JDK 17 and Android SDK.
- Push notifications require an FCM project or Web Push setup.

## 13. Testing

### Rules and crypto

- Unit tests for piece generation, legal turn transitions, all win lines, draw state.
- Property tests for invariants.
- Crypto tests: key derivation agreement, encrypt/decrypt, signature verification, tamper detection, hash-chain validation, hybrid suite negotiation, tampered `keyShare` rejection, and old bundle/share compatibility.
- Suite IDs and HKDF info strings are pinned by fixed-input tests.

### Server

- API integration tests: auth, game creation, move append, sequence conflicts, unauthorized access.
- Verify database contains no plaintext state.

### Client

- Playwright full-game flow in two browser contexts.
- Top-down/3D toggle, keyboard-only play, invite flow, recovery export.
- axe-core with zero critical/serious violations.

### Accessibility matrix

- Viewports: 320 px, 360 px, 768 px, 1280 px.
- UI scale: 25%, 50%, 100%, 150%, 200%, 300%.
- Browser zoom: 100%, 200%, 400%.
- Themes: light, dark, sanctuary, high-contrast dark, high-contrast light.
- Input: touch, keyboard, screen reader, switch access where possible.
- Manual screen-reader checks on Android TalkBack and desktop NVDA (VoiceOver if available).

## 14. Milestones

1. **Scaffold** — React/Vite, PWA shell, CSP, accessibility tokens, shared types.
2. **Rules engine** — pieces, turns, win/draw detection, tests.
3. **Crypto and identity** — keypair, signed auth, ECDH/HKDF, invite links.
4. **Accessible top-down client** — board, tray, turn flow, offline play.
5. **3D view** — lazy-loaded WebGL board, accessible DOM overlay, top-down fallback, reduced motion.
6. **Encrypted relay** — games, encrypted moves, signatures, hash chain.
7. **Async sync** — match list, live update hints (SSE), polling fallback, conflict recovery.
8. **VPS deployment** — SQLite, Caddy HTTPS, Android PWA test.
9. **Accessibility audit** — scaling, contrast, keyboard, screen reader.

## 15. Acceptance criteria

- An Android phone and a desktop can complete a full asynchronous game.
- The server database contains no readable game state.
- Both clients decrypt, validate, and agree on the result.
- Keyboard-only and screen-reader playthroughs are possible.
- No clipped content at 320 px width, 25% or 300% UI scale, or 200% browser zoom.
- 3D is optional; the top-down view is always available.
- Invite, recovery, and contact screens are keyboard- and screen-reader-operable.

## 16. Implementation status

The design described above is implemented:

- Rules engine with opening handoff, placement, handoff, win/draw detection, offline game mode, and a local Automa practice opponent.
- P-256 identity, signed auth, signed invite links with creator-selected lifetimes, per-identity local contact book, identity backup/restore, and a compact copy/paste player code.
- First-run onboarding with a generated word display name, custom name entry, identity import, and player-code restore.
- E2EE game envelopes with ECDH/HKDF, AES-GCM, ECDSA signatures, and hash chaining.
- Suite-tagged game keys with an ML-KEM-768 hybrid when both peers support it,
  a classical fallback, and opaque `keyShare` metadata that the relay never parses.
- Blind relay with SQLite; no plaintext game state is stored.
- Live update hints over Server-Sent Events with a polling fallback for async match list and game sync.
- Opt-in Web Push notifications with a service worker push handler, on-demand nudges, and game deep links.
- React PWA with top-down and 3D views.
- Accessibility settings, screen-reader labels, keyboard board navigation, high contrast, and text board descriptions.
- Production CSP and security headers.
- Unit tests and Playwright E2E/WCAG tests.

Known gaps for later releases:

- Native APK/Play Store packaging is not implemented.
- Contact names are local, but encrypted per-game display-name profiles exchange the current name between players.
- True device-linking/QR recovery is not implemented; backup/restore and the copy/paste player code are the recovery and multi-device transfer paths.
- Multiple devices can use the same identity. Games sync from the relay, and the backup carries contacts plus device-only archived games that the relay does not retain.
- Contacts whose games have all been purged, and who never start a new game or send an invite, cannot be recovered automatically.

## 17. Risks and open questions

- **Key loss:** decentralized identity has no central recovery. Recovery/device-linking UX must be excellent.
- **Single-host capacity:** one VPS serves all players; plan capacity and backups.
- **Browser crypto/storage:** XSS and storage eviction are real risks; use CSP, minimal dependencies, and persistent-storage requests.
- **No server validation:** bugs can propagate; clients must validate and handle sync errors calmly.
- **Metadata leakage:** the relay still sees participants, sequence, timing, and message sizes. Hybrid games also store a larger opaque `keyShare` (about 3 KB of public ML-KEM material), which the relay cannot use to derive the key.
- **KEM key continuity:** a hybrid game needs the long-term ML-KEM key that existed when it was created. Current backups and player codes carry it; restoring an older identity record creates a new KEM key and loses access to those newer hybrid games.
- **Name:** “Tetractoe” is a working title; do a quick trademark/domain/SEO search before release.
- **Push notifications:** Web Push relies on browser vendor push services. The payload is generic and contains only a game ID, but subscription endpoints and delivery metadata are visible to those services. Nudges reveal only that a participant asked for a turn reminder.
