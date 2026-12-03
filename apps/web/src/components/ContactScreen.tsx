import { useCallback, useEffect, useRef, useState } from "react";
import type { GameState } from "@tetractoe/rules";
import {
  getGame,
  getGames,
  isRelayUnavailable,
} from "../api";
import {
  loadGameState,
  playerIndexFor,
} from "../game";
import { compareGamesByEndedDesc, gameResult, isActiveGame } from "../gameSummary";
import { syncAcknowledgedReviews } from "../reviewSync";
import {
  loadCachedGames,
  saveCachedGame,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "../storage";
import {
  opponentStats,
  recordGames,
  recordsForPeer,
  totalPlayerStats,
  type GameStatsInput,
  type StatsStore,
} from "../stats";
import { ContactActionDialog, type ContactActionKind } from "./ContactActionDialog";
import { Throbber } from "./Throbber";

interface ContactScreenProps {
  identity: StoredIdentity;
  contact: Contact;
  offline: boolean;
  relayReady: boolean;
  gamesVersion: number;
  onBack: () => void;
  onOpenGame: (gameId: string, peerName: string) => void;
  onCreateGame: (contact: Contact) => void;
  onBlock: (contact: Contact) => Promise<void>;
  onDelete: (contact: Contact) => Promise<void>;
  onRelayUnavailable: () => void;
}

function gameTimestamp(summary: CachedGame): string {
  return summary.meta.closedAt ?? summary.meta.updatedAt;
}

function statsInputsForGames(games: CachedGame[]): GameStatsInput[] {
  return games.map((game) => ({
    gameId: game.meta.id,
    peer: game.peer,
    myIndex: game.myIndex,
    state: game.state,
  }));
}

export function ContactScreen({
  identity,
  contact,
  offline,
  relayReady,
  gamesVersion,
  onBack,
  onOpenGame,
  onCreateGame,
  onBlock,
  onDelete,
  onRelayUnavailable,
}: ContactScreenProps) {
  const [games, setGames] = useState<CachedGame[]>([]);
  const [statsStore, setStatsStore] = useState<StatsStore | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ContactActionKind | null>(null);
  const gamesRef = useRef<CachedGame[]>([]);
  const refreshRequestRef = useRef(0);

  const applyGames = useCallback((next: CachedGame[]) => {
    const sorted = [...next].sort((a, b) => {
      const aActive = isActiveGame(a);
      const bActive = isActiveGame(b);
      if (aActive !== bActive) {
        return aActive ? -1 : 1;
      }
      return aActive
        ? Date.parse(b.meta.updatedAt) - Date.parse(a.meta.updatedAt)
        : compareGamesByEndedDesc(a, b);
    });
    gamesRef.current = sorted;
    setGames(sorted);
    setLoading(false);
  }, []);

  const refresh = useCallback(async () => {
    if (!relayReady) {
      return;
    }

    const requestId = ++refreshRequestRef.current;
    setRefreshing(true);
    setError(null);
    try {
      const serverGames = await getGames();
      syncAcknowledgedReviews(serverGames, gamesRef.current);
      const metaById = new Map(serverGames.map((meta) => [meta.id, meta]));
      const cachedById = new Map(gamesRef.current.map((game) => [game.meta.id, game]));
      const metas = serverGames
        .filter(
          (meta) => meta.playerA === contact.pubkey || meta.playerB === contact.pubkey,
        )
        .filter((meta) => {
          if (meta.closedAt === null) {
            return true;
          }
          const cached = cachedById.get(meta.id);
          if (!cached) {
            return meta.reviewedAt == null;
          }
          return (
            cached.meta.lastSeq !== meta.lastSeq ||
            cached.meta.lastHash !== meta.lastHash
          );
        });

      const results = await Promise.all(
        metas.map(async (meta) => {
          try {
            const detail = await getGame(meta.id);
            const loaded = await loadGameState(detail, identity, contact.pubkey);
            return {
              summary: {
                meta: detail.game,
                state: loaded.state,
                myIndex: playerIndexFor(detail.game, identity.publicKeyId),
                peer: contact.pubkey,
                peerName: contact.name,
                fingerprint: contact.fingerprint,
                resultAcknowledgedAt:
                  cachedById.get(meta.id)?.resultAcknowledgedAt ??
                  meta.reviewedAt ??
                  null,
              } as CachedGame,
              history: loaded.history as GameState[],
            };
          } catch {
            return null;
          }
        }),
      );

      if (requestId !== refreshRequestRef.current) {
        return;
      }

      const summaries = results
        .filter(
          (item): item is { summary: CachedGame; history: GameState[] } => item !== null,
        )
        .map((item) => item.summary);
      const summaryIds = new Set(summaries.map((game) => game.meta.id));
      const merged = [...summaries];
      for (const cached of gamesRef.current) {
        if (summaryIds.has(cached.meta.id)) {
          continue;
        }
        const serverMeta = metaById.get(cached.meta.id);
        merged.push({
          ...cached,
          meta: serverMeta ?? cached.meta,
          resultAcknowledgedAt:
            cached.resultAcknowledgedAt ?? serverMeta?.reviewedAt ?? null,
        });
      }

      applyGames(merged);

      for (const game of summaries) {
        try {
          await saveCachedGame(identity.publicKeyId, game);
        } catch {
          // The detail screen can still use the in-memory data.
        }
      }

      try {
        const loaded = results.filter(
          (item): item is { summary: CachedGame; history: GameState[] } =>
            item !== null,
        );
        const entries: GameStatsInput[] = loaded.map((item) => ({
          gameId: item.summary.meta.id,
          peer: contact.pubkey,
          myIndex: item.summary.myIndex,
          state: item.summary.state,
          history: item.history,
        }));
        const store = await recordGames(identity.publicKeyId, entries);
        if (requestId === refreshRequestRef.current) {
          setStatsStore(store);
        }
      } catch {
        // Statistics are a local convenience; game loading still succeeds.
      }
    } catch (caught) {
      if (requestId !== refreshRequestRef.current) {
        return;
      }
      if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setError(null);
      } else {
        setError(caught instanceof Error ? caught.message : "Could not load games.");
      }
    } finally {
      if (requestId === refreshRequestRef.current) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, [applyGames, contact, identity, onRelayUnavailable, relayReady]);

  useEffect(() => {
    let cancelled = false;

    async function start() {
      try {
        const cached = await loadCachedGames(identity.publicKeyId);
        if (cancelled) {
          return;
        }
        const peerGames = cached
          .filter((game) => game.peer === contact.pubkey)
          .map((game) => ({
            ...game,
            resultAcknowledgedAt:
              game.resultAcknowledgedAt ?? game.meta.reviewedAt ?? null,
          }));
        applyGames(peerGames);
        const store = await recordGames(
          identity.publicKeyId,
          statsInputsForGames(peerGames),
        );
        if (!cancelled) {
          setStatsStore(store);
        }
      } catch {
        // The cache is optional; the relay refresh can populate the list.
        setLoading(false);
      }

      if (!cancelled) {
        await refresh();
      }
    }

    void start();
    const timer = window.setInterval(() => {
      if (!cancelled) {
        void refresh();
      }
    }, 10000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [applyGames, contact.pubkey, gamesVersion, identity.publicKeyId, refresh]);

  const activeGame = games.find(isActiveGame) ?? null;
  const logGames = games
    .filter((game) => !isActiveGame(game) && Boolean(game.resultAcknowledgedAt))
    .sort(compareGamesByEndedDesc);
  const waitingReviews = games.filter(
    (game) => !isActiveGame(game) && !game.resultAcknowledgedAt,
  ).length;
  const loadingGames = loading && games.length === 0;
  const showRefresh = refreshing && !loadingGames;
  const peerRecords = statsStore ? recordsForPeer(statsStore, contact.pubkey) : [];
  const myStatsWithContact = totalPlayerStats(peerRecords);
  const contactStats = opponentStats(peerRecords);

  async function blockContact() {
    await onBlock(contact);
  }

  async function deleteContact() {
    await onDelete(contact);
  }

  return (
    <div>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
      </div>

      <section className="join-card" aria-labelledby="contact-heading">
        <div className="toolbar">
          <button type="button" onClick={() => onCreateGame(contact)}>
            Play
          </button>
          <button type="button" className="danger-button" onClick={() => setDialog("block")}>
            Block player
          </button>
          <button type="button" className="secondary" onClick={() => setDialog("delete")}>
            Delete contact
          </button>
        </div>

        <h2 id="contact-heading">Contact: {contact.name}</h2>
        <div className="player-id-field">
          <label htmlFor="contact-player-id">Player ID</label>
          <textarea
            id="contact-player-id"
            className="player-id-input"
            value={contact.pubkey}
            readOnly
            rows={3}
            spellCheck={false}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
        <p className="muted">
          Contact details are saved here. Games with your contacts stay between the two of you.
        </p>

        {offline && (
          <p className="notice" role="status">
            You're offline. Showing saved game information.
          </p>
        )}
      </section>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <section aria-labelledby="contact-stats-heading">
        <h2 id="contact-stats-heading">Statistics with {contact.name}</h2>
        <p className="muted">
          Counted only on this device from games between you. Nothing is sent to the server.
        </p>
        <table className="stats-table">
          <caption className="sr-only">
            Results for you and {contact.name} in games between you
          </caption>
          <thead>
            <tr>
              <th scope="col">Player</th>
              <th scope="col">Completed games</th>
              <th scope="col">Wins</th>
              <th scope="col">Losses</th>
              <th scope="col">Draws</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">You</th>
              <td>{myStatsWithContact.completedGames}</td>
              <td>{myStatsWithContact.wins}</td>
              <td>{myStatsWithContact.losses}</td>
              <td>{myStatsWithContact.draws}</td>
            </tr>
            <tr>
              <th scope="row">{contact.name}</th>
              <td>{contactStats.completedGames}</td>
              <td>{contactStats.wins}</td>
              <td>{contactStats.losses}</td>
              <td>{contactStats.draws}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section aria-labelledby="contact-active-heading">
        <h2 id="contact-active-heading">Active game</h2>
        {loadingGames ? (
          <Throbber label="Loading games…" />
        ) : activeGame ? (
          <ul className="card-list">
            <li>
              <button
                type="button"
                className={`card${activeGame.state.turn === activeGame.myIndex ? " card-active" : ""}`}
                onClick={() => onOpenGame(activeGame.meta.id, activeGame.peerName)}
              >
                <span className="card-title">Game with {activeGame.peerName}</span>
                <span className="card-subtitle">{gameResult(activeGame)}</span>
                <span className="card-meta">
                  Updated {new Date(activeGame.meta.updatedAt).toLocaleString()}
                </span>
              </button>
            </li>
          </ul>
        ) : (
          <p>No active game with {contact.name}.</p>
        )}
        {showRefresh && <Throbber label="Refreshing game status…" />}
      </section>

      <section aria-labelledby="contact-log-heading">
        <h2 id="contact-log-heading">Game log</h2>
        <p className="muted">Completed games with {contact.name}.</p>
        {waitingReviews > 0 && (
          <p className="muted">
            {waitingReviews === 1
              ? "1 finished game is waiting for review on the main screen."
              : `${waitingReviews} finished games are waiting for review on the main screen.`}
          </p>
        )}
        {logGames.length === 0 ? (
          <p>No completed games yet.</p>
        ) : (
          <ul className="card-list">
            {logGames.map((summary) => (
              <li key={summary.meta.id}>
                <button
                  type="button"
                  className="card"
                  onClick={() => onOpenGame(summary.meta.id, summary.peerName)}
                >
                  <span className="card-title">Game with {summary.peerName}</span>
                  <span className="card-subtitle">{gameResult(summary)}</span>
                  <span className="card-meta">
                    Ended {new Date(gameTimestamp(summary)).toLocaleString()}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {dialog && (
        <ContactActionDialog
          kind={dialog}
          peerName={contact.name}
          onCancel={() => setDialog(null)}
          onConfirm={dialog === "block" ? blockContact : deleteContact}
          onSuccess={onBack}
        />
      )}
    </div>
  );
}
