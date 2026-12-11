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
import { mergeHistory } from "../history";
import { syncAcknowledgedReviews } from "../reviewSync";
import {
  buildContactSharePayload,
  contactShareFileName,
  createContactShareEnvelope,
  sharedContactShareFileName,
} from "../contactShare";
import {
  loadCachedGames,
  saveCachedGame,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "../storage";
import {
  recordGames,
  recordsForPeer,
  totalPlayerStats,
  type GameStatsInput,
  type StatsStore,
} from "../stats";
import { realtime, type RealtimeStatus } from "../realtime";
import { ContactActionDialog, type ContactActionKind } from "./ContactActionDialog";
import { StatValue } from "./StatValue";
import { ScreenStatus } from "./ScreenStatus";
import { InlineFeedback } from "./InlineFeedback";
import { CardSkeleton } from "./LoadingSkeleton";
import { PlayIcon } from "./ActionIcons";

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
    ...(game.history ? { history: game.history } : {}),
    savedAt: game.meta.updatedAt,
  }));
}

function downloadJson(text: string, fileName: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  const [realtimeStatus, setRealtimeStatus] = useState<RealtimeStatus>(realtime.status());
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ContactActionKind | null>(null);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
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
            const loaded = await loadGameState(
              detail,
              identity,
              contact.pubkey,
              cachedById.get(meta.id)?.history,
            );
            const history =
              mergeHistory(cachedById.get(meta.id)?.history, loaded.history, loaded.state) ??
              loaded.history;
            return {
              summary: {
                meta: detail.game,
                state: loaded.state,
                history,
                myIndex: playerIndexFor(detail.game, identity.publicKeyId),
                peer: contact.pubkey,
                peerName: contact.name,
                fingerprint: contact.fingerprint,
                resultAcknowledgedAt:
                  cachedById.get(meta.id)?.resultAcknowledgedAt ??
                  meta.reviewedAt ??
                  null,
              } as CachedGame,
              history,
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
          savedAt: item.summary.meta.updatedAt,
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
    }, realtimeStatus === "backoff" ? 60000 : 10000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    applyGames,
    contact.pubkey,
    gamesVersion,
    identity.publicKeyId,
    realtimeStatus,
    refresh,
  ]);

  useEffect(() => realtime.onStatus(setRealtimeStatus), []);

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

  async function currentSharePayload() {
    const store = await recordGames(
      identity.publicKeyId,
      statsInputsForGames(gamesRef.current),
    );
    return buildContactSharePayload(identity, contact, gamesRef.current, store);
  }

  async function sendContactHistory() {
    setShareBusy(true);
    setShareStatus(null);
    setShareError(null);
    try {
      const payload = await currentSharePayload();
      const envelope = await createContactShareEnvelope(identity, contact, payload);
      const name = contactShareFileName(identity.displayName, contact.name);
      downloadJson(JSON.stringify(envelope, null, 2), name);
      setShareStatus(
        `Saved a game history for ${contact.name}. Send the file to them to import it.`,
      );
    } catch (caught) {
      setShareError(
        caught instanceof Error ? caught.message : "Could not prepare the game history.",
      );
    } finally {
      setShareBusy(false);
    }
  }

  async function shareContactHistory() {
    setShareBusy(true);
    setShareStatus(null);
    setShareError(null);
    try {
      const payload = await currentSharePayload();
      const text = JSON.stringify(payload, null, 2);
      const fileName = sharedContactShareFileName(identity.displayName, contact.name);
      const file = new File([text], fileName, { type: "application/json" });

      const canShareFile =
        typeof navigator.share === "function" &&
        typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [file] });

      if (canShareFile) {
        try {
          await navigator.share({
            files: [file],
            title: `Tetractoe games with ${contact.name}`,
            text: `Game history and statistics for ${contact.name}.`,
          });
          setShareStatus("Game history shared.");
          return;
        } catch (caught) {
          if (caught instanceof Error && caught.name === "AbortError") {
            return;
          }
          // Fall back to a download when the browser share sheet is unavailable.
        }
      }

      downloadJson(text, fileName);
      setShareStatus("Game history downloaded to share.");
    } catch (caught) {
      setShareError(
        caught instanceof Error ? caught.message : "Could not share the game history.",
      );
    } finally {
      setShareBusy(false);
    }
  }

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
          <span aria-hidden="true">←</span> Back
        </button>
      </div>

      <section className="join-card" aria-labelledby="contact-heading">
        <div className="toolbar">
          <button
            type="button"
            className="button-with-icon"
            onClick={() => onCreateGame(contact)}
          >
            <PlayIcon className="button-icon" />
            <span>Play</span>
          </button>
          <button type="button" className="danger-button" onClick={() => setDialog("block")}>
            Block player
          </button>
          <button type="button" className="secondary" onClick={() => setDialog("delete")}>
            Delete contact
          </button>
        </div>

        <h2 id="contact-heading">Contact: {contact.name}</h2>
        <details className="player-id-details">
          <summary>Player ID</summary>
          <div className="player-id-field">
            <textarea
              id="contact-player-id"
              className="player-id-input"
              aria-label="Player ID"
              value={contact.pubkey}
              readOnly
              rows={3}
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
        </details>
        <p className="muted">
          Contact details are saved here. Games with your contacts stay between the two of you.
        </p>

        <ScreenStatus
          indicator={
            offline
              ? "none"
              : loadingGames || showRefresh
                ? "spinner"
                : relayReady
                  ? "check"
                  : "none"
          }
          text={
            offline
              ? "You're offline. Showing saved game information."
              : loadingGames
                ? "Loading games…"
                : showRefresh
                  ? "Refreshing game status…"
                  : relayReady
                    ? "Games with this contact are up to date."
                    : "Games with this contact are unavailable."
          }
          error={error}
        />
      </section>

      <section aria-labelledby="contact-stats-heading">
        <h2 id="contact-stats-heading">Statistics</h2>
        <p className="sr-only">Your results against {contact.name}.</p>
        <dl className="stats-grid">
          <StatValue
            label="Completed games"
            value={myStatsWithContact.completedGames}
          />
          <StatValue label="Your wins" value={myStatsWithContact.wins} />
          <StatValue
            label={`${contact.name}'s wins`}
            value={myStatsWithContact.losses}
          />
          <StatValue label="Draws" value={myStatsWithContact.draws} />
        </dl>
      </section>

      <section aria-labelledby="contact-share-heading">
        <h2 id="contact-share-heading">Share Game History</h2>
        <p className="muted">
          Send {contact.name} your games and statistics so they can import them, or share the
          history with anyone.
        </p>
        <div className="toolbar">
          <button
            type="button"
            onClick={() => void sendContactHistory()}
            disabled={shareBusy}
          >
            Send to {contact.name}
          </button>
          <button
            type="button"
            className="share-button"
            onClick={() => void shareContactHistory()}
            disabled={shareBusy}
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              aria-hidden="true"
              focusable="false"
            >
              <path
                fill="currentColor"
                d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z"
              />
            </svg>
            <span>Share</span>
          </button>
        </div>
        <p className="hint">
          The file sent to {contact.name} can only be opened by them. The shared file can be
          read by anyone who receives it.
        </p>
        <InlineFeedback error={shareError} message={shareStatus} className="inline-feedback" />
      </section>

      <section aria-labelledby="contact-active-heading">
        <h2 id="contact-active-heading">Active Game</h2>
        {loadingGames ? (
          <CardSkeleton />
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
          <p className="card-empty">No active game with {contact.name}.</p>
        )}
      </section>

      <section aria-labelledby="contact-log-heading">
        <h2 id="contact-log-heading">Game Log</h2>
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
