import { useCallback, useEffect, useRef, useState } from "react";
import type { GameState } from "@tetractoe/rules";
import { fingerprintFromJwk } from "@tetractoe/crypto";
import {
  closeGame,
  getGame,
  getGameOffers,
  getGames,
  getRestrictions,
  markGameOver,
  markGameReviewed,
  sendNudge,
  type GameOffers,
  type MatchRestriction,
} from "../api";
import { backupFileName, createBackupPayload } from "../backup";
import { fallbackDisplayName } from "../displayNames";
import { describeActionError, errorText } from "../errors";
import {
  loadGameState,
  loadPeerProfile,
  peerPubkeyFor,
  playerIndexFor,
} from "../game";
import { createInvite, inviteUrl, INVITE_TTL_OPTIONS, DEFAULT_INVITE_TTL_DAYS } from "../invite";
import {
  getGamesCacheRevision,
  loadCachedGames,
  loadContacts,
  loadRemovedContacts,
  saveCachedGame,
  saveCachedGames,
  saveRemovedContacts,
  type CachedGame,
  type Contact,
  type RemovedContactEntry,
  type StoredIdentity,
} from "../storage";
import {
  collectContactCandidates,
  mergeRecoveredContacts,
  type ContactCandidate,
  type RecoveredPeer,
} from "../contactRecovery";
import { compareActiveGames, compareGamesByEndedDesc, gameStatus, isActiveGame } from "../gameSummary";
import { nudgeWindowOpen } from "../nudge";
import { startRematch } from "../rematch";
import { mergeHistory } from "../history";
import { syncAcknowledgedReviews } from "../reviewSync";
import { recordGames, statsInputsForCachedGames } from "../stats";
import { peerDigestsFromGames, repairPeerStatsFromDigests } from "../statsRepair";
import type { StatusIndicatorState } from "./StatusIndicator";
import { ScreenStatus } from "./ScreenStatus";
import { InlineFeedback } from "./InlineFeedback";
import { CardSkeleton } from "./LoadingSkeleton";
import { UnreadableGamesDialog } from "./UnreadableGamesDialog";
import { DoneIcon, NudgeIcon, PlayIcon, RematchIcon } from "./ActionIcons";
import { useDelayedFlag } from "../useDelayedFlag";
import { realtime, type RealtimeStatus } from "../realtime";
import { useInstallPrompt } from "../installPrompt";
import { resolvePeerNames, type GameWithRemoteName } from "../peerNames";
import {
  displayNameKey,
  duplicateDisplayNameKeys,
  shortPlayerId,
} from "../playerId";

interface HomeScreenProps {
  identity: StoredIdentity;
  contacts: Contact[];
  offline: boolean;
  relayReady: boolean;
  gamesVersion: number;
  onContactsChange: (owner: string, contacts: Contact[]) => void;
  onOpenContact: (contact: Contact) => void;
  onOpenGame: (gameId: string, peerName: string) => void;
  onRematch: (peerPubkey: string, peerName: string, gameId: string) => void;
  onCreateGame: (contact: Contact) => void;
  onPractice: () => void;
  onPracticeAutoma: () => void;
  onRulesOverview: () => void;
  onStats: () => void;
  onTutorial: () => void;
  onRetryConnection: () => void;
  onRelayUnavailable: () => void;
}

type LoadedGame = GameWithRemoteName & {
  offers: GameOffers;
  history?: GameState[];
  statsDigest?: string | null;
  peerNudgeNotifications: boolean | null;
};

/**
 * Resolves names for recovered peers. Peers already named by a loaded game or
 * an existing contact skip the profile fetch. Names come from at most a few
 * representative games per peer, with a stable fallback when none can be read.
 */
async function resolveRecoveredPeers(
  candidates: ContactCandidate[],
  identity: StoredIdentity,
): Promise<RecoveredPeer[]> {
  const queue = candidates.slice();
  const recovered: RecoveredPeer[] = [];

  async function worker() {
    for (;;) {
      const candidate = queue.shift();
      if (!candidate) {
        return;
      }

      let name = candidate.name;
      if (!name) {
        for (const gameId of candidate.profileGameIds) {
          try {
            const detail = await getGame(gameId);
            const profile = await loadPeerProfile(detail, identity, candidate.peer);
            if (profile.displayName) {
              name = profile.displayName;
              break;
            }
          } catch {
            // Try the next representative game.
          }
        }
      }

      let fingerprint = candidate.fingerprint ?? "";
      if (!fingerprint) {
        try {
          fingerprint = await fingerprintFromJwk(
            JSON.parse(candidate.peer) as JsonWebKey,
          );
        } catch {
          fingerprint = "";
        }
      }

      const nameIsFallback = !name;
      recovered.push({
        peer: candidate.peer,
        name: name ?? fallbackDisplayName(fingerprint),
        fingerprint,
        pairToken: candidate.pairToken,
        newestUpdatedAt: candidate.newestUpdatedAt,
        nameIsFallback,
      });
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(4, Math.max(1, candidates.length)) }, worker),
  );
  return recovered;
}

export function HomeScreen({
  identity,
  contacts,
  offline,
  relayReady,
  gamesVersion,
  onContactsChange,
  onOpenContact,
  onOpenGame,
  onRematch,
  onCreateGame,
  onPractice,
  onPracticeAutoma,
  onRulesOverview,
  onStats,
  onTutorial,
  onRetryConnection,
  onRelayUnavailable,
}: HomeScreenProps) {
  const [games, setGames] = useState<CachedGame[]>([]);
  const [offers, setOffers] = useState<Record<string, GameOffers>>({});
  const [restrictions, setRestrictions] = useState<MatchRestriction[]>([]);
  const gamesRef = useRef<CachedGame[]>([]);
  const promptedUnreadableIdsRef = useRef<Set<string>>(new Set());
  const removedContactsRef = useRef<RemovedContactEntry[]>([]);
  const refreshRequestRef = useRef(0);
  const initialRefreshDoneRef = useRef(false);
  const ownerRef = useRef(identity.publicKeyId);
  ownerRef.current = identity.publicKeyId;
  const contactsRef = useRef(contacts);
  contactsRef.current = contacts;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [realtimeStatus, setRealtimeStatus] = useState<RealtimeStatus>(realtime.status());
  const realtimeConnected = realtimeStatus === "connected";
  const realtimeBackoff = realtimeStatus === "backoff";
  const [error, setError] = useState<string | null>(null);
  const [unreadableGameIds, setUnreadableGameIds] = useState<string[]>([]);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [inviteExpiresAt, setInviteExpiresAt] = useState<number | null>(null);
  const [inviteTtlDays, setInviteTtlDays] = useState<number>(DEFAULT_INVITE_TTL_DAYS);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [installStatus, setInstallStatus] = useState<string | null>(null);
  const [busyReviewGameId, setBusyReviewGameId] = useState<string | null>(null);
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [peerNudgePrefs, setPeerNudgePrefs] = useState<Record<string, boolean>>({});
  const [nudgeBusyGameId, setNudgeBusyGameId] = useState<string | null>(null);
  const [nudgeFeedback, setNudgeFeedback] = useState<{
    gameId: string;
    updatedAt: string;
    message: string | null;
    error: string | null;
  } | null>(null);
  const { canInstall, installed, promptInstall } = useInstallPrompt();

  const refresh = useCallback(async () => {
    if (!relayReady) {
      return;
    }

    const owner = identity.publicKeyId;
    const requestId = ++refreshRequestRef.current;
    const cacheRevisionAtStart = getGamesCacheRevision();
    setRefreshing(true);
    setError(null);
    try {
      try {
        const nextRestrictions = await getRestrictions();
        if (requestId === refreshRequestRef.current && owner === ownerRef.current) {
          setRestrictions(nextRestrictions);
        }
      } catch {
        // Restrictions are advisory; game loading should continue without them.
      }

      const metas = await getGames();
      const metaById = new Map(metas.map((meta) => [meta.id, meta]));
      const cachedById = new Map(gamesRef.current.map((game) => [game.meta.id, game]));
      syncAcknowledgedReviews(metas, gamesRef.current);
      // Active games are always pulled from the relay. A closed game never
      // changes again, so its cached state is reused unless the cached copy is
      // stale (it was cached while the game was still active) or the game is
      // uncached and still waiting for review.
      const loadableMetas = metas.filter((meta) => {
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
        loadableMetas.map(async (meta) => {
          const cached = cachedById.get(meta.id);

          try {
            const detail = await getGame(meta.id);
            const peer = peerPubkeyFor(meta, identity.publicKeyId);
            const loaded = await loadGameState(detail, identity, peer, cached?.history);
            const { state } = loaded;
            const nudgedFor =
              cached?.nudgedFor === meta.updatedAt ? cached.nudgedFor : null;
            const history = mergeHistory(cached?.history, loaded.history, state);
            if (state.status !== "active" && !detail.game.closedAt) {
              void markGameOver(meta.id).catch(() => {});
            }
            const myIndex = playerIndexFor(meta, identity.publicKeyId);
            const existing = contactsRef.current.find((contact) => contact.pubkey === peer);
            const fingerprint = await fingerprintFromJwk(JSON.parse(peer) as JsonWebKey);
            let remoteName: string | null = null;
            let peerStatsDigest: string | null = null;
            try {
              const profile = await loadPeerProfile(detail, identity, peer);
              remoteName = profile.displayName;
              peerStatsDigest = profile.statsDigest;
            } catch {
              // Fall back to the local contact name if the profile cannot be read.
            }

            let gameOffers: GameOffers | null = null;
            try {
              gameOffers = await getGameOffers(meta.id);
            } catch {
              // Offer status is advisory; keep the result visible without it.
            }

            return {
              meta,
              state,
              myIndex,
              peer,
              peerName: remoteName ?? existing?.name ?? fallbackDisplayName(fingerprint),
              fingerprint,
              resultAcknowledgedAt: cached?.resultAcknowledgedAt ?? meta.reviewedAt ?? null,
              remoteName,
              statsDigest: peerStatsDigest,
              offers: gameOffers ?? { rematch: null, match: null },
              history,
              nudgedFor,
              peerNudgeNotifications: loaded.peerNudgeNotifications,
            } as LoadedGame;
          } catch {
            return null;
          }
        }),
      );

      const summaries = results.filter((summary): summary is LoadedGame => summary !== null);
      const nextPeerNudgePrefs: Record<string, boolean> = {};
      for (const summary of summaries) {
        nextPeerNudgePrefs[summary.meta.id] =
          summary.peerNudgeNotifications ?? true;
      }
      const summaryIds = new Set(summaries.map((summary) => summary.meta.id));
      const unreadableIds = loadableMetas
        .filter((meta) => meta.closedAt !== null && !summaryIds.has(meta.id))
        .map((meta) => meta.id);
      const attemptedIds = new Set(loadableMetas.map((meta) => meta.id));
      const serverIds = new Set(metas.map((game) => game.id));

      // A closed cached game is not reloaded, but its offers can still change.
      // Refresh them so rematch requests and declines stay visible in the log.
      const cachedOfferIds = metas
        .filter((meta) => meta.closedAt !== null && !summaryIds.has(meta.id))
        .map((meta) => meta.id);
      const cachedOfferResults = await Promise.all(
        cachedOfferIds.map(async (id) => {
          try {
            return { id, offers: await getGameOffers(id) };
          } catch {
            return null;
          }
        }),
      );

      const merged: LoadedGame[] = [...summaries];
      for (const cached of gamesRef.current) {
        if (summaryIds.has(cached.meta.id)) {
          continue;
        }
        const serverMeta = attemptedIds.has(cached.meta.id)
          ? undefined
          : metaById.get(cached.meta.id);
        const archived =
          cached.state.status !== "active" ||
          Boolean((serverMeta ?? cached.meta).closedAt);
        if (!archived && !serverIds.has(cached.meta.id)) {
          continue;
        }
        merged.push({
          ...cached,
          meta: serverMeta ?? cached.meta,
          resultAcknowledgedAt:
            cached.resultAcknowledgedAt ?? serverMeta?.reviewedAt ?? null,
          remoteName: null,
          offers: { rematch: null, match: null },
          peerNudgeNotifications: null,
        });
      }

      if (requestId !== refreshRequestRef.current || owner !== ownerRef.current) {
        return;
      }

      setPeerNudgePrefs(nextPeerNudgePrefs);

      if (unreadableIds.length === 0) {
        setUnreadableGameIds([]);
      } else if (
        unreadableIds.some((id) => !promptedUnreadableIdsRef.current.has(id))
      ) {
        for (const id of unreadableIds) {
          promptedUnreadableIdsRef.current.add(id);
        }
        setUnreadableGameIds(unreadableIds);
      }

      const { names: canonicalNames, fingerprints: peerFingerprints } =
        resolvePeerNames(merged, contactsRef.current);

      const namedGames: CachedGame[] = merged.map((game) => ({
        meta: game.meta,
        state: game.state,
        ...(game.history ? { history: game.history } : {}),
        myIndex: game.myIndex,
        peer: game.peer,
        peerName: canonicalNames.get(game.peer) ?? game.peerName,
        fingerprint: game.fingerprint || peerFingerprints.get(game.peer) || "",
        resultAcknowledgedAt: game.resultAcknowledgedAt ?? null,
        ...(game.nudgedFor === game.meta.updatedAt ? { nudgedFor: game.nudgedFor } : {}),
      }));

      gamesRef.current = namedGames;
      setGames(namedGames);
      const nextOffers: Record<string, GameOffers> = {};
      for (const game of merged) {
        if (game.offers) {
          nextOffers[game.meta.id] = game.offers;
        }
      }
      for (const entry of cachedOfferResults) {
        if (entry) {
          nextOffers[entry.id] = entry.offers;
        }
      }
      setOffers(nextOffers);
      setLoading(false);

      // Peers publish a statistics digest with their profile. A disagreement
      // triggers a background repair of drifted local records.
      const peerDigests = peerDigestsFromGames(summaries);
      if (peerDigests.size > 0) {
        void repairPeerStatsFromDigests(identity, peerDigests).catch(() => {});
      }

      try {
        if (getGamesCacheRevision() === cacheRevisionAtStart) {
          const namedIds = new Set(namedGames.map((game) => game.meta.id));
          const stored = await loadCachedGames(owner);
          if (getGamesCacheRevision() === cacheRevisionAtStart) {
            // Keep standalone closed games (restored or device-only archives)
            // that this particular refresh did not load.
            const preserved = stored.filter(
              (game) => !namedIds.has(game.meta.id) && game.meta.closedAt !== null,
            );
            await saveCachedGames(
              owner,
              preserved.length > 0 ? [...namedGames, ...preserved] : namedGames,
            );
          }
        }
      } catch {
        // Caching is best-effort; the UI can still use the current in-memory data.
      }

      try {
        await recordGames(owner, statsInputsForCachedGames(summaries));
      } catch {
        // Statistics are a local convenience; game loading still succeeds.
      }

      // Contacts are recovered from every retained game, not just the games
      // that were loaded into the visible log. A closed, already-reviewed game
      // that is not cached still proves the pair relationship.
      const namedPeers = new Map<string, { name: string; fingerprint: string }>();
      for (const [peer, name] of canonicalNames) {
        namedPeers.set(peer, { name, fingerprint: peerFingerprints.get(peer) ?? "" });
      }
      const { candidates, removalEntries, overridden } = collectContactCandidates({
        owner,
        metas,
        localGames: gamesRef.current.map((game) => ({
          peer: game.peer,
          peerName: game.peerName,
          fingerprint: game.fingerprint,
        })),
        namedPeers,
        existingContacts: contactsRef.current,
        removedEntries: removedContactsRef.current,
      });

      const recovered = await resolveRecoveredPeers(candidates, identity);

      if (requestId !== refreshRequestRef.current || owner !== ownerRef.current) {
        return;
      }

      const { contacts: recoveredContacts, changed } = mergeRecoveredContacts(
        contactsRef.current,
        recovered,
      );
      if (changed) {
        onContactsChange(owner, recoveredContacts);
      }
      if (overridden.length > 0) {
        removedContactsRef.current = removalEntries;
        try {
          await saveRemovedContacts(owner, removalEntries);
        } catch {
          // The contact is already back; the removal marker is best-effort.
        }
      }
    } catch (caught) {
      if (requestId !== refreshRequestRef.current || owner !== ownerRef.current) {
        return;
      }
      setLoading(false);
      const failure = describeActionError(caught, {
        offline: "You're offline. Reconnect to load games.",
        fallback: "Could not load games.",
      });
      if (failure.relayUnavailable) {
        onRelayUnavailable();
      }
      setError(failure.error);
    } finally {
      if (requestId === refreshRequestRef.current && owner === ownerRef.current) {
        initialRefreshDoneRef.current = true;
        setRefreshing(false);
      }
    }
  }, [identity, onContactsChange, onRelayUnavailable, relayReady]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => realtime.onStatus(setRealtimeStatus), []);

  // Live hints only trigger a fetch when the list may actually have changed.
  // A resync (after reconnecting) always refreshes so missed events are caught.
  useEffect(() => {
    return realtime.subscribe((hint) => {
      if (!relayReady) {
        return;
      }
      if (hint.type === "resync") {
        void refreshRef.current();
        return;
      }
      if (hint.kind === "offers") {
        void refreshRef.current();
        return;
      }
      const known = gamesRef.current.find((game) => game.meta.id === hint.gameId)?.meta;
      if (
        known &&
        known.lastSeq === hint.lastSeq &&
        (known.closedAt ?? null) === hint.closedAt
      ) {
        return;
      }
      void refreshRef.current();
    });
  }, [relayReady]);

  function applyGameUpdate(summary: CachedGame) {
    const next = gamesRef.current.map((game) =>
      game.meta.id === summary.meta.id ? summary : game,
    );
    gamesRef.current = next;
    setGames(next);
  }

  function nudgeAvailableFor(summary: CachedGame): boolean {
    const peerAllowsNudges = peerNudgePrefs[summary.meta.id];
    return (
      peerAllowsNudges !== undefined &&
      peerAllowsNudges &&
      summary.state.status === "active" &&
      !summary.meta.closedAt &&
      summary.state.turn !== summary.myIndex &&
      nudgeWindowOpen(summary.meta.updatedAt) &&
      summary.nudgedFor !== summary.meta.updatedAt
    );
  }

  async function nudgeOpponent(summary: CachedGame) {
    if (nudgeBusyGameId || !relayReady) {
      return;
    }

    const gameId = summary.meta.id;
    const updatedAt = summary.meta.updatedAt;
    setNudgeBusyGameId(gameId);
    setNudgeFeedback(null);

    try {
      await sendNudge(gameId);
      const nudged: CachedGame = { ...summary, nudgedFor: updatedAt };
      applyGameUpdate(nudged);
      try {
        await saveCachedGame(identity.publicKeyId, nudged);
      } catch {
        // The in-memory list still hides the duplicate offer if caching fails.
      }
      setNudgeFeedback({
        gameId,
        updatedAt,
        message: `Nudge sent to ${summary.peerName}.`,
        error: null,
      });
    } catch (caught) {
      const failure = describeActionError(caught, {
        offline: "You're offline. Reconnect to nudge.",
        fallback: "Could not send the nudge.",
        conflict: "A nudge was already sent for this move.",
      });
      if (failure.relayUnavailable) {
        onRelayUnavailable();
      }
      if (failure.reason === "conflict") {
        const nudged: CachedGame = { ...summary, nudgedFor: updatedAt };
        applyGameUpdate(nudged);
        try {
          await saveCachedGame(identity.publicKeyId, nudged);
        } catch {
          // The offer is still suppressed for this turn.
        }
      }
      setNudgeFeedback({
        gameId,
        updatedAt,
        message: failure.message,
        error: failure.error,
      });
    } finally {
      setNudgeBusyGameId(null);
    }
  }

  async function fileFinishedGame(summary: CachedGame) {
    if (busyReviewGameId) {
      return;
    }
    if (!relayReady) {
      setReviewMessage("You're offline. Reconnect to confirm the result.");
      return;
    }

    setBusyReviewGameId(summary.meta.id);
    setReviewMessage(null);
    setReviewError(null);

    const reviewed: CachedGame = {
      ...summary,
      resultAcknowledgedAt: new Date().toISOString(),
    };
    applyGameUpdate(reviewed);
    try {
      await saveCachedGame(identity.publicKeyId, reviewed);
    } catch {
      // The in-memory list still files the game if local caching fails.
    }
    // Reviewing and closing are best-effort background writes. The player
    // should not wait for the relay to file a finished game locally.
    void markGameReviewed(summary.meta.id).catch(() => {});
    if (!summary.meta.closedAt) {
      void closeGame(summary.meta.id).catch(() => {});
    }
    setBusyReviewGameId(null);
  }

  async function startRematchFromList(summary: CachedGame) {
    if (busyReviewGameId) {
      return;
    }
    if (!relayReady) {
      setReviewMessage("You're offline. Reconnect to request a rematch.");
      return;
    }

    setBusyReviewGameId(summary.meta.id);
    setReviewMessage(null);
    setReviewError(null);

    try {
      const started = await startRematch({
        identity,
        game: summary.meta,
        state: summary.state,
        peerPubkey: summary.peer,
        peerName: summary.peerName,
        peerFingerprint: summary.fingerprint,
        knownKem: contactsRef.current.find(
          (contact) => contact.pubkey === summary.peer,
        )?.kem,
      });

      if (started.kind === "pending") {
        onOpenGame(started.game.meta.id, summary.peerName);
        return;
      }

      if (started.newGameId && started.newGameId !== summary.meta.id) {
        const reviewed: CachedGame = {
          ...summary,
          resultAcknowledgedAt: new Date().toISOString(),
        };
        applyGameUpdate(reviewed);
        try {
          await saveCachedGame(identity.publicKeyId, reviewed);
        } catch {
          // The rematch still opens if the old game cannot be cached as filed.
        }
        void markGameReviewed(summary.meta.id).catch(() => {});
        onRematch(summary.peer, summary.peerName, started.newGameId);
      } else {
        setReviewMessage("Rematch requested.");
      }
    } catch (caught) {
      const failure = describeActionError(caught, {
        offline: "You're offline. Reconnect to request a rematch.",
        fallback: "Could not request a rematch.",
      });
      if (failure.relayUnavailable) {
        onRelayUnavailable();
      }
      if (failure.message !== null) {
        setReviewMessage(failure.message);
      }
      if (failure.error !== null) {
        setReviewError(failure.error);
      }
    } finally {
      setBusyReviewGameId(null);
    }
  }

  async function deleteUnreadableGames(ids: string[]) {
    const owner = identity.publicKeyId;
    refreshRequestRef.current += 1;
    const cached = await loadCachedGames(owner);
    await saveCachedGames(
      owner,
      cached.filter((game) => !ids.includes(game.meta.id)),
    );
    const nextGames = gamesRef.current.filter(
      (game) => !ids.includes(game.meta.id),
    );
    gamesRef.current = nextGames;
    setGames(nextGames);
    setUnreadableGameIds([]);
    // These are finished but cannot be reviewed. Mark them reviewed in the
    // background so they do not immediately return as awaiting review.
    for (const id of ids) {
      void markGameReviewed(id).catch(() => {});
    }
  }

  async function downloadGamesBackup(): Promise<string> {
    const [latestContacts, cachedGames] = await Promise.all([
      loadContacts(identity.publicKeyId),
      loadCachedGames(identity.publicKeyId),
    ]);
    const payload = createBackupPayload(identity, latestContacts, cachedGames);
    const name = backupFileName(identity.displayName);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return name;
  }

  function askAboutUnreadableGamesLater() {
    setUnreadableGameIds([]);
  }

  useEffect(() => {
    let cancelled = false;

    async function start() {
      try {
        const [cached, removedContacts] = await Promise.all([
          loadCachedGames(identity.publicKeyId),
          loadRemovedContacts(identity.publicKeyId),
        ]);
        if (cancelled) {
          return;
        }
        removedContactsRef.current = removedContacts;
        const visibleCached = cached.map((game) => ({
          ...game,
          resultAcknowledgedAt:
            game.resultAcknowledgedAt ?? game.meta.reviewedAt ?? null,
        }));
        gamesRef.current = visibleCached;
        setGames(visibleCached);
        if (visibleCached.length > 0) {
          setLoading(false);
        }
      } catch {
        // The cache is optional; server refresh will populate the list.
      }

      if (!cancelled) {
        await refreshRef.current();
      }
    }

    async function tick() {
      if (!cancelled) {
        await refreshRef.current();
      }
    }

    void start();
    const timer = window.setInterval(() => {
      void tick();
    }, realtimeConnected ? 30000 : realtimeBackoff ? 60000 : 10000);
    window.addEventListener("focus", tick);

    return () => {
      cancelled = true;
      refreshRequestRef.current += 1;
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [
    gamesVersion,
    identity.publicKeyId,
    realtimeBackoff,
    realtimeConnected,
    relayReady,
  ]);

  async function handleInvite() {
    setCopyStatus(null);
    try {
      const ttlMs = inviteTtlDays * 24 * 60 * 60 * 1000;
      const invite = await createInvite(identity, ttlMs);
      setInviteLink(inviteUrl(invite));
      setInviteExpiresAt(invite.exp);
    } catch (caught) {
      setError(errorText(caught, "Could not create an invite."));
    }
  }

  async function handleInstall() {
    setInstallStatus(null);
    const outcome = await promptInstall();
    if (outcome === "unavailable") {
      setInstallStatus(
        "Use your browser's Install, Create Shortcut, or Add to Home Screen option to install Tetractoe.",
      );
    } else if (outcome === "accepted") {
      setInstallStatus("Tetractoe is being installed.");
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

  const canceledOfferGames = new Set<string>();
  for (const item of Object.values(offers)) {
    if (item.match?.status === "declined") {
      canceledOfferGames.add(item.match.gameId);
    }
    if (item.rematch?.status === "declined" && item.rematch.newGameId) {
      canceledOfferGames.add(item.rematch.newGameId);
    }
  }
  const visibleGames = games.filter(
    (summary) =>
      !(canceledOfferGames.has(summary.meta.id) && summary.meta.lastSeq === 0),
  );

  const outgoingRestrictions = new Map<string, MatchRestriction>();
  const incomingRestrictions = new Map<string, MatchRestriction>();
  for (const restriction of restrictions) {
    if (restriction.blocker === identity.publicKeyId) {
      outgoingRestrictions.set(restriction.blocked, restriction);
    }
    if (restriction.blocked === identity.publicKeyId) {
      incomingRestrictions.set(restriction.blocker, restriction);
    }
  }
  const blockedRestrictions = restrictions.filter(
    (restriction) =>
      restriction.blocker === identity.publicKeyId && restriction.expiresAt === null,
  );
  const blockedPubkeys = new Set(blockedRestrictions.map((restriction) => restriction.blocked));
  const visibleContacts = contacts.filter((contact) => !blockedPubkeys.has(contact.pubkey));
  const duplicateNames = duplicateDisplayNameKeys(contacts);

  function restrictionNote(pubkey: string): string | null {
    const outgoing = outgoingRestrictions.get(pubkey);
    const incoming = incomingRestrictions.get(pubkey);
    const notes: string[] = [];
    if (outgoing && outgoing.expiresAt) {
      notes.push(`Matches paused until ${new Date(outgoing.expiresAt).toLocaleString()}.`);
    }
    if (incoming) {
      notes.push(
        incoming.expiresAt
          ? `Blocked you until ${new Date(incoming.expiresAt).toLocaleString()}.`
          : "This player has blocked you.",
      );
    }
    return notes.length > 0 ? notes.join(" ") : null;
  }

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
  const activeGames = [...activeByPeer.values()].sort(compareActiveGames);
  const reviewGames = visibleGames
    .filter(
      (summary) => !isActiveGame(summary) && !summary.resultAcknowledgedAt,
    )
    .sort(compareGamesByEndedDesc);
  const logGames = visibleGames
    .filter(
      (summary) => !isActiveGame(summary) && Boolean(summary.resultAcknowledgedAt),
    )
    .sort(compareGamesByEndedDesc);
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
        ? "No active games. Finished games above are waiting for your review."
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
      pendingLabel = "Connecting…";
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
    statusText = error ? "" : "No games yet. Invite someone below, or start an offline game.";
  }

  return (
    <div>
      {reviewGames.length > 0 && (
        <section aria-labelledby="review-heading">
          <h2 id="review-heading">Finished Games</h2>
          <p className="muted">Review the result, then press Done or start a rematch.</p>
          <ul className="card-list">
            {reviewGames.map((summary) => {
              const offer = offers[summary.meta.id] ?? null;
              const canRematch =
                !offer?.rematch && !activeByPeer.has(summary.peer);
              const busy = busyReviewGameId === summary.meta.id;
              return (
                <li key={summary.meta.id} className="game-card-row">
                  <button
                    type="button"
                    className="card game-card-open"
                    onClick={() => onOpenGame(summary.meta.id, summary.peerName)}
                  >
                    <span className="card-title">Game with {summary.peerName}</span>
                    <span className="card-subtitle">{gameStatus(summary, offer, identity.publicKeyId)}</span>
                    <span className="card-meta">
                      Ended {new Date(summary.meta.updatedAt).toLocaleString()}
                    </span>
                  </button>
                  <div className="game-card-actions">
                    <button
                      type="button"
                      className="card-icon-button"
                      disabled={busy}
                      onClick={() => void fileFinishedGame(summary)}
                    >
                      <DoneIcon className="button-icon" />
                      <span className="sr-only">Done</span>
                    </button>
                    {canRematch && (
                      <button
                        type="button"
                        className="secondary card-icon-button"
                        disabled={busy}
                        onClick={() => void startRematchFromList(summary)}
                      >
                        <RematchIcon className="button-icon" />
                        <span className="sr-only">Rematch</span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <InlineFeedback
            message={reviewMessage}
            error={reviewError}
            className="inline-feedback"
          />
        </section>
      )}

      <section aria-labelledby="games-heading">
        <h2 id="games-heading">Active Games</h2>
        <ScreenStatus
          className="notice"
          indicator={offline ? "none" : statusIndicator}
          text={
            offline
              ? "You're offline. Showing saved games; offline games still work."
              : statusText
          }
          pendingLabel={offline ? null : pendingLabel}
          error={error}
          action={
            offline && !error ? (
              <button type="button" onClick={onRetryConnection}>
                Try again
              </button>
            ) : null
          }
        />
        {loadingGames ? (
          <CardSkeleton />
        ) : (
          <ul className="card-list">
            {activeGames.map((summary) => {
              const canNudge = nudgeAvailableFor(summary);
              const nudgeBusy = nudgeBusyGameId === summary.meta.id;
              const feedback =
                nudgeFeedback &&
                nudgeFeedback.gameId === summary.meta.id &&
                nudgeFeedback.updatedAt === summary.meta.updatedAt
                  ? nudgeFeedback
                  : null;
              return (
                <li key={summary.meta.id} className="game-card-row">
                  <button
                    type="button"
                    className={`card${summary.state.turn === summary.myIndex ? " card-active" : ""}`}
                    onClick={() => onOpenGame(summary.meta.id, summary.peerName)}
                  >
                    <span className="card-title">Game with {summary.peerName}</span>
                    <span className="card-subtitle">{gameStatus(summary, offers[summary.meta.id] ?? null, identity.publicKeyId)}</span>
                    <span className="card-meta">
                      Updated {new Date(summary.meta.updatedAt).toLocaleString()}
                    </span>
                  </button>
                  {(canNudge || nudgeBusy || feedback) && (
                    <div className="game-card-actions">
                      {canNudge && (
                        <button
                          type="button"
                          className="secondary card-icon-button"
                          disabled={nudgeBusyGameId !== null}
                          onClick={() => void nudgeOpponent(summary)}
                        >
                          <NudgeIcon className="button-icon" />
                          <span className="sr-only">Nudge {summary.peerName}</span>
                        </button>
                      )}
                      {feedback && (
                        <InlineFeedback
                          message={feedback.message}
                          error={feedback.error}
                          className="inline-feedback"
                        />
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>


      <section aria-labelledby="game-log-heading">
        <h2 id="game-log-heading">Game Log</h2>
        <details className="game-log">
          <summary>
            {logGames.length} completed game{logGames.length === 1 ? "" : "s"}
          </summary>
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
                    <span className="card-subtitle">{gameStatus(summary, offers[summary.meta.id] ?? null, identity.publicKeyId)}</span>
                    <span className="card-meta">
                      Ended {new Date(summary.meta.closedAt ?? summary.meta.updatedAt).toLocaleString()}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </details>
      </section>

      <section aria-labelledby="home-stats-heading">
        <h2 id="home-stats-heading">Your Statistics</h2>
        <p className="muted">
          Your results and move counts are saved with your player.
        </p>
        <button type="button" onClick={onStats}>
          Stats
        </button>
      </section>

      <section aria-labelledby="contacts-heading">
        <h2 id="contacts-heading">Contacts</h2>
        <p className="muted">
          Your contacts are saved here. You can start a rematch with a contact without a new invite. Tap a contact for details.
        </p>
        {visibleContacts.length === 0 ? (
          <p>{blockedRestrictions.length > 0 ? "All contacts are blocked." : "No contacts yet."}</p>
        ) : (
          <ul className="card-list">
            {visibleContacts.map((contact) => {
              const incoming = incomingRestrictions.get(contact.pubkey);
              const note = restrictionNote(contact.pubkey);
              return (
                <li key={contact.pubkey} className="contact-card">
                  <div>
                    <button
                      type="button"
                      className="contact-open"
                      onClick={() => onOpenContact(contact)}
                    >
                      <strong>
                        {contact.name}
                        {duplicateNames.has(displayNameKey(contact.name)) && (
                          <span className="player-suffix">
                            {" "}
                            ({shortPlayerId(contact.pubkey)})
                          </span>
                        )}
                      </strong>
                    </button>
                    {note && <span className="card-subtitle">{note}</span>}
                  </div>
                  <button
                    type="button"
                    className="card-icon-button"
                    disabled={Boolean(incoming)}
                    title={
                      incoming
                        ? "This player has paused or blocked new matches with you."
                        : undefined
                    }
                    onClick={() => onCreateGame(contact)}
                  >
                    <PlayIcon className="button-icon" />
                    <span className="sr-only">Play</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="invite-heading">
        <h2 id="invite-heading">Invite Someone</h2>
        <p className="muted">
          Create an invite link to share with the other player. Anyone who has the
          link can use it until it expires, and accepting it adds them to your
          contacts.
        </p>
        <label htmlFor="invite-expiry">Invite link expires</label>
        <select
          id="invite-expiry"
          value={inviteTtlDays}
          onChange={(event) => setInviteTtlDays(Number(event.currentTarget.value))}
        >
          {INVITE_TTL_OPTIONS.map((option) => (
            <option key={option.days} value={option.days}>
              {option.label}
            </option>
          ))}
        </select>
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
            {inviteExpiresAt !== null && (
              <p className="hint">
                This link works for anyone who has it until{" "}
                {new Date(inviteExpiresAt).toLocaleString()}.
              </p>
            )}
            <InlineFeedback message={copyStatus} className="inline-feedback" />
          </div>
        )}
      </section>

      <section aria-labelledby="learn-heading">
        <h2 id="learn-heading">Learn the Game</h2>
        <p className="muted">
          Read a rules overview, play a short scripted tutorial, or practice against the
          Automa.
        </p>
        <div className="toolbar">
          <button type="button" onClick={onRulesOverview}>
            Rules
          </button>
          <button type="button" onClick={onTutorial}>
            Tutorial
          </button>
          <button type="button" onClick={onPracticeAutoma}>
            Vs. Automa
          </button>
        </div>
      </section>

      <section aria-labelledby="practice-heading">
        <h2 id="practice-heading">Offline Game</h2>
        <p className="muted">
          Play by passing the device back and forth, or practice solo.
        </p>
        <button type="button" onClick={onPractice}>
          Play
        </button>
      </section>

      {!installed && (
        <section aria-labelledby="install-heading">
          <h2 id="install-heading">Install App</h2>
          <p className="muted">
            Install Tetractoe to launch it from your home screen and play in its own window.
          </p>
          {!canInstall && (
            <p className="hint">
              This browser does not offer an automatic install prompt, so you may need to
              choose Install, Create Shortcut, or Add to Home Screen from the browser menu.
            </p>
          )}
          <button type="button" onClick={() => void handleInstall()}>
            Install app
          </button>
          <InlineFeedback message={installStatus} className="inline-feedback" />
        </section>
      )}

      {unreadableGameIds.length > 0 && (
        <UnreadableGamesDialog
          count={unreadableGameIds.length}
          onAskAgainLater={askAboutUnreadableGamesLater}
          onDownloadBackup={downloadGamesBackup}
          onDelete={() => deleteUnreadableGames(unreadableGameIds)}
        />
      )}
    </div>
  );
}
