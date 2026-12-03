import { useCallback, useEffect, useRef, useState } from "react";
import {
  getGame,
  getGames,
  isRelayUnavailable,
} from "../api";
import {
  loadGameState,
  playerIndexFor,
} from "../game";
import { gameResult, isActiveGame } from "../gameSummary";
import {
  loadCachedGames,
  loadDeletedGameIds,
  saveCachedGame,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "../storage";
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
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ContactActionKind | null>(null);
  const gamesRef = useRef<CachedGame[]>([]);
  const deletedGameIdsRef = useRef<Set<string>>(new Set());
  const refreshRequestRef = useRef(0);

  const applyGames = useCallback((next: CachedGame[]) => {
    const sorted = [...next].sort(
      (a, b) => Date.parse(b.meta.updatedAt) - Date.parse(a.meta.updatedAt),
    );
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
      const metas = (await getGames()).filter(
        (meta) =>
          (meta.closedAt === null || !deletedGameIdsRef.current.has(meta.id)) &&
          (meta.playerA === contact.pubkey || meta.playerB === contact.pubkey),
      );
      const cachedById = new Map(gamesRef.current.map((game) => [game.meta.id, game]));

      const results = await Promise.all(
        metas.map(async (meta) => {
          try {
            const detail = await getGame(meta.id);
            const loaded = await loadGameState(detail, identity, contact.pubkey);
            return {
              meta: detail.game,
              state: loaded.state,
              myIndex: playerIndexFor(detail.game, identity.publicKeyId),
              peer: contact.pubkey,
              peerName: contact.name,
              fingerprint: contact.fingerprint,
              resultAcknowledgedAt: cachedById.get(meta.id)?.resultAcknowledgedAt ?? null,
            } as CachedGame;
          } catch {
            return null;
          }
        }),
      );

      if (requestId !== refreshRequestRef.current) {
        return;
      }

      const summaries = results.filter((game): game is CachedGame => game !== null);
      const summaryIds = new Set(summaries.map((game) => game.meta.id));
      const merged = [...summaries];
      for (const cached of gamesRef.current) {
        if (summaryIds.has(cached.meta.id)) {
          continue;
        }
        const active = isActiveGame(cached);
        if (deletedGameIdsRef.current.has(cached.meta.id) && !active) {
          continue;
        }
        merged.push(cached);
      }

      applyGames(merged);

      for (const game of summaries) {
        try {
          await saveCachedGame(identity.publicKeyId, game);
        } catch {
          // The detail screen can still use the in-memory data.
        }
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
        const [cached, deletedIds] = await Promise.all([
          loadCachedGames(identity.publicKeyId),
          loadDeletedGameIds(identity.publicKeyId),
        ]);
        if (cancelled) {
          return;
        }
        deletedGameIdsRef.current = new Set(deletedIds);
        applyGames(
          cached.filter(
            (game) =>
              game.peer === contact.pubkey &&
              (!deletedGameIdsRef.current.has(game.meta.id) || isActiveGame(game)),
          ),
        );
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
  const logGames = games.filter((game) => !isActiveGame(game));
  const loadingGames = loading && games.length === 0;
  const showRefresh = refreshing && !loadingGames;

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
        <p className="fingerprint">Key fingerprint: {contact.fingerprint || "unknown"}</p>
        <p className="muted">
          Contact details are stored on this device. Games are end-to-end encrypted and relayed
          without exposing the game state to the relay.
        </p>

        {offline && (
          <p className="notice" role="status">
            The relay is unreachable. This screen is showing saved game information from this
            device.
          </p>
        )}
      </section>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <section aria-labelledby="contact-active-heading">
        <h2 id="contact-active-heading">Active game</h2>
        {loadingGames ? (
          <Throbber label="Loading games…" />
        ) : activeGame ? (
          <ul className="card-list">
            <li>
              <button
                type="button"
                className="card"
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
        <p className="muted">Completed games with {contact.name} stored on this device.</p>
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
