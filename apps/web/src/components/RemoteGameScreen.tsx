import { useCallback, useEffect, useRef, useState } from "react";
import { applyMove, findWinningLine } from "@tetralattice/rules";
import type { GameState } from "@tetralattice/rules";
import { fingerprintFromJwk, hashEnvelope, type MoveEnvelope } from "@tetralattice/crypto";
import { ApiError, closeGame, getGame, getRematch, isRelayUnavailable, postMove, postRematch } from "../api";
import {
  createMoveEnvelope,
  loadGameState,
  loadPeerDisplayName,
  peerPubkeyFor,
  playerIndexFor,
  rematchFirstPlayer,
  statusText,
} from "../game";
import type { GameMeta, RematchStatus } from "../api";
import {
  loadCachedGame,
  saveCachedGame,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "../storage";
import { GameView } from "./GameView";
import { NotificationPrompt } from "./NotificationPrompt";
import type { StatusIndicatorState } from "./StatusIndicator";
import { Throbber } from "./Throbber";
import { useDelayedFlag } from "../useDelayedFlag";
import type { Theme, ViewMode } from "../types";
import { isAutomaticName } from "../peerNames";
import {
  claimFirstRemoteMove,
  shouldOfferMoveNotifications,
} from "../notifications";

interface RemoteGameScreenProps {
  identity: StoredIdentity;
  contacts: Contact[];
  gameId: string;
  peerName: string;
  offline: boolean;
  relayReady: boolean;
  viewMode: ViewMode;
  theme: Theme;
  showLabels: boolean;
  onBack: () => void;
  onRematch: (peerPubkey: string, peerName: string, gameId: string) => void;
  onRelayUnavailable: () => void;
}

export function RemoteGameScreen({
  identity,
  contacts,
  gameId,
  peerName,
  offline,
  relayReady,
  viewMode,
  theme,
  showLabels,
  onBack,
  onRematch,
  onRelayUnavailable,
}: RemoteGameScreenProps) {
  const [game, setGame] = useState<GameMeta | null>(null);
  const [state, setState] = useState<GameState | null>(null);
  const [latestEnvelope, setLatestEnvelope] = useState<MoveEnvelope | null>(null);
  const [peerPubkey, setPeerPubkey] = useState<string | null>(null);
  const [peerDisplayName, setPeerDisplayName] = useState(peerName);
  const [peerFingerprint, setPeerFingerprint] = useState<string | null>(null);
  const cachedGameRef = useRef<CachedGame | null>(null);
  const refreshRequestRef = useRef(0);
  const rematchRequestRef = useRef(0);
  const initialRefreshDoneRef = useRef(false);
  const manualRefreshRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [pendingPlacement, setPendingPlacement] = useState<number | null>(null);
  const [selectedPiece, setSelectedPiece] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [notificationPromptOpen, setNotificationPromptOpen] = useState(false);
  const [rematch, setRematch] = useState<RematchStatus | null>(null);
  const rematchNavigationRef = useRef(false);

  const connecting = !relayReady && !offline;
  const refreshActive =
    game !== null &&
    state !== null &&
    state.status === "active" &&
    !game.closedAt &&
    refreshing &&
    (manualRefreshRef.current ||
      !initialRefreshDoneRef.current ||
      state.turn !== playerIndexFor(game, identity.publicKeyId));
  const slowConnect = useDelayedFlag(connecting);
  const slowRefresh = useDelayedFlag(refreshActive);

  async function persistGame(
    gameMeta: GameMeta,
    nextState: GameState,
    peer: string,
    name: string,
    fingerprint: string | null,
    acknowledgedAt?: string | null,
  ): Promise<void> {
    const peerFingerprint =
      fingerprint ?? (await fingerprintFromJwk(JSON.parse(peer) as JsonWebKey));
    const summary: CachedGame = {
      meta: gameMeta,
      state: nextState,
      myIndex: playerIndexFor(gameMeta, identity.publicKeyId),
      peer,
      peerName: name,
      fingerprint: peerFingerprint,
      resultAcknowledgedAt:
        acknowledgedAt ?? cachedGameRef.current?.resultAcknowledgedAt ?? null,
    };
    cachedGameRef.current = summary;
    try {
      await saveCachedGame(identity.publicKeyId, summary);
    } catch {
      // The in-memory game remains usable if local caching fails.
    }
  }

  const refreshRematch = useCallback(async () => {
    if (!relayReady) {
      return;
    }
    const requestId = ++rematchRequestRef.current;
    try {
      const status = await getRematch(gameId);
      if (requestId === rematchRequestRef.current) {
        setRematch(status);
      }
    } catch (caught) {
      if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
      }
    }
  }, [gameId, onRelayUnavailable, relayReady]);

  const refresh = useCallback(async (manual = false) => {
    if (!relayReady) {
      return;
    }
    if (cachedGameRef.current && cachedGameRef.current.state.status !== "active") {
      await refreshRematch();
      return;
    }

    const requestId = ++refreshRequestRef.current;
    manualRefreshRef.current = manual;
    setRefreshing(true);
    try {
      const detail = await getGame(gameId);
      const peer = peerPubkeyFor(detail.game, identity.publicKeyId);
      const loaded = await loadGameState(detail, identity, peer);
      const fingerprint = await fingerprintFromJwk(JSON.parse(peer) as JsonWebKey);
      let remoteName = peerName;
      try {
        const profileName = await loadPeerDisplayName(detail, identity, peer);
        if (profileName) {
          const profileIsAutomatic = isAutomaticName(profileName, fingerprint);
          const peerIsAutomatic =
            peerName === "your opponent" || isAutomaticName(peerName, fingerprint);

          if (!profileIsAutomatic) {
            remoteName = profileName;
          } else if (peerIsAutomatic) {
            const contactName = contacts.find((contact) => contact.pubkey === peer)?.name ?? null;
            // A canonical manual name from the contact list is stronger than
            // an old automatic profile when there is no specific name yet.
            remoteName =
              contactName && !isAutomaticName(contactName, fingerprint)
                ? contactName
                : profileName;
          }
          // Otherwise the supplied canonical manual name wins over the
          // automatic per-game profile.
        }
      } catch {
        // Keep the locally known name if the remote profile cannot be read.
      }

      if (requestId !== refreshRequestRef.current) {
        return;
      }

      setGame(detail.game);
      setPeerPubkey(peer);
      setPeerDisplayName(remoteName);
      setPeerFingerprint(fingerprint);
      setState(loaded.state);
      setLatestEnvelope(loaded.latestEnvelope);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setError(null);
      await refreshRematch();
      await persistGame(detail.game, loaded.state, peer, remoteName, fingerprint);
    } catch (caught) {
      if (requestId !== refreshRequestRef.current) {
        return;
      }

      if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setError(null);
        return;
      }

      const cached = cachedGameRef.current;
      if (caught instanceof ApiError && caught.status === 404) {
        setError(
          cached && (cached.state.status !== "active" || Boolean(cached.meta.closedAt))
            ? "This game is no longer stored on the relay. Showing the local archive."
            : "This game could not be found.",
        );
      } else if (cached) {
        setError("Could not refresh the game. Showing the locally cached game.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not load the game.");
      }
    } finally {
      if (requestId === refreshRequestRef.current) {
        initialRefreshDoneRef.current = true;
        manualRefreshRef.current = false;
        setRefreshing(false);
      }
    }
  }, [contacts, gameId, identity, onRelayUnavailable, peerName, refreshRematch, relayReady]);

  useEffect(() => {
    let cancelled = false;

    async function loadCache() {
      try {
        const cached = await loadCachedGame(identity.publicKeyId, gameId);
        if (cancelled || !cached) {
          return;
        }
        cachedGameRef.current = cached;
        setGame((current) => current ?? cached.meta);
        setState((current) => current ?? cached.state);
        setPeerPubkey((current) => current ?? cached.peer);
        setPeerFingerprint((current) => current ?? cached.fingerprint);
        setPeerDisplayName((current) => (current === peerName ? cached.peerName : current));
      } catch {
        // The cache is optional; the relay remains the source of truth.
      }
    }

    async function tick() {
      if (busy || pendingPlacement !== null || selectedPiece !== null || !relayReady) {
        return;
      }
      await refresh();
    }

    async function start() {
      await loadCache();
      if (!cancelled) {
        await tick();
      }
    }

    void start();
    const timer = window.setInterval(() => {
      void tick();
    }, 5000);
    window.addEventListener("focus", tick);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [busy, gameId, identity.publicKeyId, peerName, pendingPlacement, refresh, selectedPiece]);

  const acceptedRematchId = rematch?.status === "accepted" ? rematch.newGameId : null;

  useEffect(() => {
    if (!acceptedRematchId || acceptedRematchId === gameId) {
      return;
    }
    void openRematchGame(acceptedRematchId);
  }, [acceptedRematchId, game, gameId, peerDisplayName, peerFingerprint, peerPubkey, state]);

  /**
   * Offer move notifications only after the first remote move this device has
   * ever sent, and only if the player has not already handled the offer.
   */
  function maybeOfferMoveNotifications() {
    if (!claimFirstRemoteMove()) {
      return;
    }

    void shouldOfferMoveNotifications()
      .then((offer) => {
        if (offer) {
          setNotificationPromptOpen(true);
        }
      })
      .catch(() => {
        // The in-game offer is optional; the settings panel still works.
      });
  }

  async function commit(place: number | null, handoff: number | null) {
    if (!game || game.closedAt || !state || !peerPubkey || busy) {
      return;
    }
    if (!relayReady) {
      setMessage("Relay is unavailable. Reconnect to send this move.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      const next = applyMove(state, { place, handoff });
      const previousHash = latestEnvelope ? await hashEnvelope(latestEnvelope) : game.genesisHash;
      const envelope = await createMoveEnvelope(game, next, identity, peerPubkey, previousHash);
      await postMove(game.id, envelope);

      const notice =
        next.status === "active"
          ? "Move sent."
          : "Game over. Review the result, then press Done or Rematch.";

      setState(next);
      setLatestEnvelope(envelope);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setMessage(notice);
      maybeOfferMoveNotifications();
      await persistGame(game, next, peerPubkey, peerDisplayName, peerFingerprint);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setMessage("Another move arrived first. Refreshing the game.");
        await refresh();
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("Relay is unavailable. Reconnect to send this move.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not send the move.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function forfeit() {
    if (!game || game.closedAt || !state || !peerPubkey || busy || state.status !== "active") {
      return;
    }
    if (!relayReady) {
      setMessage("Relay is unavailable. Reconnect to forfeit.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      const myIndex = playerIndexFor(game, identity.publicKeyId);
      const next = applyMove(state, { place: null, handoff: null, forfeitBy: myIndex });
      const previousHash = latestEnvelope ? await hashEnvelope(latestEnvelope) : game.genesisHash;
      const envelope = await createMoveEnvelope(game, next, identity, peerPubkey, previousHash);
      await postMove(game.id, envelope);

      const notice = "You forfeited. Press Done to confirm the result or Rematch to start a new game.";

      setState(next);
      setLatestEnvelope(envelope);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setMessage(notice);
      await persistGame(game, next, peerPubkey, peerDisplayName, peerFingerprint);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setMessage("Another move arrived first. Refreshing the game.");
        await refresh();
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("Relay is unavailable. Reconnect to forfeit.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not forfeit the game.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function finishGame() {
    if (!game || !state || state.status === "active" || busy || !peerPubkey) {
      return;
    }
    if (!relayReady) {
      setMessage("Relay is unavailable. Reconnect to confirm the result.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      let gameMeta = game;
      if (!gameMeta.closedAt) {
        gameMeta = await closeGame(game.id);
        setGame(gameMeta);
      }
      await persistGame(
        gameMeta,
        state,
        peerPubkey,
        peerDisplayName,
        peerFingerprint,
        new Date().toISOString(),
      );
      onBack();
    } catch (caught) {
      if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("Relay is unavailable. Reconnect to confirm the result.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not confirm the result.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function openRematchGame(newGameId: string) {
    if (!peerPubkey || !game || !state || !peerDisplayName || rematchNavigationRef.current) {
      return;
    }
    if (newGameId === gameId) {
      return;
    }

    rematchNavigationRef.current = true;
    try {
      await persistGame(
        game,
        state,
        peerPubkey,
        peerDisplayName,
        peerFingerprint,
        new Date().toISOString(),
      );
      onRematch(peerPubkey, peerDisplayName, newGameId);
    } catch {
      rematchNavigationRef.current = false;
      setError("Could not open the rematch.");
    }
  }

  async function acceptRematch() {
    if (!game || !state || busy || !peerPubkey) {
      return;
    }
    if (state.status === "active" && !game.closedAt) {
      return;
    }
    if (!relayReady) {
      setMessage("Relay is unavailable. Reconnect to request a rematch.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      const status = await postRematch(
        game.id,
        "accept",
        rematchFirstPlayer(state, game),
      );
      setRematch(status);
      if (status.status === "requested" && status.newGameId) {
        await openRematchGame(status.newGameId);
      }
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        await refreshRematch();
        setMessage("This game cannot be rematched.");
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("Relay is unavailable. Reconnect to request a rematch.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not request a rematch.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function declineRematch() {
    if (!game || busy || !peerPubkey || !relayReady) {
      if (!relayReady) {
        setMessage("Relay is unavailable. Reconnect to decline the rematch.");
      }
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      const sourceGameId = rematch?.gameId ?? game.id;
      setRematch(await postRematch(sourceGameId, "decline"));
      setMessage("Rematch declined.");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        await refreshRematch();
        setMessage("This rematch can no longer be declined.");
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("Relay is unavailable. Reconnect to decline the rematch.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not decline the rematch.");
      }
    } finally {
      setBusy(false);
    }
  }

  function handlePlace(index: number) {
    if (!game || game.closedAt || !state || state.currentPiece === null || state.status !== "active" || busy) {
      return;
    }

    const boardAfter = [...state.board];
    boardAfter[index] = state.currentPiece;
    const winner = findWinningLine(boardAfter);
    const full = boardAfter.every((piece) => piece !== null);

    if (winner || full) {
      setPendingPlacement(index);
      void commit(index, null);
      return;
    }

    setPendingPlacement(index);
    setMessage(null);
  }

  function handleSelect(piece: number) {
    if (!game || game.closedAt || state === null || state.status !== "active" || busy) {
      return;
    }
    if (state.currentPiece !== null && pendingPlacement === null) {
      return;
    }
    setSelectedPiece(piece);
    setMessage(null);
  }

  function handleSubmit() {
    if (!game || game.closedAt || state === null || state.status !== "active" || busy || selectedPiece === null) {
      return;
    }

    if (state.currentPiece === null) {
      void commit(null, selectedPiece);
      return;
    }

    if (pendingPlacement === null) {
      setMessage("Place the current piece on an empty square first.");
      return;
    }

    void commit(pendingPlacement, selectedPiece);
  }

  if (error && (!game || !state)) {
    return (
      <section className="game">
        <p className="alert" role="alert">
          {error}
        </p>
        <div className="toolbar">
          <button type="button" className="secondary" onClick={onBack}>
            Back
          </button>
          <button type="button" onClick={() => void refresh(true)}>
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (!game || !state) {
    return (
      <section className="game">
        <Throbber label="Loading game…" />
        {offline && (
          <p className="refresh-status">
            The relay is unreachable and this game is not cached on this device.
          </p>
        )}
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
      </section>
    );
  }

  const myIndex = playerIndexFor(game, identity.publicKeyId);
  const archived = Boolean(game.closedAt && state.status === "active");
  const pendingRematchGame = rematch?.status === "requested" && rematch.newGameId === gameId;
  const declinedRematchGame = rematch?.status === "declined" && rematch.newGameId === gameId;
  const status = declinedRematchGame
    ? "This rematch was declined."
    : archived
      ? "This game was archived because a newer game exists with this player."
      : statusText(state, myIndex, peerDisplayName, pendingPlacement, selectedPiece);

  const sending = state.status === "active" && !archived && busy;
  const indicator: StatusIndicatorState =
    connecting || sending || refreshActive ? "spinner" : relayReady && !offline ? "check" : "none";

  const rematchRequestedByMe =
    rematch?.status === "requested" && rematch.requestedBy === identity.publicKeyId;
  const rematchRequestedByPeer =
    rematch?.status === "requested" && rematch.requestedBy !== identity.publicKeyId;
  const rematchNotice =
    rematch?.status === "requested"
      ? pendingRematchGame
        ? rematchRequestedByMe
          ? `Rematch requested. Waiting for ${peerDisplayName} to accept by making a move.`
          : `${peerDisplayName} wants a rematch. Making a move accepts the rematch.`
        : rematchRequestedByMe
          ? `Rematch requested. Waiting for ${peerDisplayName} to accept or decline.`
          : `${peerDisplayName} wants a rematch. Press Accept rematch or Decline.`
      : rematch?.status === "declined"
        ? declinedRematchGame
          ? "This rematch was declined and the game was closed."
          : rematch.declinedBy === identity.publicKeyId
            ? "You declined a rematch for this game."
            : `${peerDisplayName} declined a rematch for this game. Rematch requests are closed.`
        : null;
  const canRequestRematch =
    Boolean(peerPubkey) &&
    (state.status !== "active" || archived) &&
    rematch?.status !== "declined" &&
    rematch?.status !== "accepted";

  let pendingLabel: string | null = null;
  if (connecting && slowConnect) {
    pendingLabel = "Connecting to relay…";
  } else if (sending) {
    pendingLabel = "Sending game update…";
  } else if (refreshActive && slowRefresh) {
    pendingLabel = "Refreshing game status…";
  }

  return (
    <>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {offline && (
        <p className="refresh-status">Relay unavailable — showing the cached game.</p>
      )}
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
        {state.status === "active" && !archived && (
          <button type="button" className="secondary" disabled={busy} onClick={() => void refresh(true)}>
            Refresh
          </button>
        )}
        {state.status === "active" && !archived && !pendingRematchGame && (
          <button
            type="button"
            className="danger-button"
            disabled={busy}
            onClick={() => void forfeit()}
          >
            Forfeit
          </button>
        )}
        {state.status !== "active" && !archived && (
          <button type="button" disabled={busy} onClick={() => void finishGame()}>
            Done
          </button>
        )}
        {canRequestRematch &&
          (rematchRequestedByMe ? (
            <button type="button" disabled>
              Rematch requested
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={() => void acceptRematch()}>
              {rematchRequestedByPeer ? "Accept rematch" : "Rematch"}
            </button>
          ))}
        {rematchRequestedByPeer && !pendingRematchGame && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void declineRematch()}
          >
            Decline
          </button>
        )}
        {pendingRematchGame && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void declineRematch()}
          >
            Decline rematch
          </button>
        )}
      </div>

      {message && (
        <p className="notice" role="status" aria-live="polite">
          {message}
        </p>
      )}

      {rematchNotice && (
        <p className="notice" role="status" aria-live="polite">
          {rematchNotice}
        </p>
      )}

      <GameView
        title={`Game with ${peerDisplayName}`}
        state={state}
        viewMode={viewMode}
        theme={theme}
        showLabels={showLabels}
        statusText={status}
        pendingLabel={pendingLabel}
        indicator={indicator}
        pendingPlacement={pendingPlacement}
        selectedPiece={selectedPiece}
        myTurn={state.turn === myIndex && !archived}
        onPlace={handlePlace}
        onSelect={handleSelect}
        onSubmit={handleSubmit}
        busy={busy}
        archived={archived}
      />

      {notificationPromptOpen && (
        <NotificationPrompt
          peerName={peerDisplayName}
          onClose={() => setNotificationPromptOpen(false)}
          onEnabled={(message) => {
            setNotificationPromptOpen(false);
            setMessage(message);
          }}
        />
      )}
    </>
  );
}
