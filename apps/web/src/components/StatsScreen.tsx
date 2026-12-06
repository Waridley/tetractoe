import { useEffect, useState } from "react";
import { getGame, getGames, isRelayUnavailable } from "../api";
import { loadGameState, peerPubkeyFor, playerIndexFor } from "../game";
import { loadCachedGames, type CachedGame, type StoredIdentity } from "../storage";
import {
  recordGames,
  totalPlayerStats,
  type GameStatsInput,
  type PlayerStats,
} from "../stats";
import { StatValue } from "./StatValue";
import { ScreenStatus } from "./ScreenStatus";
import { StatsSkeleton } from "./LoadingSkeleton";

interface StatsScreenProps {
  identity: StoredIdentity;
  offline: boolean;
  relayReady: boolean;
  onBack: () => void;
  onRelayUnavailable: () => void;
}

function statsInputsForGames(games: CachedGame[]): GameStatsInput[] {
  return games.map((game) => ({
    gameId: game.meta.id,
    peer: game.peer,
    myIndex: game.myIndex,
    state: game.state,
    ...(game.history ? { history: game.history } : {}),
    savedAt: game.meta.updatedAt,
  }));
}

export function StatsScreen({
  identity,
  offline,
  relayReady,
  onBack,
  onRelayUnavailable,
}: StatsScreenProps) {
  const [stats, setStats] = useState<PlayerStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadLocal() {
      try {
        const cached = await loadCachedGames(identity.publicKeyId);
        const store = await recordGames(identity.publicKeyId, statsInputsForGames(cached));
        if (!cancelled) {
          setStats(totalPlayerStats(Object.values(store.games)));
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setStats(totalPlayerStats([]));
          setLoading(false);
        }
      }
    }

    async function loadFromRelay() {
      if (!relayReady) {
        return;
      }
      if (!cancelled) {
        setRefreshing(true);
        setError(null);
      }

      try {
        const metas = await getGames();
        const cached = await loadCachedGames(identity.publicKeyId);
        const cachedById = new Map(cached.map((game) => [game.meta.id, game]));
        const entries: GameStatsInput[] = [];

        await Promise.all(
          metas.map(async (meta) => {
            try {
              const detail = await getGame(meta.id);
              const peer = peerPubkeyFor(detail.game, identity.publicKeyId);
              const loaded = await loadGameState(
                detail,
                identity,
                peer,
                cachedById.get(meta.id)?.history,
              );
              entries.push({
                gameId: detail.game.id,
                peer,
                myIndex: playerIndexFor(detail.game, identity.publicKeyId),
                state: loaded.state,
                history: loaded.history,
                savedAt: detail.game.updatedAt,
              });
            } catch {
              // A game that cannot be read still contributes any cached stats.
            }
          }),
        );

        if (cancelled) {
          return;
        }

        const store = await recordGames(identity.publicKeyId, entries);
        setStats(totalPlayerStats(Object.values(store.games)));
      } catch (caught) {
        if (cancelled) {
          return;
        }
        if (isRelayUnavailable(caught)) {
          onRelayUnavailable();
        } else {
          setError(caught instanceof Error ? caught.message : "Could not update statistics.");
        }
      } finally {
        if (!cancelled) {
          setRefreshing(false);
        }
      }
    }

    void loadLocal();
    void loadFromRelay();

    return () => {
      cancelled = true;
    };
  }, [identity, onRelayUnavailable, relayReady]);

  return (
    <div>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          <span aria-hidden="true">←</span> Back
        </button>
      </div>

      <section className="join-card" aria-labelledby="stats-heading">
        <h2 id="stats-heading">Your Statistics</h2>
        <p className="muted">
          Your results and move counts are saved with your player.
        </p>

        <ScreenStatus
          indicator={
            offline
              ? "none"
              : loading || refreshing
                ? "spinner"
                : relayReady
                  ? "check"
                  : "none"
          }
          text={
            offline
              ? "You're offline. Showing saved statistics."
              : loading
                ? "Loading statistics…"
                : refreshing
                  ? "Updating statistics from saved games…"
                  : relayReady
                    ? "Statistics are up to date."
                    : "Statistics are unavailable right now."
          }
          error={error}
        />

        {loading ? (
          <StatsSkeleton />
        ) : (
          <dl className="stats-grid">
            <StatValue label="Completed games" value={stats?.completedGames ?? 0} />
            <StatValue label="Wins" value={stats?.wins ?? 0} />
            <StatValue label="Losses" value={stats?.losses ?? 0} />
            <StatValue label="Draws" value={stats?.draws ?? 0} />
          </dl>
        )}
      </section>
    </div>
  );
}
