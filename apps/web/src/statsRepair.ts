import { getGame } from "./api";
import { loadGameState, playerIndexFor } from "./game";
import { isCompleteHistory } from "./history";
import { peerStatsDigest, recordGames } from "./stats";
import {
  loadCachedGames,
  loadStatsStore,
  saveCachedGame,
  type CachedGame,
  type StoredIdentity,
} from "./storage";

/**
 * Guards against overlapping repairs while the game list polls, and remembers
 * games whose history could not be rebuilt (purged from the relay) so a
 * permanently divergent digest does not cause refetch storms.
 */
const repairingPeers = new Set<string>();
const unrepairableGames = new Set<string>();

/**
 * Compares locally computed statistics digests against the digests published
 * by peers and rebuilds drifted local records. Only games still cached on this
 * device are repaired, so independently deleted game logs are never
 * resurrected; peers that deleted different games simply keep divergent
 * digests. Divergence between exact records is left to the manual history
 * import, which overwrites local records.
 */
export async function repairPeerStatsFromDigests(
  identity: StoredIdentity,
  digests: Map<string, string>,
): Promise<void> {
  for (const [peer, remoteDigest] of digests) {
    if (repairingPeers.has(peer)) {
      continue;
    }
    repairingPeers.add(peer);
    try {
      const localDigest = await peerStatsDigest(identity.publicKeyId, peer);
      if (localDigest !== remoteDigest) {
        await repairPeerStats(identity, peer);
      }
    } catch {
      // Repair is best-effort; statistics stay as they are.
    } finally {
      repairingPeers.delete(peer);
    }
  }
}

async function repairPeerStats(identity: StoredIdentity, peer: string): Promise<number> {
  const owner = identity.publicKeyId;
  const [cached, store] = await Promise.all([loadCachedGames(owner), loadStatsStore(owner)]);
  const candidates = cached.filter((game) => {
    if (game.peer !== peer || unrepairableGames.has(game.meta.id)) {
      return false;
    }
    const record = store.games[game.meta.id];
    return !record || !record.exact;
  });

  let repaired = 0;
  for (const game of candidates) {
    try {
      if (isCompleteHistory(game.history, game.state)) {
        await recordGames(owner, [
          {
            gameId: game.meta.id,
            peer,
            myIndex: playerIndexFor(game.meta, owner),
            state: game.state,
            history: game.history,
            savedAt: game.meta.updatedAt,
          },
        ]);
        repaired += 1;
        continue;
      }

      const detail = await getGame(game.meta.id);
      const loaded = await loadGameState(detail, identity, peer, game.history);
      const { history } = loaded;
      if (!isCompleteHistory(history, loaded.state)) {
        unrepairableGames.add(game.meta.id);
        continue;
      }
      await saveCachedGame(owner, {
        ...game,
        meta: detail.game,
        state: loaded.state,
        history,
      });
      await recordGames(owner, [
        {
          gameId: game.meta.id,
          peer,
          myIndex: playerIndexFor(detail.game, owner),
          state: loaded.state,
          history,
          savedAt: detail.game.updatedAt,
        },
      ]);
      repaired += 1;
    } catch {
      unrepairableGames.add(game.meta.id);
    }
  }
  return repaired;
}

/**
 * Collects the published digests for peers seen while loading games so the
 * repair pass can run once per refresh.
 */
export function peerDigestsFromGames(
  games: Array<{ peer: string; statsDigest?: string | null }>,
): Map<string, string> {
  const digests = new Map<string, string>();
  for (const game of games) {
    if (game.statsDigest) {
      digests.set(game.peer, game.statsDigest);
    }
  }
  return digests;
}
