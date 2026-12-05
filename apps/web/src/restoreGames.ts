import { fingerprintFromJwk } from "@tetractoe/crypto";
import { getGame, getGames, markGameReviewed } from "./api";
import { fallbackDisplayName } from "./displayNames";
import {
  loadGameState,
  loadPeerProfile,
  peerPubkeyFor,
  playerIndexFor,
} from "./game";
import {
  loadCachedGames,
  saveCachedGames,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "./storage";

export interface RestoreGamesResult {
  restored: number;
  skipped: number;
}

/**
 * Fetches every closed game still retained by the relay and stores it locally.
 * Restored games are marked acknowledged so they appear in the game log rather
 * than "Finished games to review".
 */
export async function restoreClosedGames(
  identity: StoredIdentity,
  contacts: Contact[],
): Promise<RestoreGamesResult> {
  const closedMetas = (await getGames()).filter((meta) => meta.closedAt !== null);
  const owner = identity.publicKeyId;
  const cached = await loadCachedGames(owner);
  const byId = new Map(cached.map((game) => [game.meta.id, game]));
  const missingClosedMetas = closedMetas.filter((meta) => !byId.has(meta.id));
  const acknowledgedAt = new Date().toISOString();
  let restored = 0;
  let skipped = 0;

  for (const meta of missingClosedMetas) {
    try {
      const detail = await getGame(meta.id);
      const peer = peerPubkeyFor(meta, owner);
      const { state, history } = await loadGameState(detail, identity, peer);
      const myIndex = playerIndexFor(meta, owner);
      const fingerprint = await fingerprintFromJwk(JSON.parse(peer) as JsonWebKey);
      const contact = contacts.find((item) => item.pubkey === peer);
      let remoteName: string | null = null;
      try {
        remoteName = (await loadPeerProfile(detail, identity, peer)).displayName;
      } catch {
        // Fall back to the local contact name if the profile cannot be read.
      }

      const summary: CachedGame = {
        meta: detail.game,
        state,
        history,
        myIndex,
        peer,
        peerName: remoteName ?? contact?.name ?? fallbackDisplayName(fingerprint),
        fingerprint,
        resultAcknowledgedAt: detail.game.reviewedAt ?? acknowledgedAt,
      };
      byId.set(summary.meta.id, summary);
      // Restored games are filed in the log, so make sure the relay records the
      // same review. Otherwise a second deletion would resurrect them.
      if (!summary.meta.reviewedAt) {
        void markGameReviewed(summary.meta.id).catch(() => {});
      }
      restored += 1;
    } catch {
      skipped += 1;
    }
  }

  if (restored > 0) {
    await saveCachedGames(owner, [...byId.values()]);
  }

  return { restored, skipped };
}
