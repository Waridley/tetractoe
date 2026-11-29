import type { CachedGame, Contact } from "./storage";

export interface GameWithRemoteName extends CachedGame {
  remoteName: string | null;
}

export interface ResolvedPeerNames {
  names: Map<string, string>;
  fingerprints: Map<string, string>;
}

function isActive(game: GameWithRemoteName): boolean {
  return game.state.status === "active" && !game.meta.closedAt;
}

/**
 * Profiles are stored per game, so an archived game may hold an older name
 * than the active game or a newer archived game. Resolve exactly one canonical
 * name per peer so list refreshes cannot flip between those values.
 */
export function resolvePeerNames(
  games: GameWithRemoteName[],
  contacts: Contact[],
): ResolvedPeerNames {
  const gamesByPeer = new Map<string, GameWithRemoteName[]>();
  for (const game of games) {
    const list = gamesByPeer.get(game.peer) ?? [];
    list.push(game);
    gamesByPeer.set(game.peer, list);
  }

  const names = new Map<string, string>();
  const fingerprints = new Map<string, string>();

  for (const [peer, peerGames] of gamesByPeer) {
    const ordered = [...peerGames].sort((a, b) => {
      const aActive = isActive(a);
      const bActive = isActive(b);
      if (aActive !== bActive) {
        return aActive ? -1 : 1;
      }
      return Date.parse(b.meta.updatedAt) - Date.parse(a.meta.updatedAt);
    });

    const preferred = ordered[0];
    const existing = contacts.find((contact) => contact.pubkey === peer);
    const name = preferred.remoteName ?? existing?.name ?? preferred.peerName;

    names.set(peer, name);
    fingerprints.set(peer, preferred.fingerprint || existing?.fingerprint || "");
  }

  return { names, fingerprints };
}
