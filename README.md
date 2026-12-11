# Tetractoe

[![CI](https://github.com/Waridley/tetractoe/actions/workflows/ci.yml/badge.svg)](https://github.com/Waridley/tetractoe/actions/workflows/ci.yml)

An asynchronous, encrypted, two-player four-in-a-line strategy game built as a PWA for Android and desktop browsers.

## Documentation

- [DEVELOPMENT.md](DEVELOPMENT.md) — local setup, tests, continuous integration, and performance tooling.
- [DEPLOYMENT.md](DEPLOYMENT.md) — requirements, configuration, and native or Docker deployment.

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

## AI Disclaimer

The vast majority of the work was done with DeepSeek-V4.1-Flash-1017 running in Strata on local hardware, with some additional help from GLM-5.3 and Gemini 4 Neon using OpenCode Zen credits I happened to already have.

This project was so small in scope and relatively unimportant that it would simply not have existed prior to LLM's. Feel free to ignore it. I freely admit I do not know as much JS or Node as I do Rust or even Java, and haven't read much of the code myself. The code is public because I do not feel any entitlement to keeping it to myself. I've done my best to utilize AI as ethically as I could given the scope of the project. AI is a tool, and Capitalism is wielding it like a weapon, but I am at least glad it was able to help me make an accessible Quarto clone that my fianceé and I can play when we're not physically together.

## License

Tetractoe is © 2026 Waridley and is licensed under the [European Union Public Licence v. 1.2](https://joinup.ec.europa.eu/collection/eupl/eupl-text-eupl-12) (EUPL-1.2). The full license text is in [LICENSE](LICENSE).

The EUPL is a copyleft license. It is compatible with several other open-source licenses, including AGPL-3.0, GPL-3.0, MPL-2.0, and LGPL-3.0; the appendix of the license lists them all.
