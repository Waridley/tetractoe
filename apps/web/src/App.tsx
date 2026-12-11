import { useCallback, useEffect, useRef, useState } from "react";
import {
  createIdentity,
  fingerprintFromJwk,
  isKemPublicKey,
  publicKeyId,
  upgradeIdentity,
} from "@tetractoe/crypto";
import {
  createGame,
  createRestriction,
  ensureSession,
  getGame,
  getGames,
  isRelayUnavailable,
  matchBlockedMessage,
  type GameMeta,
} from "./api";
import {
  inviteProof,
  parseInviteFromLocation,
  verifyInvite,
  type Invite,
  type VerifiedInvite,
} from "./invite";
import {
  clearLegacyDeletedGames,
  clearLegacyDismissedUnreadableGames,
  loadCachedGame,
  loadCachedGames,
  loadContacts,
  loadIdentity,
  loadRemovedContacts,
  migrateLegacyContacts,
  requestPersistentStorage,
  saveCachedGames,
  saveContacts,
  saveIdentity,
  saveRemovedContacts,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "./storage";
import { pairTokenMatches } from "./contactRecovery";
import { parsePlayerCode, savePlayerCodeToPasswordManager } from "./playerCode";
import { backupFileName, createBackupPayload, parseBackup } from "./backup";
import { applyContactShare, readContactShareFile } from "./contactShare";
import {
  createGameKeyShare,
  loadPeerProfile,
  peerPubkeyFor,
  publishProfile,
} from "./game";
import { realtime } from "./realtime";
import { restoreClosedGames } from "./restoreGames";
import { mergeHistory } from "./history";
import { generateDisplayName } from "./displayNames";
import { recordGames } from "./stats";
import { GearIcon } from "./components/ActionIcons";
import { HomeScreen } from "./components/HomeScreen";
import { BlockedPlayersScreen } from "./components/BlockedPlayersScreen";
import { ContactScreen } from "./components/ContactScreen";
import { AutomaGameScreen } from "./components/AutomaGameScreen";
import { LocalGameScreen } from "./components/LocalGameScreen";
import { RemoteGameScreen } from "./components/RemoteGameScreen";
import { JoinScreen } from "./components/JoinScreen";
import { OnboardingScreen } from "./components/OnboardingScreen";
import { RulesOverviewScreen } from "./components/RulesOverviewScreen";
import { StatsScreen } from "./components/StatsScreen";
import { TutorialScreen } from "./components/TutorialScreen";
import { SettingsScreen } from "./components/SettingsScreen";
import { ScreenStatus } from "./components/ScreenStatus";
import type { DisplaySettings, Theme, ViewMode } from "./types";

type Screen =
  | { type: "home" }
  | { type: "practice" }
  | { type: "automa" }
  | { type: "rules" }
  | { type: "stats" }
  | { type: "blocked" }
  | { type: "tutorial" }
  | { type: "settings" }
  | { type: "contact"; contact: Contact }
  | { type: "game"; gameId: string; peerName: string }
  | { type: "join"; invite: VerifiedInvite; raw: Invite };

interface OverlayHistoryState {
  tetractoeScreen: "overlay";
  depth: number;
}

const HISTORY_HOME = { tetractoeScreen: "home" } as const;
const MAX_OVERLAY_DEPTH = 3;

function isOverlayHistory(state: unknown): boolean {
  return Boolean(
    state &&
      typeof state === "object" &&
      (state as { tetractoeScreen?: unknown }).tetractoeScreen === "overlay",
  );
}

function overlayHistory(depth: number): OverlayHistoryState {
  return {
    tetractoeScreen: "overlay",
    depth: Math.min(MAX_OVERLAY_DEPTH, Math.max(1, Math.floor(depth))),
  };
}

function overlayDepth(state: unknown): number {
  if (!isOverlayHistory(state)) {
    return 0;
  }
  const depth = (state as { depth?: unknown }).depth;
  if (typeof depth === "number" && Number.isFinite(depth)) {
    return Math.min(MAX_OVERLAY_DEPTH, Math.max(1, Math.floor(depth)));
  }
  // History entries created by older builds have no depth and behave like the
  // single normal sub-screen slot.
  return 1;
}

const SETTINGS_KEY = "tetractoe-settings";
const MIN_UI_SCALE = 0.25;
const MAX_UI_SCALE = 3;

function normalizeScale(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 1;
  }

  return Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, value));
}

function normalizeTheme(value: unknown): Theme {
  // "contrast" was the name of the dark high-contrast theme before the light variant existed.
  if (value === "contrast") {
    return "contrast-dark";
  }

  return value === "light" ||
    value === "dark" ||
    value === "sanctuary" ||
    value === "contrast-dark" ||
    value === "contrast-light"
    ? value
    : "sanctuary";
}

function loadSettings(): DisplaySettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DisplaySettings>;
      return {
        uiScale: normalizeScale(parsed.uiScale),
        theme: normalizeTheme(parsed.theme),
        viewMode: parsed.viewMode === "3d" ? "3d" : "top-down",
        showLabels: Boolean(parsed.showLabels),
      };
    }
  } catch {
    // Fall through to defaults.
  }

  const prefersContrast = window.matchMedia("(prefers-contrast: more)").matches;
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  return {
    uiScale: 1,
    theme: prefersContrast ? (prefersDark ? "contrast-dark" : "contrast-light") : "sanctuary",
    viewMode: "top-down",
    showLabels: false,
  };
}

interface LocationRoute {
  invite: Invite | null;
  gameId: string | null;
  screen:
    | "practice"
    | "automa"
    | "rules"
    | "stats"
    | "blocked"
    | "tutorial"
    | "settings"
    | "contact"
    | null;
  contactPeer: string | null;
}

function readLocationRoute(): LocationRoute {
  const params = new URLSearchParams(window.location.search);
  const screenValue = params.get("screen");
  const screen =
    screenValue === "practice" ||
    screenValue === "automa" ||
    screenValue === "rules" ||
    screenValue === "stats" ||
    screenValue === "blocked" ||
    screenValue === "tutorial" ||
    screenValue === "settings" ||
    screenValue === "contact"
      ? screenValue
      : null;
  return {
    invite: parseInviteFromLocation(),
    gameId: params.get("game"),
    screen,
    contactPeer: screen === "contact" ? params.get("peer") : null,
  };
}

function baseUrl(): string {
  const url = new URL(window.location.href);
  url.search = "";
  return url.toString();
}

function urlForScreen(screen: Screen): string {
  const url = new URL(baseUrl());
  switch (screen.type) {
    case "practice":
    case "automa":
    case "rules":
    case "stats":
    case "blocked":
    case "tutorial":
    case "settings":
      url.searchParams.set("screen", screen.type);
      break;
    case "game":
      url.searchParams.set("game", screen.gameId);
      break;
    case "join":
      url.searchParams.set("join", JSON.stringify(screen.raw));
      break;
    case "contact":
      url.searchParams.set("screen", "contact");
      url.searchParams.set("peer", screen.contact.pubkey);
      break;
    case "home":
      break;
  }
  return url.toString();
}

function resetHomeHistory(): void {
  window.history.replaceState(HISTORY_HOME, "", baseUrl());
}

interface RestoreOutcome {
  identity: StoredIdentity;
  contacts: Contact[] | undefined;
  importedGames: number;
}

async function restoreIdentityFromBackup(input: string): Promise<RestoreOutcome> {
  const parsed = parseBackup(input);

  const id = publicKeyId(parsed.publicJwk);
  if (parsed.publicKeyId && parsed.publicKeyId !== id) {
    throw new Error("This backup is not valid.");
  }

  const restored = await upgradeIdentity<StoredIdentity>({
    publicKeyId: id,
    publicJwk: parsed.publicJwk,
    privateJwk: parsed.privateJwk,
    fingerprint: await fingerprintFromJwk(parsed.publicJwk),
    displayName: parsed.displayName,
    createdAt: parsed.createdAt ?? new Date().toISOString(),
    v: parsed.v,
    sigSuite: parsed.sigSuite,
    kemSuites: parsed.kemSuites,
    kem: parsed.kem,
  });

  await saveIdentity(restored);

  if (parsed.contacts !== undefined) {
    await saveContacts(restored.publicKeyId, parsed.contacts);
  }

  let importedGames = 0;
  if (parsed.games.length > 0) {
    const existing = await loadCachedGames(restored.publicKeyId);
    const byId = new Map<string, CachedGame>(existing.map((game) => [game.meta.id, game]));
    for (const game of parsed.games) {
      const local = byId.get(game.meta.id);
      const history = mergeHistory(local?.history, game.history, game.state);
      if (!local || game.state.seq >= local.state.seq) {
        const historyChanged = history !== undefined && history !== local?.history;
        if (!local || game.state.seq > local.state.seq || historyChanged) {
          byId.set(game.meta.id, history ? { ...game, history } : game);
          importedGames += 1;
        }
      }
    }
    const restoredGames = [...byId.values()];
    await saveCachedGames(restored.publicKeyId, restoredGames);
    try {
      await recordGames(restored.publicKeyId, statsInputsForGames(restoredGames));
    } catch {
      // Statistics are best-effort; the restored games are still usable.
    }
  }

  return { identity: restored, contacts: parsed.contacts, importedGames };
}

async function publishGameProfile(
  game: GameMeta,
  identity: StoredIdentity,
  peerPubkey: string,
): Promise<void> {
  await publishProfile(game, identity, peerPubkey);
}

/**
 * Finds the peer's advertised ML-KEM key from a known contact or, for older
 * contacts, from a recent profile. Profiles are signed and encrypted, so the
 * key is authenticated the same way as the display name.
 */
async function peerKemFor(
  identity: StoredIdentity,
  peerPubkey: string,
  knownKem?: string | null,
): Promise<string | null> {
  if (isKemPublicKey(knownKem)) {
    return knownKem;
  }

  let cached: CachedGame[];
  try {
    cached = await loadCachedGames(identity.publicKeyId);
  } catch {
    return null;
  }

  const recent = cached
    .filter((game) => game.peer === peerPubkey)
    .sort((a, b) => b.meta.updatedAt.localeCompare(a.meta.updatedAt))
    .slice(0, 3);

  for (const game of recent) {
    try {
      const detail = await getGame(game.meta.id);
      const profile = await loadPeerProfile(detail, identity, peerPubkey);
      if (isKemPublicKey(profile.kem)) {
        return profile.kem;
      }
    } catch {
      // Try the next representative game.
    }
  }
  return null;
}

function statsInputsForGames(games: CachedGame[]) {
  return games.map((game) => ({
    gameId: game.meta.id,
    peer: game.peer,
    myIndex: game.myIndex,
    state: game.state,
    ...(game.history ? { history: game.history } : {}),
    savedAt: game.meta.updatedAt,
  }));
}

export default function App() {
  const [identity, setIdentity] = useState<StoredIdentity | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [screen, setScreen] = useState<Screen>({ type: "home" });
  const [offline, setOffline] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<DisplaySettings>(loadSettings);
  const [backupFileInputKey, setBackupFileInputKey] = useState(0);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [playerCodeStatus, setPlayerCodeStatus] = useState<string | null>(null);
  const [contactShareFileInputKey, setContactShareFileInputKey] = useState(0);
  const [contactShareStatus, setContactShareStatus] = useState<string | null>(null);
  const [gamesVersion, setGamesVersion] = useState(0);
  const [restoringGames, setRestoringGames] = useState(false);
  const [restoreGamesStatus, setRestoreGamesStatus] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [nameStatus, setNameStatus] = useState<{ message: string; error: boolean } | null>(null);
  const [onboarding, setOnboarding] = useState(false);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const connectionAttemptRef = useRef(0);
  const pendingNavigationRef = useRef<Screen | null>(null);

  useEffect(() => {
    document.documentElement.style.setProperty("--ui-scale", String(settings.uiScale));
    document.documentElement.dataset.theme = settings.theme;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  const setViewMode = useCallback((viewMode: ViewMode) => {
    setSettings((current) => ({ ...current, viewMode }));
  }, []);

  const navigate = useCallback(
    (next: Screen, options: { stack?: boolean; replaceStack?: boolean } = {}) => {
      // The normal sub-screen slot sits directly above the main menu. Moving
      // between sibling screens replaces that slot so Back never has to walk
      // through them. Contact details are an allowed parent for games, and
      // Settings can stack above whatever screen it was opened from. Back then
      // returns to that exact screen.
      const url = urlForScreen(next);
      if (isOverlayHistory(window.history.state)) {
        const depth = overlayDepth(window.history.state);

        // Notification and invite routes must collapse a contact-detail stack
        // back to the normal one-screen slot. There is no history "delete", so
        // step back to the lower overlay entry and replace it once popstate
        // returns; the previous menu entry remains underneath.
        if (options.replaceStack && depth > 1) {
          pendingNavigationRef.current = next;
          window.history.go(-(depth - 1));
          return;
        }

        if (options.stack && depth < MAX_OVERLAY_DEPTH) {
          window.history.pushState(overlayHistory(depth + 1), "", url);
        } else {
          window.history.replaceState(overlayHistory(depth), "", url);
        }
      } else {
        window.history.pushState(overlayHistory(1), "", url);
      }
      setScreen(next);
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    },
    [],
  );

  const goBack = useCallback(() => {
    // Walk one history level back. From a sub-screen this lands on the menu or
    // on a contact detail screen; from the menu it leaves the app.
    window.history.back();
  }, []);

  const routeFromLocation = useCallback(async (owner: string) => {
    const route = readLocationRoute();

    if (route.invite) {
      try {
        const verified = await verifyInvite(route.invite);
        if (!isOverlayHistory(window.history.state)) {
          resetHomeHistory();
        }
        navigate(
          { type: "join", invite: verified, raw: route.invite },
          { replaceStack: true },
        );
      } catch (caught) {
        setJoinError(caught instanceof Error ? caught.message : "Invalid invite link.");
        resetHomeHistory();
        setScreen({ type: "home" });
      }
      return;
    }

    if (route.gameId) {
      let peerName = "your opponent";
      try {
        const cached = await loadCachedGame(owner, route.gameId);
        if (cached?.peerName) {
          peerName = cached.peerName;
        }
      } catch {
        // The game screen will resolve the name from the relay profile.
      }
      if (!isOverlayHistory(window.history.state)) {
        resetHomeHistory();
      }
      navigate({ type: "game", gameId: route.gameId, peerName });
      return;
    }

    if (route.screen === "contact") {
      const storedContacts = await loadContacts(owner);
      const contact = route.contactPeer
        ? storedContacts.find((item) => item.pubkey === route.contactPeer)
        : undefined;
      if (contact) {
        if (!isOverlayHistory(window.history.state)) {
          resetHomeHistory();
        }
        navigate({ type: "contact", contact });
      } else {
        resetHomeHistory();
        setScreen({ type: "home" });
      }
      return;
    }

    if (route.screen) {
      if (!isOverlayHistory(window.history.state)) {
        resetHomeHistory();
      }
      navigate({ type: route.screen });
      return;
    }

    resetHomeHistory();
    setScreen({ type: "home" });
  }, [navigate]);

  useEffect(() => {
    function handlePopState() {
      const pending = pendingNavigationRef.current;
      if (pending) {
        // A notification/invite navigation collapsed a stacked contact screen.
        // Replace the lower overlay entry with the requested screen.
        pendingNavigationRef.current = null;
        navigate(pending);
      } else {
        // The URL is the source of truth otherwise. Back from a sub-screen
        // lands on the previous screen; Back from the menu leaves the app.
        void routeFromLocation(identity?.publicKeyId ?? "");
      }
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [identity?.publicKeyId, navigate, routeFromLocation]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) {
      return;
    }

    function handleServiceWorkerMessage(event: MessageEvent) {
      const data = event.data as
        | { type?: unknown; url?: unknown; gameId?: unknown; peerName?: unknown }
        | null;
      if (!data || data.type !== "tetractoe:navigate") {
        return;
      }

      let gameId = typeof data.gameId === "string" ? data.gameId : null;
      if (!gameId && typeof data.url === "string") {
        try {
          gameId = new URL(data.url, window.location.origin).searchParams.get("game");
        } catch {
          gameId = null;
        }
      }
      if (!gameId) {
        return;
      }

      const peerName =
        typeof data.peerName === "string" && data.peerName.trim()
          ? data.peerName.trim()
          : "your opponent";
      navigate({ type: "game", gameId, peerName }, { replaceStack: true });
    }

    navigator.serviceWorker.addEventListener("message", handleServiceWorkerMessage);
    return () => {
      navigator.serviceWorker.removeEventListener("message", handleServiceWorkerMessage);
    };
  }, [navigate]);

  useEffect(() => {
    let cancelled = false;

    async function boot() {
      try {
        // Old builds marked deleted games in a local list. Server-side deletion
        // replaces that; discard the legacy markers so they cannot hide the
        // wrong games again.
        await clearLegacyDeletedGames();
        // Old builds also allowed unreadable-game prompts to be dismissed
        // indefinitely. Dismissals now last only until the app reopens.
        await clearLegacyDismissedUnreadableGames();
        const loaded = await loadIdentity();
        if (!loaded) {
          const created = await createIdentity();
          const name = generateDisplayName();
          const pendingIdentity: StoredIdentity = {
            ...created,
            displayName: name,
            createdAt: new Date().toISOString(),
          };

          if (cancelled) {
            return;
          }

          setIdentity(pendingIdentity);
          setOnboarding(true);
          return;
        }

        if (cancelled) {
          return;
        }

        // Existing identities gain the v2 metadata and an ML-KEM keypair in
        // place; the signing key and public key string stay unchanged.
        const stored = await upgradeIdentity(loaded);
        if (stored !== loaded) {
          await saveIdentity(stored);
        }

        setIdentity(stored);
        await migrateLegacyContacts(stored.publicKeyId);
        setContacts(await loadContacts(stored.publicKeyId));

        try {
          await ensureSession(stored);
        } catch {
          setOffline(true);
        } finally {
          setSessionReady(true);
        }

        if (cancelled) {
          return;
        }

        await routeFromLocation(stored.publicKeyId);
      } catch (caught) {
        setBootError(caught instanceof Error ? caught.message : "Could not start the app.");
      }
    }

    void boot();
    return () => {
      cancelled = true;
    };
  }, [routeFromLocation]);

  useEffect(() => {
    if (identity) {
      setNameDraft(identity.displayName);
    }
  }, [identity]);

  const finishSetup = useCallback(
    async (updated: StoredIdentity, nextContacts?: Contact[]) => {
      setSetupBusy(true);
      setSetupError(null);

      try {
        const upgraded = await upgradeIdentity(updated);
        await saveIdentity(upgraded);
        setIdentity(upgraded);
        setContacts(
          nextContacts !== undefined
            ? nextContacts
            : await loadContacts(upgraded.publicKeyId),
        );
        setSessionReady(false);

        try {
          await ensureSession(upgraded);
          setOffline(false);
        } catch {
          setOffline(true);
        } finally {
          setSessionReady(true);
        }

        await requestPersistentStorage();

        // Explicit invites, games, and deep links take precedence. A normal
        // first launch lands on the rules overview so the tutorial offer is
        // immediately available.
        const route = readLocationRoute();
        if (route.invite || route.gameId || route.screen) {
          await routeFromLocation(upgraded.publicKeyId);
        } else {
          resetHomeHistory();
          navigate({ type: "rules" });
        }

        setOnboarding(false);
      } catch (caught) {
        setSetupError(caught instanceof Error ? caught.message : "Could not save your player.");
      } finally {
        setSetupBusy(false);
      }
    },
    [navigate, routeFromLocation],
  );

  async function chooseDisplayName(name: string) {
    if (!identity || setupBusy) {
      return;
    }

    const trimmed = name.trim();
    if (!trimmed) {
      setSetupError("Display name cannot be empty.");
      return;
    }

    const updated = { ...identity, displayName: trimmed };
    // Ask the password manager while this click still counts as a user gesture.
    // The helper never awaits the relay and falls back silently on browsers
    // without PasswordCredential support.
    void savePlayerCodeToPasswordManager(updated);
    await finishSetup(updated);
  }

  async function importOnboardingIdentity(text: string) {
    if (!text.trim() || setupBusy) {
      return;
    }

    setSetupBusy(true);
    setSetupError(null);

    try {
      const result = await restoreIdentityFromBackup(text);
      await finishSetup(result.identity, result.contacts);
    } catch (caught) {
      setSetupError(caught instanceof Error ? caught.message : "Could not import the player.");
      setSetupBusy(false);
    }
  }

  async function importOnboardingPlayerCode(text: string) {
    if (!text.trim() || setupBusy) {
      return;
    }

    setSetupBusy(true);
    setSetupError(null);

    try {
      const restored = await parsePlayerCode(text);
      await finishSetup(restored);
    } catch (caught) {
      setSetupError(caught instanceof Error ? caught.message : "Could not restore the player.");
      setSetupBusy(false);
    }
  }

  async function restoreFromPlayerCode(text: string) {
    if (!text.trim()) {
      setPlayerCodeStatus("Paste a player code first.");
      return;
    }

    if (
      !window.confirm(
        "Are you sure? Restoring this player code will replace your current player. The current player's contacts and games stay on this device and are only visible if you restore that player again.",
      )
    ) {
      return;
    }

    setPlayerCodeStatus(null);
    try {
      const restored = await parsePlayerCode(text);
      const restoredContacts = await loadContacts(restored.publicKeyId);
      await saveIdentity(restored);
      // Set the contact book before the identity so the previous player's
      // contacts are never rendered for the restored player.
      setContacts(restoredContacts);
      setIdentity(restored);
      setSessionReady(false);
      try {
        await ensureSession(restored);
        setOffline(false);
      } catch {
        setOffline(true);
      }
      setSessionReady(true);
      setPlayerCodeStatus("Player restored. Contacts will return as games load.");
    } catch (caught) {
      setPlayerCodeStatus(
        caught instanceof Error ? caught.message : "Could not restore the player.",
      );
    }
  }

  const updateContacts = useCallback(
    async (owner: string, next: Contact[]) => {
      await saveContacts(owner, next);
      setContacts((current) => (owner === identity?.publicKeyId ? next : current));
    },
    [identity?.publicKeyId],
  );

  function startEditingName() {
    if (!identity) {
      return;
    }
    setNameDraft(identity.displayName);
    setNameStatus(null);
    setEditingName(true);
  }

  function cancelEditingName() {
    if (!identity) {
      return;
    }
    setNameDraft(identity.displayName);
    setNameStatus(null);
    setEditingName(false);
  }

  async function publishDisplayName(updated: StoredIdentity): Promise<boolean> {
    try {
      const games = await getGames();
      const participantGames = games.filter(
        (game) =>
          game.playerA === updated.publicKeyId || game.playerB === updated.publicKeyId,
      );
      const results = await Promise.allSettled(
        participantGames.map(async (game) => {
          const peerPubkey = peerPubkeyFor(game, updated.publicKeyId);
          await publishGameProfile(game, updated, peerPubkey);
        }),
      );
      return results.every((result) => result.status === "fulfilled");
    } catch {
      return false;
    }
  }

  async function saveDisplayName() {
    if (!identity) {
      return;
    }
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameStatus({ message: "Display name cannot be empty.", error: true });
      return;
    }
    const updated: StoredIdentity = { ...identity, displayName: trimmed };
    await saveIdentity(updated);
    setIdentity(updated);
    setEditingName(false);
    const published = await publishDisplayName(updated);
    setNameStatus(
      published
        ? { message: "Display name saved.", error: false }
        : {
            message: "Display name saved. Some games could not be updated.",
            error: false,
          },
    );
  }

  const markRelayUnavailable = useCallback(() => {
    setOffline(true);
  }, []);

  const retryConnection = useCallback(async () => {
    if (!identity) {
      return;
    }

    const attempt = ++connectionAttemptRef.current;
    try {
      await ensureSession(identity);
      if (attempt !== connectionAttemptRef.current) {
        return;
      }
      setOffline(false);
      setSessionReady(true);
      setActionError(null);
    } catch {
      if (attempt === connectionAttemptRef.current) {
        setOffline(true);
      }
    }
  }, [identity]);

  useEffect(() => {
    if (!offline || !identity) {
      return;
    }

    const timer = window.setInterval(() => {
      void retryConnection();
    }, 15000);

    return () => window.clearInterval(timer);
  }, [identity, offline, retryConnection]);

  useEffect(() => {
    if (!offline) {
      return;
    }

    const handleOnline = () => {
      void retryConnection();
    };

    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [offline, retryConnection]);

  // The stream is optional: hold it while the session is usable, and drop it
  // when the app goes offline or the identity changes. Screens fall back to
  // polling whenever it is disconnected.
  useEffect(() => {
    if (identity && sessionReady && !offline) {
      realtime.start();
    } else {
      realtime.stop();
    }
    return () => realtime.stop();
  }, [identity?.publicKeyId, offline, sessionReady]);

  const createGameWith = useCallback(
    async (contact: Contact, stack = false) => {
      if (!identity) {
        return;
      }

      setBusy(true);
      setActionError(null);
      try {
        let pairToken =
          contact.pairToken &&
          pairTokenMatches(contact.pairToken, identity.publicKeyId, contact.pubkey)
            ? contact.pairToken
            : null;
        if (!pairToken) {
          const cached = await loadCachedGames(identity.publicKeyId);
          const candidate =
            cached
              .filter((game) => game.peer === contact.pubkey && game.meta.pairToken)
              .sort((a, b) => b.meta.updatedAt.localeCompare(a.meta.updatedAt))[0]
              ?.meta.pairToken ?? null;
          pairToken =
            candidate &&
            pairTokenMatches(candidate, identity.publicKeyId, contact.pubkey)
              ? candidate
              : null;
        }
        const peerKem = await peerKemFor(identity, contact.pubkey, contact.kem);
        const keyShare = await createGameKeyShare(identity, peerKem);
        const game = await createGame(contact.pubkey, {
          pairToken,
          ...(keyShare ? { keyShare } : {}),
        });
        if (peerKem && contact.kem !== peerKem) {
          await updateContacts(
            identity.publicKeyId,
            contacts.map((item) =>
              item.pubkey === contact.pubkey ? { ...item, kem: peerKem } : item,
            ),
          );
        }
        try {
          await publishGameProfile(game, identity, contact.pubkey);
        } catch {
          // Profile publication is best-effort; the game is still playable.
        }
        navigate({ type: "game", gameId: game.id, peerName: contact.name }, { stack });
      } catch (caught) {
        if (isRelayUnavailable(caught)) {
          markRelayUnavailable();
        }
        setActionError(
          matchBlockedMessage(caught) ??
            (caught instanceof Error ? caught.message : "Could not create a game."),
        );
      } finally {
        setBusy(false);
      }
    },
    [contacts, identity, markRelayUnavailable, navigate, updateContacts],
  );

  const createRematch = useCallback(async (peerPubkey: string, peerName: string, gameId: string) => {
    if (!identity) {
      return;
    }

    setBusy(true);
    setActionError(null);
    try {
      const game = await getGame(gameId);
      try {
        await publishGameProfile(game.game, identity, peerPubkey);
      } catch {
        // Profile publication is best-effort; the game is still playable.
      }
      navigate({ type: "game", gameId, peerName });
    } catch (caught) {
      if (isRelayUnavailable(caught)) {
        markRelayUnavailable();
      }
      setActionError(caught instanceof Error ? caught.message : "Could not open the rematch.");
    } finally {
      setBusy(false);
    }
  }, [identity, markRelayUnavailable, navigate]);

  const blockContact = useCallback(
    async (contact: Contact) => {
      setActionError(null);
      try {
        await createRestriction(contact.pubkey, null);
      } catch (caught) {
        if (isRelayUnavailable(caught)) {
          markRelayUnavailable();
          throw new Error("You're offline. Try again when connected.");
        }
        throw caught instanceof Error ? caught : new Error("Could not block this player.");
      }
    },
    [markRelayUnavailable],
  );

  const deleteContact = useCallback(
    async (contact: Contact) => {
      if (!identity) {
        return;
      }

      await updateContacts(
        identity.publicKeyId,
        contacts.filter((item) => item.pubkey !== contact.pubkey),
      );

      // Remember the removal so the game refresh does not re-add this contact
      // just because old games with them still exist. A game created after this
      // timestamp re-adds them.
      try {
        const removed = await loadRemovedContacts(identity.publicKeyId);
        if (!removed.some((entry) => entry.pubkey === contact.pubkey)) {
          await saveRemovedContacts(identity.publicKeyId, [
            ...removed,
            { pubkey: contact.pubkey, removedAt: new Date().toISOString() },
          ]);
        }
      } catch {
        // Contact removal already succeeded; the refresh guard is best-effort.
      }
    },
    [contacts, identity, updateContacts],
  );

  async function exportBackup() {
    if (!identity) {
      return;
    }

    try {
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

      setBackupStatus(`Backup downloaded as ${name}. Keep it somewhere safe.`);
    } catch (caught) {
      setBackupStatus(caught instanceof Error ? caught.message : "Could not generate the backup.");
    }
  }

  async function selectBackupFile(file: File | undefined) {
    if (!file) {
      return;
    }

    let text: string;
    try {
      text = await file.text();
    } catch {
      setBackupStatus("Could not read the backup file.");
      return;
    }

    setBackupStatus(null);

    if (
      !window.confirm(
        "Are you sure? Restoring this backup will overwrite your existing player identity. Games for the current player will not be accessible.",
      )
    ) {
      setBackupFileInputKey((key) => key + 1);
      return;
    }

    try {
      const result = await restoreIdentityFromBackup(text);

      const restoredContacts =
        result.contacts ?? (await loadContacts(result.identity.publicKeyId));
      setContacts(restoredContacts);
      setIdentity(result.identity);
      setSessionReady(false);
      try {
        await ensureSession(result.identity);
        setOffline(false);
      } catch {
        setOffline(true);
      }
      setSessionReady(true);
      setBackupStatus(
        result.importedGames > 0
          ? `Backup restored. Imported ${result.importedGames} saved game${result.importedGames === 1 ? "" : "s"}.`
          : "Backup restored.",
      );
    } catch (caught) {
      setBackupStatus(caught instanceof Error ? caught.message : "Could not restore the backup.");
    } finally {
      setBackupFileInputKey((key) => key + 1);
    }
  }

  async function selectContactShareFile(file: File | undefined) {
    if (!file || !identity) {
      return;
    }

    let text: string;
    try {
      text = await file.text();
    } catch {
      setContactShareStatus("Could not read the game history file.");
      return;
    }

    setContactShareStatus(null);
    try {
      const { payload } = await readContactShareFile(text, identity);
      const applied = await applyContactShare(payload, identity);
      setContacts(applied.contacts);
      setGamesVersion((version) => version + 1);

      const importedGames = applied.importedGames > 0
        ? `Imported ${applied.importedGames} game${applied.importedGames === 1 ? "" : "s"}.`
        : "No newer games to import.";
      const importedStats = applied.importedStats > 0
        ? ` Updated statistics for ${applied.importedStats} game${applied.importedStats === 1 ? "" : "s"}.`
        : "";
      setContactShareStatus(
        `${importedGames}${importedStats} From ${applied.sender.displayName}.`,
      );
    } catch (caught) {
      setContactShareStatus(
        caught instanceof Error ? caught.message : "Could not import the game history.",
      );
    } finally {
      setContactShareFileInputKey((key) => key + 1);
    }
  }

  async function restoreDeletedGames() {
    if (!identity) {
      return;
    }

    setRestoringGames(true);
    setRestoreGamesStatus(null);
    try {
      const { restored, skipped } = await restoreClosedGames(identity, contacts);
      setGamesVersion((version) => version + 1);
      if (restored > 0) {
        setRestoreGamesStatus(
          `Restored ${restored} closed game${restored === 1 ? "" : "s"}.${
            skipped > 0 ? ` ${skipped} could not be opened.` : ""
          }`,
        );
      } else if (skipped > 0) {
        setRestoreGamesStatus(`${skipped} closed game${skipped === 1 ? "" : "s"} could not be opened.`);
      } else {
        setRestoreGamesStatus("No closed games to restore.");
      }
    } catch (caught) {
      setRestoreGamesStatus(
        caught instanceof Error ? caught.message : "Could not restore deleted games.",
      );
    } finally {
      setRestoringGames(false);
    }
  }

  async function acceptInvite() {
    if (!identity || screen.type !== "join") {
      return;
    }

    setBusy(true);
    setJoinError(null);
    try {
      const peerKem = screen.invite.kem ?? null;
      const keyShare = await createGameKeyShare(identity, peerKem);
      const game = await createGame(screen.invite.pk, {
        inviteProof: inviteProof(screen.raw),
        ...(keyShare ? { keyShare } : {}),
      });
      try {
        await publishGameProfile(game, identity, screen.invite.pk);
      } catch {
        // Profile publication is best-effort; the game is still playable.
      }
      const contact: Contact = {
        pubkey: screen.invite.pk,
        name: screen.invite.name,
        fingerprint: screen.invite.fingerprint,
        ...(peerKem ? { kem: peerKem } : {}),
        ...(game.pairToken ? { pairToken: game.pairToken } : {}),
      };
      await updateContacts(identity.publicKeyId, [
        ...contacts.filter((item) => item.pubkey !== contact.pubkey),
        contact,
      ]);
      try {
        const removed = await loadRemovedContacts(identity.publicKeyId);
        if (removed.some((entry) => entry.pubkey === contact.pubkey)) {
          await saveRemovedContacts(
            identity.publicKeyId,
            removed.filter((entry) => entry.pubkey !== contact.pubkey),
          );
        }
      } catch {
        // The contact is already back in the contact book.
      }
      navigate({ type: "game", gameId: game.id, peerName: contact.name });
    } catch (caught) {
      if (isRelayUnavailable(caught)) {
        markRelayUnavailable();
      }
      setJoinError(
        matchBlockedMessage(caught) ??
          (caught instanceof Error ? caught.message : "Could not accept the invite."),
      );
    } finally {
      setBusy(false);
    }
  }

  if (bootError) {
    return (
      <main className="app">
        <h1>Tetractoe</h1>
        <p className="alert" role="alert">
          {bootError}
        </p>
        <p>Try reloading the page. If the problem continues, try a different browser.</p>
      </main>
    );
  }

  if (!identity) {
    return (
      <div className="app">
        <header className="app-header">
          <h1>Tetractoe</h1>
        </header>
        <main id="main-content" tabIndex={-1}>
          <ScreenStatus indicator="spinner" text="Setting up…" />
        </main>
      </div>
    );
  }

  if (onboarding) {
    return (
      <div className="app">
        <main id="main-content" tabIndex={-1}>
          <OnboardingScreen
            initialName={identity.displayName}
            identity={identity}
            settings={settings}
            onSettingsChange={setSettings}
            busy={setupBusy}
            error={setupError}
            onSubmitName={(name) => void chooseDisplayName(name)}
            onImportBackup={(text) => void importOnboardingIdentity(text)}
            onImportPlayerCode={(text) => void importOnboardingPlayerCode(text)}
          />
        </main>
      </div>
    );
  }

  return (
    <div className="app">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <header className="app-header">
        <div className="header-top">
          <h1>Tetractoe</h1>
          {screen.type !== "settings" && (
            <button
              type="button"
              className="secondary button-with-icon"
              onClick={() => navigate({ type: "settings" }, { stack: true })}
            >
              <GearIcon className="button-icon" />
              Settings
            </button>
          )}
        </div>
        <div className="identity">
          <span>You:</span>
          {editingName ? (
            <form
              className="name-editor"
              onSubmit={(event) => {
                event.preventDefault();
                void saveDisplayName();
              }}
            >
              <label className="sr-only" htmlFor="display-name">
                Display name
              </label>
              <input
                id="display-name"
                type="text"
                value={nameDraft}
                maxLength={60}
                autoFocus
                onChange={(event) => setNameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    cancelEditingName();
                  }
                }}
              />
              <button type="submit">Save</button>
              <button type="button" className="secondary" onClick={cancelEditingName}>
                Cancel
              </button>
            </form>
          ) : (
            <span className="identity-name">
              <strong>{identity.displayName}</strong>
              <button
                type="button"
                className="icon-button"
                aria-label="Edit display name"
                title="Edit display name"
                onClick={startEditingName}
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
                    d="M3 17.25V21h3.75L17.81 8.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"
                  />
                </svg>
              </button>
            </span>
          )}
        </div>
        {nameStatus && (
          <p
            className={nameStatus.error ? "alert" : "muted"}
            role={nameStatus.error ? "alert" : "status"}
            aria-live="polite"
          >
            {nameStatus.message}
          </p>
        )}
      </header>

      <main id="main-content" tabIndex={-1}>
        {actionError && (
          <p className="alert" role="alert">
            {actionError}
          </p>
        )}

        {screen.type === "home" && (
          <HomeScreen
            identity={identity}
            contacts={contacts}
            offline={offline}
            relayReady={sessionReady && !offline}
            gamesVersion={gamesVersion}
            onContactsChange={(owner, next) => void updateContacts(owner, next)}
            onOpenContact={(contact) => navigate({ type: "contact", contact })}
            onOpenGame={(gameId, peerName) => navigate({ type: "game", gameId, peerName })}
            onRematch={(peerPubkey, peerName, rematchGameId) =>
              void createRematch(peerPubkey, peerName, rematchGameId)
            }
            onCreateGame={(contact) => void createGameWith(contact)}
            onPractice={() => navigate({ type: "practice" })}
            onPracticeAutoma={() => navigate({ type: "automa" })}
            onRulesOverview={() => navigate({ type: "rules" })}
            onStats={() => navigate({ type: "stats" })}
            onTutorial={() => navigate({ type: "tutorial" })}
            onRetryConnection={() => void retryConnection()}
            onRelayUnavailable={markRelayUnavailable}
          />
        )}

      {screen.type === "contact" && (
        <ContactScreen
          key={screen.contact.pubkey}
          identity={identity}
          contact={screen.contact}
          offline={offline}
          relayReady={sessionReady && !offline}
          gamesVersion={gamesVersion}
          onBack={goBack}
          onOpenGame={(gameId, peerName) =>
            navigate({ type: "game", gameId, peerName }, { stack: true })
          }
          onCreateGame={(contact) => void createGameWith(contact, true)}
          onBlock={blockContact}
          onDelete={deleteContact}
          onRelayUnavailable={markRelayUnavailable}
        />
      )}

      {screen.type === "practice" && (
        <LocalGameScreen
          viewMode={settings.viewMode}
          onViewModeChange={setViewMode}
          theme={settings.theme}
          showLabels={settings.showLabels}
          onBack={goBack}
        />
      )}

      {screen.type === "automa" && (
        <AutomaGameScreen
          viewMode={settings.viewMode}
          onViewModeChange={setViewMode}
          theme={settings.theme}
          showLabels={settings.showLabels}
          onBack={goBack}
        />
      )}

      {screen.type === "rules" && (
        <RulesOverviewScreen
          onBack={goBack}
          onTutorial={() => navigate({ type: "tutorial" })}
        />
      )}

      {screen.type === "stats" && (
        <StatsScreen
          identity={identity}
          offline={offline}
          relayReady={sessionReady && !offline}
          onBack={goBack}
          onRelayUnavailable={markRelayUnavailable}
        />
      )}

      {screen.type === "blocked" && (
        <BlockedPlayersScreen
          identity={identity}
          contacts={contacts}
          offline={offline}
          relayReady={sessionReady && !offline}
          onBack={goBack}
          onRelayUnavailable={markRelayUnavailable}
        />
      )}

      {screen.type === "tutorial" && (
        <TutorialScreen
          viewMode={settings.viewMode}
          onViewModeChange={setViewMode}
          theme={settings.theme}
          showLabels={settings.showLabels}
          onBack={goBack}
        />
      )}

      {screen.type === "game" && (
        <RemoteGameScreen
          key={screen.gameId}
          identity={identity}
          contacts={contacts}
          gameId={screen.gameId}
          peerName={screen.peerName}
          offline={offline}
          relayReady={sessionReady && !offline}
          viewMode={settings.viewMode}
          onViewModeChange={setViewMode}
          theme={settings.theme}
          showLabels={settings.showLabels}
          onBack={goBack}
          onOpenGame={(gameId, peerName) =>
            navigate({ type: "game", gameId, peerName })
          }
          onRematch={(peerPubkey, peerName, rematchGameId) =>
            void createRematch(peerPubkey, peerName, rematchGameId)
          }
          onRelayUnavailable={markRelayUnavailable}
        />
      )}

      {screen.type === "join" && (
        <JoinScreen
          invite={screen.invite}
          busy={busy}
          error={joinError}
          onAccept={() => void acceptInvite()}
          onCancel={goBack}
        />
      )}
        {screen.type === "settings" && (
          <SettingsScreen
            settings={settings}
            onSettingsChange={setSettings}
            identity={identity}
            relayReady={sessionReady && !offline}
            onBack={goBack}
            onExportBackup={() => void exportBackup()}
            backupStatus={backupStatus}
            backupFileInputKey={backupFileInputKey}
            onSelectBackupFile={(file) => void selectBackupFile(file)}
            playerCodeStatus={playerCodeStatus}
            onRestorePlayerCode={(text) => void restoreFromPlayerCode(text)}
            contactShareFileInputKey={contactShareFileInputKey}
            contactShareStatus={contactShareStatus}
            onSelectContactShareFile={(file) => void selectContactShareFile(file)}
            onOpenBlockedPlayers={() => navigate({ type: "blocked" })}
            restoringGames={restoringGames}
            restoreGamesStatus={restoreGamesStatus}
            onRestoreDeletedGames={() => void restoreDeletedGames()}
          />
        )}
      </main>
    </div>
  );
}
