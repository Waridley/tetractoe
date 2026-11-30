import { useCallback, useEffect, useRef, useState } from "react";
import { fingerprintFromJwk } from "@tetralattice/crypto";
import { getGame, getGames, getRematch, isRelayUnavailable, type RematchStatus } from "../api";
import { fallbackDisplayName } from "../displayNames";
import { loadGameState, loadPeerDisplayName, peerPubkeyFor, playerIndexFor } from "../game";
import { createInvite, inviteUrl } from "../invite";
import {
  loadCachedGames,
  saveCachedGames,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "../storage";
import { StatusIndicator, type StatusIndicatorState } from "./StatusIndicator";
import { useDelayedFlag } from "../useDelayedFlag";
import { resolvePeerNames, type GameWithRemoteName } from "../peerNames";

interface HomeScreenProps {
  identity: StoredIdentity;
  contacts: Contact[];
  offline: boolean;
  relayReady: boolean;
  onContactsChange: (contacts: Contact[]) => void;
  onOpenGame: (gameId: string, peerName: string) => void;
  onCreateGame: (contact: Contact) => void;
  onPractice: () => void;
  onRetryConnection: () => void;
  onRelayUnavailable: () => void;
}

type LoadedGame = GameWithRemoteName & { rematch: RematchStatus | null };

function gameResult(summary: CachedGame): string {
  if (summary.meta.closedAt && summary.state.status === "active") {
    return "Archived duplicate";
  }
  if (summary.state.status === "forfeit") {
    return summary.state.forfeitBy === summary.myIndex
      ? `${summary.peerName} won by forfeit`
      : "You won by forfeit";
  }
  if (summary.state.status === "won") {
    return summary.state.turn === summary.myIndex ? "You won" : `${summary.peerName} won`;
  }
  if (summary.state.status === "draw") {
    return "Draw";
  }
  return summary.state.turn === summary.myIndex ? "Your turn" : `Waiting for ${summary.peerName}`;
}

function gameStatus(
  summary: CachedGame,
  rematch: RematchStatus | null,
  myPubkey: string,
): string {
  if (rematch?.status === "requested" && rematch.newGameId === summary.meta.id) {
    return rematch.requestedBy === myPubkey
      ? "Rematch requested · waiting for opponent"
      : "Rematch requested · make a move to accept";
  }
  if (rematch?.status === "declined" && rematch.newGameId === summary.meta.id) {
    return "Rematch declined";
  }

  const result = gameResult(summary);
  if (rematch?.status === "requested") {
    return rematch.requestedBy === myPubkey
      ? `${result} · Rematch requested`
      : `${result} · Rematch wanted`;
  }
  if (rematch?.status === "declined") {
    return `${result} · Rematch declined`;
  }
  return result;
}

export function HomeScreen({
  identity,
  contacts,
  offline,
  relayReady,
  onContactsChange,
  onOpenGame,
  onCreateGame,
  onPractice,
  onRetryConnection,
  onRelayUnavailable,
}: HomeScreenProps) {
  const [games, setGames] = useState<CachedGame[]>([]);
  const [rematches, setRematches] = useState<Record<string, RematchStatus>>({});
  const gamesRef = useRef<CachedGame[]>([]);
  const refreshRequestRef = useRef(0);
  const initialRefreshDoneRef = useRef(false);
  const ownerRef = useRef(identity.publicKeyId);
  ownerRef.current = identity.publicKeyId;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!relayReady) {
      return;
    }

    const owner = identity.publicKeyId;
    const requestId = ++refreshRequestRef.current;
    setRefreshing(true);
    setError(null);
    try {
      const metas = await getGames();
      const cachedById = new Map(gamesRef.current.map((game) => [game.meta.id, game]));
      const results = await Promise.all(
        metas.map(async (meta) => {
          const cached = cachedById.get(meta.id);

          try {
            const detail = await getGame(meta.id);
            const peer = peerPubkeyFor(meta, identity.publicKeyId);
            const { state } = await loadGameState(detail, identity, peer);
            const myIndex = playerIndexFor(meta, identity.publicKeyId);
            const existing = contacts.find((contact) => contact.pubkey === peer);
            const fingerprint = await fingerprintFromJwk(JSON.parse(peer) as JsonWebKey);
            let remoteName: string | null = null;
            try {
              remoteName = await loadPeerDisplayName(detail, identity, peer);
            } catch {
              // Fall back to the local contact name if the profile cannot be read.
            }

            let rematch: RematchStatus | null = null;
            try {
              rematch = await getRematch(meta.id);
            } catch {
              // Rematch status is advisory; keep the result visible without it.
            }

            return {
              meta,
              state,
              myIndex,
              peer,
              peerName: remoteName ?? existing?.name ?? fallbackDisplayName(fingerprint),
              fingerprint,
              resultAcknowledgedAt: cached?.resultAcknowledgedAt ?? null,
              remoteName,
              rematch,
            } as LoadedGame;
          } catch {
            return null;
          }
        }),
      );

      const summaries = results.filter((summary): summary is LoadedGame => summary !== null);
      const skipped = metas.length - summaries.length;
      const summaryIds = new Set(summaries.map((summary) => summary.meta.id));
      const serverIds = new Set(metas.map((game) => game.id));
      const merged: LoadedGame[] = [...summaries];
      for (const cached of gamesRef.current) {
        if (summaryIds.has(cached.meta.id)) {
          continue;
        }
        const archived = cached.state.status !== "active" || Boolean(cached.meta.closedAt);
        if (!archived && !serverIds.has(cached.meta.id)) {
          continue;
        }
        merged.push({ ...cached, remoteName: null, rematch: null });
      }

      if (requestId !== refreshRequestRef.current || owner !== ownerRef.current) {
        return;
      }

      const { names: canonicalNames, fingerprints: peerFingerprints } =
        resolvePeerNames(merged, contacts);

      const namedGames: CachedGame[] = merged.map((game) => ({
        meta: game.meta,
        state: game.state,
        myIndex: game.myIndex,
        peer: game.peer,
        peerName: canonicalNames.get(game.peer) ?? game.peerName,
        fingerprint: game.fingerprint || peerFingerprints.get(game.peer) || "",
        resultAcknowledgedAt: game.resultAcknowledgedAt ?? null,
      }));

      gamesRef.current = namedGames;
      setGames(namedGames);
      const nextRematches: Record<string, RematchStatus> = {};
      for (const game of merged) {
        if (game.rematch) {
          nextRematches[game.meta.id] = game.rematch;
        }
      }
      setRematches(nextRematches);
      setError(
        skipped > 0
          ? `${skipped} game${skipped === 1 ? "" : "s"} could not be loaded and may be damaged.`
          : null,
      );
      setLoading(false);
      try {
        await saveCachedGames(owner, namedGames);
      } catch {
        // Caching is best-effort; the UI can still use the current in-memory data.
      }

      const updatedContacts = [...contacts];
      let contactsChanged = false;
      for (const [peer, name] of canonicalNames) {
        const index = updatedContacts.findIndex((contact) => contact.pubkey === peer);
        if (index === -1) {
          updatedContacts.push({
            pubkey: peer,
            name,
            fingerprint: peerFingerprints.get(peer) ?? "",
          });
          contactsChanged = true;
        } else if (updatedContacts[index].name !== name) {
          updatedContacts[index] = { ...updatedContacts[index], name };
          contactsChanged = true;
        }
      }
      if (contactsChanged) {
        onContactsChange(updatedContacts);
      }
    } catch (caught) {
      if (requestId !== refreshRequestRef.current || owner !== ownerRef.current) {
        return;
      }
      setLoading(false);
      if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setError(null);
      } else {
        setError(caught instanceof Error ? caught.message : "Could not load games.");
      }
    } finally {
      if (requestId === refreshRequestRef.current && owner === ownerRef.current) {
        initialRefreshDoneRef.current = true;
        setRefreshing(false);
      }
    }
  }, [contacts, identity, onContactsChange, onRelayUnavailable, relayReady]);

  useEffect(() => {
    let cancelled = false;

    async function start() {
      try {
        const cached = await loadCachedGames(identity.publicKeyId);
        if (cancelled) {
          return;
        }
        gamesRef.current = cached;
        setGames(cached);
        if (cached.length > 0) {
          setLoading(false);
        }
      } catch {
        // The cache is optional; server refresh will populate the list.
      }

      if (!cancelled) {
        await refresh();
      }
    }

    async function tick() {
      if (!cancelled) {
        await refresh();
      }
    }

    void start();
    const timer = window.setInterval(() => {
      void tick();
    }, 10000);
    window.addEventListener("focus", tick);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [identity.publicKeyId, refresh]);

  async function handleInvite() {
    setCopyStatus(null);
    try {
      const invite = await createInvite(identity);
      setInviteLink(inviteUrl(invite));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create an invite.");
    }
  }

  async function copyInviteLink() {
    if (!inviteLink) {
      return;
    }
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopyStatus("Invite link copied.");
    } catch {
      setCopyStatus("Copy failed. Select the link text and copy it manually.");
    }
  }

  const canceledRematchGames = new Set(
    Object.values(rematches)
      .filter((item) => item.status === "declined" && item.newGameId)
      .map((item) => item.newGameId as string),
  );
  const visibleGames = games.filter(
    (summary) =>
      !(canceledRematchGames.has(summary.meta.id) && summary.meta.lastSeq === 0),
  );

  const activeByPeer = new Map<string, CachedGame>();
  for (const summary of visibleGames) {
    if (
      summary.state.status === "active" &&
      !summary.meta.closedAt &&
      !activeByPeer.has(summary.peer)
    ) {
      activeByPeer.set(summary.peer, summary);
    }
  }
  const activeGames = [...activeByPeer.values()];
  const reviewGames = visibleGames.filter(
    (summary) => summary.state.status !== "active" && !summary.resultAcknowledgedAt,
  );
  const logGames = visibleGames.filter(
    (summary) =>
      Boolean(summary.resultAcknowledgedAt) ||
      (summary.state.status === "active" && Boolean(summary.meta.closedAt)),
  );
  const waitingCount = activeGames.filter(
    (summary) => summary.state.turn === summary.myIndex,
  ).length;
  const opponentTurnActive = activeGames.some(
    (summary) => summary.state.turn !== summary.myIndex,
  );
  const showRefreshStatus = !initialRefreshDoneRef.current || opponentTurnActive;
  const connecting = !relayReady && !offline;
  const refreshActive = refreshing && showRefreshStatus && activeGames.length > 0;
  const loadingGames = loading && games.length === 0;
  const slowConnect = useDelayedFlag(connecting);
  const slowRefresh = useDelayedFlag(refreshActive);
  const slowLoading = useDelayedFlag(loadingGames);

  const summaryText =
    activeGames.length > 0
      ? waitingCount === 0
        ? "No games are waiting for your move."
        : `${waitingCount} game${waitingCount === 1 ? "" : "s"} waiting for your move.`
      : reviewGames.length > 0
        ? "No active games. Finished games below are waiting for your review."
        : "No active games. Completed games are in the game log below.";

  const statusIndicator: StatusIndicatorState = offline
    ? "none"
    : connecting || loadingGames || refreshActive
      ? "spinner"
      : relayReady
        ? "check"
        : "none";

  let pendingLabel: string | null = null;
  let statusText = summaryText;
  if (connecting) {
    statusText = games.length > 0 ? summaryText : "";
    if (slowConnect) {
      pendingLabel = "Connecting to relay…";
    }
  } else if (loadingGames) {
    statusText = "";
    if (slowLoading) {
      pendingLabel = "Loading games…";
    }
  } else if (refreshActive) {
    if (slowRefresh) {
      pendingLabel = "Refreshing game status…";
    }
  } else if (games.length === 0) {
    statusText = error ? "" : "No games yet. Invite someone below, or start a local practice game.";
  }

  return (
    <div>
      <section aria-labelledby="games-heading">
        <h2 id="games-heading">Your games</h2>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        {offline ? (
          <div className="notice" role="status">
            <p>The relay is unreachable. Showing cached games; local practice still works.</p>
            <button type="button" onClick={onRetryConnection}>
              Retry relay connection
            </button>
          </div>
        ) : (
          <p className="notice status-text" role="status" aria-live="polite">
            <StatusIndicator state={statusIndicator} />
            <span className={`status-copy${pendingLabel ? " refresh-status" : ""}`}>
              {pendingLabel ?? statusText}
            </span>
          </p>
        )}
        <ul className="card-list">
          {activeGames.map((summary) => (
            <li key={summary.meta.id}>
              <button
                type="button"
                className="card"
                onClick={() => onOpenGame(summary.meta.id, summary.peerName)}
              >
                <span className="card-title">Game with {summary.peerName}</span>
                <span className="card-subtitle">{gameStatus(summary, rematches[summary.meta.id] ?? null, identity.publicKeyId)}</span>
                <span className="card-meta">
                  Updated {new Date(summary.meta.updatedAt).toLocaleString()}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {reviewGames.length > 0 && (
        <section aria-labelledby="review-heading">
          <h2 id="review-heading">Finished games to review</h2>
          <p className="muted">
            Open a finished game to confirm the result. Press Done to file it in the game log,
            Rematch to request or accept a new game, or Decline a rematch request. Making a move
            in a rematch game also accepts it. Done does not answer a rematch request.
          </p>
          <ul className="card-list">
            {reviewGames.map((summary) => (
              <li key={summary.meta.id}>
                <button
                  type="button"
                  className="card"
                  onClick={() => onOpenGame(summary.meta.id, summary.peerName)}
                >
                  <span className="card-title">Game with {summary.peerName}</span>
                  <span className="card-subtitle">{gameStatus(summary, rematches[summary.meta.id] ?? null, identity.publicKeyId)}</span>
                  <span className="card-meta">
                    Ended {new Date(summary.meta.updatedAt).toLocaleString()}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <details className="game-log">
        <summary>Game log ({logGames.length})</summary>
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
                  <span className="card-subtitle">{gameStatus(summary, rematches[summary.meta.id] ?? null, identity.publicKeyId)}</span>
                  <span className="card-meta">
                    Ended {new Date(summary.meta.closedAt ?? summary.meta.updatedAt).toLocaleString()}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </details>

      <section aria-labelledby="contacts-heading">
        <h2 id="contacts-heading">Contacts</h2>
        <p className="muted">
          Contacts are stored on this device. A contact can be used for rematches without a new invite.
        </p>
        {contacts.length === 0 ? (
          <p>No contacts yet.</p>
        ) : (
          <ul className="card-list">
            {contacts.map((contact) => (
              <li key={contact.pubkey} className="contact-card">
                <div>
                  <strong>{contact.name}</strong>
                  <span className="fingerprint">{contact.fingerprint}</span>
                </div>
                <button type="button" onClick={() => onCreateGame(contact)}>
                  Play
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="invite-heading">
        <h2 id="invite-heading">Invite someone</h2>
        <p className="muted">
          Create a signed invite link. The other player must be on the Tailnet for this MVP.
        </p>
        <button type="button" onClick={() => void handleInvite()}>
          Create invite link
        </button>
        {inviteLink && (
          <div className="invite-box">
            <label htmlFor="invite-link">Invite link</label>
            <textarea id="invite-link" readOnly value={inviteLink} rows={4} />
            <button type="button" onClick={() => void copyInviteLink()}>
              Copy link
            </button>
            {copyStatus && (
              <p role="status" aria-live="polite">
                {copyStatus}
              </p>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="practice-heading">
        <h2 id="practice-heading">Local practice</h2>
        <p className="muted">Play both sides on this device to learn the rules.</p>
        <button type="button" onClick={onPractice}>
          Start practice game
        </button>
      </section>
    </div>
  );
}
