import { useCallback, useEffect, useRef, useState } from "react";
import { applyMove, findWinningLine } from "@tetractoe/rules";
import type { GameState } from "@tetractoe/rules";
import { fingerprintFromJwk, hashEnvelope, type MoveEnvelope } from "@tetractoe/crypto";
import {
  ApiError,
  closeGame,
  createGameWithMove,
  getGame,
  getGameOffers,
  getGames,
  isRelayUnavailable,
  markGameOver,
  markGameReviewed,
  matchBlockedMessage,
  postMatch,
  postMove,
  postRematch,
  sendNudge,
  startRematch,
} from "../api";
import {
  createGameKeyShare,
  createMoveEnvelope,
  loadGameState,
  loadPeerProfile,
  peerKemFor,
  peerPubkeyFor,
  playerIndexFor,
  publishProfile,
  rematchFirstPlayer,
  statusText,
} from "../game";
import type { GameMeta, MatchStatus, RematchStatus } from "../api";
import {
  loadCachedGame,
  loadCachedGames,
  loadNotificationPreferences,
  removeCachedGame,
  saveCachedGame,
  saveCachedGames,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "../storage";
import { mergeHistory } from "../history";
import { buildPendingRematchGame } from "../pendingRematch";
import { recordGames } from "../stats";
import { repairPeerStatsFromDigests } from "../statsRepair";
import { GameView } from "./GameView";
import { DeclineMatchDialog } from "./DeclineMatchDialog";
import { DeleteGameDialog } from "./DeleteGameDialog";
import { ForfeitDialog } from "./ForfeitDialog";
import { NotificationPrompt } from "./NotificationPrompt";
import type { StatusIndicatorState } from "./StatusIndicator";
import { ScreenStatus } from "./ScreenStatus";
import { BoardSkeleton } from "./LoadingSkeleton";
import { DoneIcon, RematchIcon } from "./ActionIcons";
import { useDelayedFlag } from "../useDelayedFlag";
import { realtime, type RealtimeStatus } from "../realtime";
import type { Theme, ViewMode } from "../types";
import { isAutomaticName } from "../peerNames";
import {
  claimFirstRemoteMove,
  shouldOfferMoveNotifications,
} from "../notifications";

const REVIEW_SYNC_TIMEOUT_MS = 1500;
const NUDGE_AFTER_MS = 1000 * 60 * 60 * 6;

function pendingCreationKind(cached: CachedGame | null): "rematch" | "match" | null {
  if (!cached) {
    return null;
  }
  if (cached.pendingRematchOf) {
    return "rematch";
  }
  if (cached.pendingMatch) {
    return "match";
  }
  return null;
}

interface RemoteGameScreenProps {
  identity: StoredIdentity;
  contacts: Contact[];
  gameId: string;
  peerName: string;
  offline: boolean;
  relayReady: boolean;
  viewMode: ViewMode;
  onViewModeChange: (viewMode: ViewMode) => void;
  theme: Theme;
  showLabels: boolean;
  onBack: () => void;
  onOpenGame: (gameId: string, peerName: string) => void;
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
  onViewModeChange,
  theme,
  showLabels,
  onBack,
  onOpenGame,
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
  const peerKemRef = useRef<string | null>(null);
  const historyRef = useRef<GameState[] | null>(null);
  const refreshRequestRef = useRef(0);
  const offerRequestRef = useRef(0);
  const initialRefreshDoneRef = useRef(false);
  const manualRefreshRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [pendingPlacement, setPendingPlacement] = useState<number | null>(null);
  const [selectedPiece, setSelectedPiece] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [realtimeStatus, setRealtimeStatus] = useState<RealtimeStatus>(realtime.status());
  const realtimeConnected = realtimeStatus === "connected";
  const realtimeBackoff = realtimeStatus === "backoff";
  const [nudgeBusy, setNudgeBusy] = useState(false);
  const [nudgeMessage, setNudgeMessage] = useState<string | null>(null);
  const [nudgeError, setNudgeError] = useState<string | null>(null);
  const [nudgedFor, setNudgedFor] = useState<string | null>(null);
  const [peerNudgeNotifications, setPeerNudgeNotifications] = useState(true);
  const [notificationPromptOpen, setNotificationPromptOpen] = useState(false);
  const [rematch, setRematch] = useState<RematchStatus | null>(null);
  const [match, setMatch] = useState<MatchStatus | null>(null);
  const [activePeerGameId, setActivePeerGameId] = useState<string | null>(null);
  const [declineDialog, setDeclineDialog] = useState<"match" | "rematch" | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [forfeitDialogOpen, setForfeitDialogOpen] = useState(false);
  // An unstarted game exists only in this view. Home drops it from the cache,
  // so leaving the game screen discards it without special cleanup here.
  const rematchNavigationRef = useRef(false);
  const deletingRef = useRef(false);
  // Remember the accepted rematch that already existed when this screen opened.
  // A rematch accepted before opening a historical game must not redirect away
  // from the game the player deliberately opened.
  const initialAcceptedRematchRef = useRef<string | null | undefined>(undefined);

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
    history?: GameState[] | null,
    acknowledgedAt?: string | null,
  ): Promise<void> {
    if (deletingRef.current) {
      // A refresh that finished while the game was being deleted must not put
      // the removed game back into the cache.
      return;
    }
    const peerFingerprint =
      fingerprint ?? (await fingerprintFromJwk(JSON.parse(peer) as JsonWebKey));
    const nextHistory = history === null ? undefined : history ?? cachedGameRef.current?.history;
    const summary: CachedGame = {
      meta: gameMeta,
      state: nextState,
      ...(nextHistory ? { history: nextHistory } : {}),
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

  const refreshOffers = useCallback(async () => {
    if (!relayReady) {
      return;
    }
    const requestId = ++offerRequestRef.current;
    try {
      const offers = await getGameOffers(gameId);
      if (requestId === offerRequestRef.current) {
        if (initialAcceptedRematchRef.current === undefined) {
          initialAcceptedRematchRef.current =
            offers.rematch?.status === "accepted"
              ? (offers.rematch.newGameId ?? null)
              : null;
        }
        setRematch(offers.rematch);
        setMatch(offers.match);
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
    if (pendingCreationKind(cachedGameRef.current)) {
      // The opener has not handed off yet, so the relay has no game to load.
      return;
    }
    if (cachedGameRef.current && cachedGameRef.current.state.status !== "active") {
      await refreshOffers();
      return;
    }

    const requestId = ++refreshRequestRef.current;
    manualRefreshRef.current = manual;
    setRefreshing(true);
    try {
      const detail = await getGame(gameId);
      const peer = peerPubkeyFor(detail.game, identity.publicKeyId);
      const loaded = await loadGameState(detail, identity, peer, cachedGameRef.current?.history);
      if (loaded.state.status !== "active" && !detail.game.closedAt) {
        void markGameOver(detail.game.id).catch(() => {});
      }
      const fingerprint = await fingerprintFromJwk(JSON.parse(peer) as JsonWebKey);
      let remoteName = peerName;
      let profileStatsDigest: string | null = null;
      try {
        const profile = await loadPeerProfile(detail, identity, peer);
        peerKemRef.current = profile.kem ?? peerKemRef.current;
        const profileName = profile.displayName;
        profileStatsDigest = profile.statsDigest;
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
      setPeerNudgeNotifications(loaded.peerNudgeNotifications ?? true);
      setLatestEnvelope(loaded.latestEnvelope);
      historyRef.current =
        mergeHistory(cachedGameRef.current?.history, loaded.history, loaded.state) ?? null;
      setPendingPlacement(null);
      setSelectedPiece(null);
      setError(null);
      await refreshOffers();
      await persistGame(
        detail.game,
        loaded.state,
        peer,
        remoteName,
        fingerprint,
        historyRef.current,
      );

      try {
        await recordGames(identity.publicKeyId, [
          {
            gameId: detail.game.id,
            peer,
            myIndex: playerIndexFor(detail.game, identity.publicKeyId),
            state: loaded.state,
            history: historyRef.current ?? undefined,
            savedAt: detail.game.updatedAt,
          },
        ]);
      } catch {
        // Statistics are a local convenience; the game remains usable.
      }

      // The profile digest rides along with regular play; repair drifted
      // local statistics in the background when it disagrees.
      if (profileStatsDigest) {
        void repairPeerStatsFromDigests(identity, new Map([[peer, profileStatsDigest]])).catch(
          () => {},
        );
      }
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
            ? "This game is no longer available online. Showing your saved copy."
            : "This game could not be found.",
        );
      } else if (cached) {
        setError("Could not refresh the game. Showing your saved copy.");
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
  }, [contacts, gameId, identity, onRelayUnavailable, peerName, refreshOffers, relayReady]);

  useEffect(() => realtime.onStatus(setRealtimeStatus), []);

  // Live hints for this game turn into the same refresh path the poll uses.
  // A hint that matches the sequence already on screen is the player's own move,
  // so it needs no fetch. Offers refresh without disturbing a pending placement.
  useEffect(() => {
    return realtime.subscribeGame(gameId, (hint) => {
      if (!relayReady) {
        return;
      }
      if (hint.type === "resync") {
        if (busy || pendingPlacement !== null || selectedPiece !== null) {
          return;
        }
        void refresh();
        return;
      }
      if (hint.kind === "offers") {
        void refreshOffers();
        return;
      }
      if (busy || pendingPlacement !== null || selectedPiece !== null) {
        return;
      }
      if (
        state &&
        hint.lastSeq === state.seq &&
        (game?.closedAt ?? null) === hint.closedAt
      ) {
        return;
      }
      void refresh();
    });
  }, [busy, game, gameId, pendingPlacement, refresh, refreshOffers, relayReady, selectedPiece, state]);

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
    }, realtimeConnected ? 30000 : realtimeBackoff ? 60000 : 5000);
    window.addEventListener("focus", tick);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [
    busy,
    gameId,
    identity.publicKeyId,
    pendingPlacement,
    peerName,
    realtimeBackoff,
    realtimeConnected,
    refresh,
    selectedPiece,
  ]);

  const acceptedRematchId = rematch?.status === "accepted" ? rematch.newGameId : null;

  useEffect(() => {
    if (!relayReady || !game || !state || !peerPubkey) {
      return;
    }
    if (state.status === "active" && !game.closedAt) {
      setActivePeerGameId(null);
      return;
    }

    let cancelled = false;
    void getGames()
      .then((metas) => {
        if (cancelled) {
          return;
        }
        const active = metas.find(
          (meta) =>
            meta.id !== gameId &&
            meta.closedAt === null &&
            (meta.playerA === peerPubkey || meta.playerB === peerPubkey) &&
            (meta.playerA === identity.publicKeyId ||
              meta.playerB === identity.publicKeyId),
        );
        setActivePeerGameId(active?.id ?? null);
      })
      .catch(() => {
        // The active-game shortcut is optional.
      });

    return () => {
      cancelled = true;
    };
  }, [game, gameId, identity.publicKeyId, peerPubkey, relayReady, state]);

  useEffect(() => {
    if (!acceptedRematchId || acceptedRematchId === gameId) {
      return;
    }
    // The first offers load describes history. Only follow a rematch that is
    // accepted while this screen is open.
    if (initialAcceptedRematchRef.current === undefined) {
      return;
    }
    if (initialAcceptedRematchRef.current === acceptedRematchId) {
      return;
    }
    void openRematchGame(acceptedRematchId);
  }, [acceptedRematchId, game, gameId, peerDisplayName, peerFingerprint, peerPubkey, state]);

  // A new move resets the nudge UI. Sending a nudge does not change the
  // game's updatedAt, so the confirmation message remains visible.
  useEffect(() => {
    setNudgedFor(null);
    setNudgeMessage(null);
    setNudgeError(null);
  }, [game?.updatedAt]);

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

  function markOfferAcceptedByMove() {
    const now = new Date().toISOString();
    if (match?.status === "requested" && match.requestedBy !== identity.publicKeyId) {
      setMatch({ ...match, status: "accepted", updatedAt: now });
    }
    if (
      rematch?.status === "requested" &&
      rematch.newGameId === gameId &&
      rematch.requestedBy !== identity.publicKeyId
    ) {
      setRematch({ ...rematch, status: "accepted", updatedAt: now });
    }
  }

  async function commit(place: number | null, handoff: number | null) {
    if (!game || game.closedAt || !state || !peerPubkey || busy) {
      return;
    }
    if (!relayReady) {
      setMessage("You're offline. Reconnect to send this move.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      const next = applyMove(state, { place, handoff });
      const cached = cachedGameRef.current;
      const pendingKind = pendingCreationKind(cached);
      if (pendingKind) {
        // The empty board is local. The opening handoff creates the game on the
        // relay and is recorded as its first move in one request.
        const preferences = await loadNotificationPreferences();
        const contactKem = contacts.find(
          (contact) => contact.pubkey === peerPubkey,
        )?.kem;
        const peerKem = await peerKemFor(
          identity,
          peerPubkey,
          peerKemRef.current ?? contactKem,
        );
        const keyShare = await createGameKeyShare(identity, peerKem);
        const moveGame: GameMeta = { ...game, keyShare: keyShare ?? null };
        const envelope = await createMoveEnvelope(
          moveGame,
          next,
          identity,
          peerPubkey,
          moveGame.genesisHash,
          preferences.nudgeNotifications,
        );

        let created: GameMeta;
        if (pendingKind === "rematch") {
          const started = await startRematch(cached!.pendingRematchOf!, {
            gameId: moveGame.id,
            gameSalt: moveGame.gameSalt,
            envelope,
            keyShare,
          });
          created = started.game;
          setRematch(started.rematch);
        } else {
          const createdMatch = await createGameWithMove(peerPubkey, {
            gameId: moveGame.id,
            gameSalt: moveGame.gameSalt,
            envelope,
            pairToken: moveGame.pairToken,
            inviteProof: cached!.pendingMatch?.inviteProof,
            keyShare,
          });
          if (createdMatch.existing) {
            // An open game already exists with this player. Drop the local
            // board and open the real one instead.
            await removeCachedGame(identity.publicKeyId, moveGame.id);
            onOpenGame(createdMatch.game.id, peerDisplayName);
            return;
          }
          created = createdMatch.game;
          setMatch(createdMatch.match);
        }

        setGame(created);
        setState(next);
        setLatestEnvelope(envelope);
        setPendingPlacement(null);
        setSelectedPiece(null);
        setMessage(
          next.status === "active"
            ? "Move sent."
            : "Game over. Review the result, then press Done or Rematch.",
        );
        if (next.status !== "active") {
          void markGameOver(created.id).catch(() => {});
        }
        if (
          historyRef.current &&
          historyRef.current[historyRef.current.length - 1]?.seq === state.seq
        ) {
          historyRef.current = [...historyRef.current, next];
        } else {
          historyRef.current = null;
        }
        await persistGame(
          created,
          next,
          peerPubkey,
          peerDisplayName,
          peerFingerprint,
          historyRef.current,
        );
        try {
          await recordGames(identity.publicKeyId, [
            {
              gameId: created.id,
              peer: peerPubkey,
              myIndex: playerIndexFor(created, identity.publicKeyId),
              state: next,
              history: historyRef.current ?? undefined,
              savedAt: created.updatedAt,
            },
          ]);
        } catch {
          // Statistics are a local convenience; the move remains committed.
        }
        maybeOfferMoveNotifications();
        void publishProfile(created, identity, peerPubkey).catch(() => {});
        return;
      }

      const previousHash = latestEnvelope ? await hashEnvelope(latestEnvelope) : game.genesisHash;
      const preferences = await loadNotificationPreferences();
      const envelope = await createMoveEnvelope(
        game,
        next,
        identity,
        peerPubkey,
        previousHash,
        preferences.nudgeNotifications,
      );
      const result = await postMove(game.id, envelope);
      const updatedGame: GameMeta = result.pairToken
        ? { ...game, pairToken: result.pairToken }
        : game;
      if (updatedGame !== game) {
        setGame(updatedGame);
      }

      const notice =
        next.status === "active"
          ? "Move sent."
          : "Game over. Review the result, then press Done or Rematch.";

      if (next.status !== "active") {
        void markGameOver(game.id).catch(() => {});
      }
      setState(next);
      setLatestEnvelope(envelope);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setMessage(notice);
      markOfferAcceptedByMove();
      maybeOfferMoveNotifications();
      if (
        historyRef.current &&
        historyRef.current[historyRef.current.length - 1]?.seq === state.seq
      ) {
        historyRef.current = [...historyRef.current, next];
      } else {
        historyRef.current = null;
      }
      await persistGame(
        updatedGame,
        next,
        peerPubkey,
        peerDisplayName,
        peerFingerprint,
        historyRef.current,
      );

      try {
        await recordGames(identity.publicKeyId, [
          {
            gameId: updatedGame.id,
            peer: peerPubkey,
            myIndex: playerIndexFor(updatedGame, identity.publicKeyId),
            state: next,
            history: historyRef.current ?? undefined,
            savedAt: updatedGame.updatedAt,
          },
        ]);
      } catch {
        // Statistics are a local convenience; the move remains committed.
      }

      // Keep the published statistics digest fresh with each move so the
      // opponent can detect drifted records.
      void publishProfile(game, identity, peerPubkey).catch(() => {});
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setMessage("Another move arrived first. Refreshing the game.");
        await refresh();
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("You're offline. Reconnect to send this move.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not send the move.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function nudgeOpponent() {
    if (!game || !peerPubkey || nudgeBusy || busy) {
      return;
    }
    if (!relayReady) {
      setNudgeMessage("You're offline. Reconnect to nudge.");
      return;
    }

    setNudgeBusy(true);
    setNudgeError(null);
    setNudgeMessage(null);

    try {
      await sendNudge(game.id);
      setNudgedFor(game.updatedAt);
      setNudgeMessage(`Nudge sent to ${peerDisplayName}.`);
    } catch (caught) {
      if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setNudgeMessage("You're offline. Reconnect to nudge.");
      } else if (caught instanceof ApiError) {
        setNudgeError(caught.message);
      } else {
        setNudgeError(caught instanceof Error ? caught.message : "Could not send the nudge.");
      }
    } finally {
      setNudgeBusy(false);
    }
  }

  async function forfeit() {
    if (!game || game.closedAt || !state || !peerPubkey || busy || state.status !== "active") {
      return;
    }
    if (!relayReady) {
      setMessage("You're offline. Reconnect to forfeit.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      const myIndex = playerIndexFor(game, identity.publicKeyId);
      const next = applyMove(state, { place: null, handoff: null, forfeitBy: myIndex });
      const cached = cachedGameRef.current;
      const pendingKind = pendingCreationKind(cached);
      const preferences = await loadNotificationPreferences();
      let envelope: MoveEnvelope;
      let updatedGame: GameMeta;
      if (pendingKind) {
        // Forfeiting the local board still creates the game on the relay.
        const contactKem = contacts.find(
          (contact) => contact.pubkey === peerPubkey,
        )?.kem;
        const peerKem = await peerKemFor(
          identity,
          peerPubkey,
          peerKemRef.current ?? contactKem,
        );
        const keyShare = await createGameKeyShare(identity, peerKem);
        const moveGame: GameMeta = { ...game, keyShare: keyShare ?? null };
        envelope = await createMoveEnvelope(
          moveGame,
          next,
          identity,
          peerPubkey,
          moveGame.genesisHash,
          preferences.nudgeNotifications,
        );
        if (pendingKind === "rematch") {
          const started = await startRematch(cached!.pendingRematchOf!, {
            gameId: moveGame.id,
            gameSalt: moveGame.gameSalt,
            envelope,
            keyShare,
          });
          updatedGame = started.game;
          setRematch(started.rematch);
        } else {
          const createdMatch = await createGameWithMove(peerPubkey, {
            gameId: moveGame.id,
            gameSalt: moveGame.gameSalt,
            envelope,
            pairToken: moveGame.pairToken,
            inviteProof: cached!.pendingMatch?.inviteProof,
            keyShare,
          });
          if (createdMatch.existing) {
            await removeCachedGame(identity.publicKeyId, moveGame.id);
            onOpenGame(createdMatch.game.id, peerDisplayName);
            return;
          }
          updatedGame = createdMatch.game;
          setMatch(createdMatch.match);
        }
      } else {
        const previousHash = latestEnvelope
          ? await hashEnvelope(latestEnvelope)
          : game.genesisHash;
        envelope = await createMoveEnvelope(
          game,
          next,
          identity,
          peerPubkey,
          previousHash,
          preferences.nudgeNotifications,
        );
        const result = await postMove(game.id, envelope);
        updatedGame = result.pairToken
          ? { ...game, pairToken: result.pairToken }
          : game;
      }
      if (updatedGame !== game) {
        setGame(updatedGame);
      }

      const notice = "You forfeited. Press Done to confirm the result or Rematch to start a new game.";

      void markGameOver(game.id).catch(() => {});
      setState(next);
      setLatestEnvelope(envelope);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setMessage(notice);
      if (
        historyRef.current &&
        historyRef.current[historyRef.current.length - 1]?.seq === state.seq
      ) {
        historyRef.current = [...historyRef.current, next];
      } else {
        historyRef.current = null;
      }
      await persistGame(
        updatedGame,
        next,
        peerPubkey,
        peerDisplayName,
        peerFingerprint,
        historyRef.current,
      );

      try {
        await recordGames(identity.publicKeyId, [
          {
            gameId: updatedGame.id,
            peer: peerPubkey,
            myIndex: playerIndexFor(updatedGame, identity.publicKeyId),
            state: next,
            history: historyRef.current ?? undefined,
            savedAt: updatedGame.updatedAt,
          },
        ]);
      } catch {
        // Statistics are a local convenience; the forfeit remains committed.
      }

      void publishProfile(updatedGame, identity, peerPubkey).catch(() => {});
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setMessage("Another move arrived first. Refreshing the game.");
        await refresh();
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("You're offline. Reconnect to forfeit.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not forfeit the game.");
      }
    } finally {
      setBusy(false);
    }
  }

  function confirmForfeit() {
    setForfeitDialogOpen(false);
    void forfeit();
  }

  async function finishGame() {
    if (!game || !state || busy || !peerPubkey) {
      return;
    }
    if (state.status === "active" && !game.closedAt) {
      return;
    }
    if (!relayReady) {
      setMessage("You're offline. Reconnect to confirm the result.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      await persistGame(
        game,
        state,
        peerPubkey,
        peerDisplayName,
        peerFingerprint,
        historyRef.current,
        new Date().toISOString(),
      );
      // Reviewing and closing are best-effort background writes. The player
      // should not wait for the relay to file a finished game locally.
      void markGameReviewed(game.id).catch(() => {});
      if (!game.closedAt) {
        void closeGame(game.id).catch(() => {});
      }
      onBack();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not confirm the result.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteGame() {
    if (!game || busy) {
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);
    deletingRef.current = true;

    try {
      // A game can be filed locally before the relay records the review, for
      // example when a background review request was lost. Record it now so a
      // deleted log entry does not return as an unreviewed game. The local
      // deletion still succeeds when the relay cannot be reached.
      if (relayReady) {
        const review = (async () => {
          if (game.closedAt) {
            await markGameReviewed(game.id);
          } else {
            await closeGame(game.id);
          }
        })().catch(() => {});
        await Promise.race([
          review,
          new Promise<void>((resolve) =>
            window.setTimeout(resolve, REVIEW_SYNC_TIMEOUT_MS),
          ),
        ]);
      }

      const cached = await loadCachedGames(identity.publicKeyId);
      await saveCachedGames(
        identity.publicKeyId,
        cached.filter((item) => item.meta.id !== game.id),
      );
      onBack();
    } catch (caught) {
      deletingRef.current = false;
      setError(caught instanceof Error ? caught.message : "Could not delete the game.");
      throw caught;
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
        historyRef.current,
        new Date().toISOString(),
      );
      void markGameReviewed(game.id).catch(() => {});
      onRematch(peerPubkey, peerDisplayName, newGameId);
    } catch {
      rematchNavigationRef.current = false;
      setError("Could not open the rematch.");
    }
  }

  async function requestRematch() {
    if (!game || !state || busy || !peerPubkey || rematch) {
      return;
    }
    if (state.status === "active" && !game.closedAt) {
      return;
    }
    if (!relayReady) {
      setMessage("You're offline. Reconnect to request a rematch.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      if (rematchFirstPlayer(state, game) === identity.publicKeyId) {
        // This player opens, so prepare the board locally. Nothing reaches the
        // relay until the opening handoff is sent.
        const pending = await buildPendingRematchGame({
          oldGameId: game.id,
          myPubkey: identity.publicKeyId,
          peerPubkey,
          peerName: peerDisplayName,
          peerFingerprint: peerFingerprint ?? "",
        });
        await saveCachedGame(identity.publicKeyId, pending);
        onOpenGame(pending.meta.id, peerDisplayName);
        return;
      }

      await persistGame(
        game,
        state,
        peerPubkey,
        peerDisplayName,
        peerFingerprint,
        historyRef.current,
        new Date().toISOString(),
      );
      void markGameReviewed(game.id).catch(() => {});
      const contactKem = contacts.find(
        (contact) => contact.pubkey === peerPubkey,
      )?.kem;
      const peerKem = await peerKemFor(
        identity,
        peerPubkey,
        peerKemRef.current ?? contactKem,
      );
      const keyShare = await createGameKeyShare(identity, peerKem);
      const status = await postRematch(
        game.id,
        "accept",
        rematchFirstPlayer(state, game),
        undefined,
        keyShare ?? undefined,
      );
      setRematch(status);
      if (status.newGameId && status.newGameId !== gameId) {
        await openRematchGame(status.newGameId);
      }
    } catch (caught) {
      const blocked = matchBlockedMessage(caught);
      if (blocked) {
        setMessage(blocked);
      } else if (caught instanceof ApiError && caught.status === 409) {
        await refreshOffers();
        setMessage("This game cannot be rematched.");
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("You're offline. Reconnect to request a rematch.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not start the rematch.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function declineRematch(durationMinutes: number | null) {
    if (!game || busy || !peerPubkey || !rematch) {
      return;
    }
    if (!relayReady) {
      setMessage("You're offline. Reconnect to decline the rematch.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      setRematch(await postRematch(rematch.gameId, "decline", undefined, durationMinutes));
      setMessage("Rematch declined.");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        await refreshOffers();
        setMessage("This rematch can no longer be declined.");
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("You're offline. Reconnect to decline the rematch.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not decline the rematch.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancelRematch() {
    if (!game || busy || !peerPubkey || !rematch) {
      return;
    }
    if (!relayReady) {
      setMessage("You're offline. Reconnect to cancel the rematch.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      setRematch(await postRematch(rematch.gameId, "decline"));
      setMessage("Rematch cancelled.");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        await refreshOffers();
        setMessage("This rematch can no longer be cancelled.");
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("You're offline. Reconnect to cancel the rematch.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not cancel the rematch.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function declineMatch(durationMinutes: number | null) {
    if (!game || !match || busy || !peerPubkey) {
      return;
    }
    if (!relayReady) {
      setMessage("You're offline. Reconnect to decline the match.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      setMatch(await postMatch(game.id, "decline", durationMinutes));
      setMessage("Match declined.");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        await refreshOffers();
        setMessage("This match can no longer be declined.");
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("You're offline. Reconnect to decline the match.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not decline the match.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancelMatch() {
    if (!game || !match || busy || !peerPubkey) {
      return;
    }
    if (!relayReady) {
      setMessage("You're offline. Reconnect to cancel the match.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      setMatch(await postMatch(game.id, "decline"));
      setMessage("Match cancelled.");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        await refreshOffers();
        setMessage("This match can no longer be cancelled.");
      } else if (isRelayUnavailable(caught)) {
        onRelayUnavailable();
        setMessage("You're offline. Reconnect to cancel the match.");
      } else {
        setError(caught instanceof Error ? caught.message : "Could not cancel the match.");
      }
    } finally {
      setBusy(false);
    }
  }

  function confirmDecline(durationMinutes: number | null) {
    const kind = declineDialog;
    setDeclineDialog(null);
    if (kind === "match") {
      void declineMatch(durationMinutes);
    } else if (kind === "rematch") {
      void declineRematch(durationMinutes);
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

  if (!game || !state) {
    return (
      <section className="game">
        <div className="toolbar">
          <button type="button" className="secondary" onClick={onBack}>
            <span aria-hidden="true">←</span> Back
          </button>
          {error && (
            <button type="button" onClick={() => void refresh(true)}>
              Retry
            </button>
          )}
        </div>
        <ScreenStatus
          className="status"
          indicator={error || offline ? "none" : "spinner"}
          text={
            offline
              ? "You're offline and this game isn't saved here."
              : "Loading game…"
          }
          error={error}
        />
        <div className="game-layout">
          <div className="board-wrap">
            <BoardSkeleton />
          </div>
          <div className="side-panel">
            <h3>Game</h3>
            <p className="muted">
              {error
                ? "Retry to load this game."
                : offline
                  ? "Reconnect to load this game."
                  : "Loading the game…"}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const myIndex = playerIndexFor(game, identity.publicKeyId);
  const archived = Boolean(game.closedAt && state.status === "active");
  const closedGame = Boolean(game.closedAt) || state.status !== "active";
  const activeGame = state.status === "active" && !archived;
  const nudgeAvailable =
    activeGame &&
    relayReady &&
    !busy &&
    peerNudgeNotifications &&
    state.turn !== myIndex &&
    Date.now() - Date.parse(game.updatedAt) >= NUDGE_AFTER_MS &&
    nudgedFor !== game.updatedAt;
  const lastActionAt =
    game.closedAt && Date.parse(game.closedAt) > Date.parse(game.updatedAt)
      ? game.closedAt
      : game.updatedAt;
  const lastActionLabel = !activeGame
    ? "Ended"
    : state.seq === 0
      ? "Game started"
      : state.turn === myIndex
        ? "Opponent moved"
        : "You moved";
  const reviewedAt =
    cachedGameRef.current?.resultAcknowledgedAt ?? game.reviewedAt ?? null;
  const inGameLog = Boolean(reviewedAt) || archived;
  const pendingMatchGame =
    match?.status === "requested" && match.gameId === gameId && activeGame;
  const pendingRematchGame =
    rematch?.status === "requested" && rematch.newGameId === gameId && activeGame;
  const pendingOfferKind: "match" | "rematch" | null = pendingMatchGame
    ? "match"
    : pendingRematchGame
      ? "rematch"
      : null;
  const declinedMatchGame = match?.status === "declined" && match.gameId === gameId;
  const declinedRematchGame = rematch?.status === "declined" && rematch.newGameId === gameId;
  const declinedOfferKind = declinedMatchGame
    ? "match"
    : declinedRematchGame
      ? "rematch"
      : null;
  const declinedOfferCancelled = declinedMatchGame
    ? match?.declinedBy === match?.requestedBy
    : declinedRematchGame
      ? rematch?.declinedBy === rematch?.requestedBy
      : false;
  const status = declinedOfferKind
    ? `This ${declinedOfferKind} was ${declinedOfferCancelled ? "cancelled" : "declined"}.`
    : archived
      ? "This game was archived because a newer game exists with this player."
      : statusText(state, myIndex, peerDisplayName, pendingPlacement, selectedPiece);

  const sending = state.status === "active" && !archived && busy;
  const indicator: StatusIndicatorState =
    connecting || sending || refreshActive ? "spinner" : relayReady && !offline ? "check" : "none";

  const offerRequestedBy = pendingMatchGame
    ? match?.requestedBy
    : pendingRematchGame
      ? rematch?.requestedBy
      : undefined;
  const offerRequestedByMe = offerRequestedBy === identity.publicKeyId;
  const offerRequestedByPeer = Boolean(pendingOfferKind) && !offerRequestedByMe;
  const canStartRematch =
    Boolean(peerPubkey) &&
    (state.status !== "active" || archived) &&
    !rematch &&
    !activePeerGameId;

  const rematchNotice = pendingMatchGame
    ? offerRequestedByMe
      ? `Match requested. Waiting for ${peerDisplayName} to accept by making a move.`
      : `${peerDisplayName} wants to play. Making a move accepts the match.`
    : pendingRematchGame
      ? offerRequestedByMe
        ? `Rematch requested. Waiting for ${peerDisplayName} to accept by making a move.`
        : `${peerDisplayName} wants a rematch. Making a move accepts the rematch.`
      : declinedMatchGame
        ? `This match was ${declinedOfferCancelled ? "cancelled" : "declined"} and the game was closed.`
        : declinedRematchGame
          ? `This rematch was ${declinedOfferCancelled ? "cancelled" : "declined"} and the game was closed.`
          : rematch?.status === "declined"
            ? rematch.declinedBy === rematch.requestedBy
              ? rematch.declinedBy === identity.publicKeyId
                ? "You cancelled the rematch."
                : `${peerDisplayName} cancelled the rematch.`
              : rematch.declinedBy === identity.publicKeyId
                ? "You declined a rematch for this game."
                : `${peerDisplayName} declined a rematch for this game. Rematch requests are closed.`
            : null;

  let pendingLabel: string | null = null;
  if (connecting && slowConnect) {
    pendingLabel = "Connecting…";
  } else if (sending) {
    pendingLabel = "Sending your move…";
  } else if (refreshActive && slowRefresh) {
    pendingLabel = "Refreshing game status…";
  }

  const statusOverride = offline
    ? "You're offline — showing the saved game."
    : null;
  const visibleStatus = statusOverride ?? status;
  const visiblePending = statusOverride || error ? null : pendingLabel;
  const hasOfferActions = Boolean(
    (closedGame && activePeerGameId) || pendingOfferKind || canStartRematch,
  );
  const showOfferPanel = hasOfferActions || Boolean(rematchNotice);

  return (
    <>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          <span aria-hidden="true">←</span> Back
        </button>
        {state.status === "active" && !archived && (
          <button type="button" className="secondary" disabled={busy} onClick={() => void refresh(true)}>
            Refresh
          </button>
        )}
        {state.status === "active" && !archived && (
          <button
            type="button"
            className="danger-button"
            disabled={busy}
            onClick={() => setForfeitDialogOpen(true)}
          >
            Forfeit
          </button>
        )}
        {closedGame && !reviewedAt && (
          <button
            type="button"
            className="button-with-icon"
            disabled={busy}
            onClick={() => void finishGame()}
          >
            <DoneIcon className="button-icon" />
            <span>Done</span>
          </button>
        )}
        {inGameLog && (
          <button
            type="button"
            className="danger-button"
            disabled={busy}
            onClick={() => setDeleteDialogOpen(true)}
          >
            Delete
          </button>
        )}
      </div>

      {showOfferPanel && (
        <div className="offer-panel">
          {rematchNotice && (
            <p className="notice" role="status" aria-live="polite">
              {rematchNotice}
            </p>
          )}
          {hasOfferActions && (
            <div className="toolbar">
              {closedGame && activePeerGameId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onOpenGame(activePeerGameId, peerDisplayName)}
                >
                  Go to active game
                </button>
              )}

              {pendingOfferKind && offerRequestedByPeer && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => setDeclineDialog(pendingOfferKind)}
                >
                  Decline {pendingOfferKind}
                </button>
              )}
              {pendingOfferKind && offerRequestedByMe && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    pendingOfferKind === "match" ? void cancelMatch() : void cancelRematch()
                  }
                >
                  Cancel {pendingOfferKind}
                </button>
              )}

              {canStartRematch && (
                <button
                  type="button"
                  className="button-with-icon"
                  disabled={busy}
                  onClick={() => void requestRematch()}
                >
                  <RematchIcon className="button-icon" />
                  <span>Rematch</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {message && (
        <p className="notice" role="status" aria-live="polite">
          {message}
        </p>
      )}

      <GameView
        title={`Game with ${peerDisplayName}`}
        lastActionAt={lastActionAt}
        lastActionLabel={lastActionLabel}
        state={state}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
        theme={theme}
        showLabels={showLabels}
        statusText={visibleStatus}
        statusError={error}
        pendingLabel={visiblePending}
        indicator={indicator}
        pendingPlacement={pendingPlacement}
        selectedPiece={selectedPiece}
        myTurn={state.turn === myIndex && !archived}
        onPlace={handlePlace}
        onSelect={handleSelect}
        onSubmit={handleSubmit}
        busy={busy}
        archived={archived}
        nudgeAvailable={nudgeAvailable}
        nudgeBusy={nudgeBusy}
        nudgeMessage={nudgeMessage}
        nudgeError={nudgeError}
        nudgeLabel={`Nudge ${peerDisplayName}`}
        nudgeHint={`It's been a while since ${peerDisplayName} moved.`}
        onNudge={() => void nudgeOpponent()}
      />

      {declineDialog && (
        <DeclineMatchDialog
          peerName={peerDisplayName}
          kind={declineDialog}
          onCancel={() => setDeclineDialog(null)}
          onConfirm={confirmDecline}
        />
      )}

      {deleteDialogOpen && (
        <DeleteGameDialog
          peerName={peerDisplayName}
          onCancel={() => setDeleteDialogOpen(false)}
          onConfirm={deleteGame}
        />
      )}

      {forfeitDialogOpen && (
        <ForfeitDialog
          peerName={peerDisplayName}
          onCancel={() => setForfeitDialogOpen(false)}
          onConfirm={confirmForfeit}
        />
      )}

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
