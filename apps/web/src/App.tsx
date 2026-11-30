import { useCallback, useEffect, useRef, useState } from "react";
import { createIdentity, fingerprintFromJwk, publicKeyId } from "@tetralattice/crypto";
import {
  createGame,
  ensureSession,
  getGames,
  isRelayUnavailable,
  postProfile,
  type GameMeta,
} from "./api";
import { parseInviteFromLocation, verifyInvite, type Invite, type VerifiedInvite } from "./invite";
import {
  loadCachedGames,
  loadContacts,
  loadIdentity,
  requestPersistentStorage,
  saveCachedGames,
  saveContacts,
  saveIdentity,
  type CachedGame,
  type Contact,
  type StoredIdentity,
} from "./storage";
import { createBackupPayload, parseBackup } from "./backup";
import { createProfileEnvelope, peerPubkeyFor } from "./game";
import { generateDisplayName } from "./displayNames";
import { HomeScreen } from "./components/HomeScreen";
import { LocalGameScreen } from "./components/LocalGameScreen";
import { RemoteGameScreen } from "./components/RemoteGameScreen";
import { JoinScreen } from "./components/JoinScreen";
import { OnboardingScreen } from "./components/OnboardingScreen";
import { NotificationSettings } from "./components/NotificationSettings";
import { Throbber } from "./components/Throbber";
import type { Theme, ViewMode } from "./types";

type Screen =
  | { type: "home" }
  | { type: "practice" }
  | { type: "game"; gameId: string; peerName: string }
  | { type: "join"; invite: VerifiedInvite; raw: Invite };

interface HistoryState {
  tetralatticeScreen?: Screen;
}

function isScreen(value: unknown): value is Screen {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as { type?: unknown };
  if (candidate.type === "home" || candidate.type === "practice") {
    return true;
  }

  if (candidate.type === "game") {
    const game = value as { gameId?: unknown; peerName?: unknown };
    return typeof game.gameId === "string" && typeof game.peerName === "string";
  }

  return false;
}

function screenFromHistory(state: unknown): Screen | null {
  if (!state || typeof state !== "object") {
    return null;
  }

  const candidate = (state as HistoryState).tetralatticeScreen;
  return isScreen(candidate) ? candidate : null;
}

interface Settings {
  uiScale: number;
  theme: Theme;
  viewMode: ViewMode;
  showLabels: boolean;
}

const SETTINGS_KEY = "tetralattice-settings";

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Settings>;
      return {
        uiScale: typeof parsed.uiScale === "number" ? parsed.uiScale : 1,
        theme: parsed.theme === "dark" || parsed.theme === "contrast" ? parsed.theme : "light",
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
    theme: prefersContrast ? "contrast" : prefersDark ? "dark" : "light",
    viewMode: "top-down",
    showLabels: false,
  };
}

function clearJoinParam(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("join");
  window.history.replaceState(window.history.state, "", url);
}

function takeGameParam(): string | null {
  const url = new URL(window.location.href);
  const gameId = url.searchParams.get("game");
  if (!gameId) {
    return null;
  }
  url.searchParams.delete("game");
  window.history.replaceState(window.history.state, "", url);
  return gameId;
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
    throw new Error("Backup public key does not match its identifier.");
  }

  const restored: StoredIdentity = {
    publicKeyId: id,
    publicJwk: parsed.publicJwk,
    privateJwk: parsed.privateJwk,
    fingerprint: await fingerprintFromJwk(parsed.publicJwk),
    displayName: parsed.displayName,
    createdAt: parsed.createdAt ?? new Date().toISOString(),
  };

  await saveIdentity(restored);

  if (parsed.contacts !== undefined) {
    await saveContacts(parsed.contacts);
  }

  let importedGames = 0;
  if (parsed.games.length > 0) {
    const existing = await loadCachedGames(restored.publicKeyId);
    const byId = new Map<string, CachedGame>(existing.map((game) => [game.meta.id, game]));
    for (const game of parsed.games) {
      const local = byId.get(game.meta.id);
      if (!local || game.state.seq > local.state.seq) {
        byId.set(game.meta.id, game);
        importedGames += 1;
      }
    }
    await saveCachedGames(restored.publicKeyId, [...byId.values()]);
  }

  return { identity: restored, contacts: parsed.contacts, importedGames };
}

async function publishGameProfile(
  game: GameMeta,
  identity: StoredIdentity,
  peerPubkey: string,
): Promise<void> {
  const profile = await createProfileEnvelope(game, identity, peerPubkey);
  await postProfile(game.id, profile);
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
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [backupText, setBackupText] = useState<string | null>(null);
  const [backupInput, setBackupInput] = useState("");
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [nameStatus, setNameStatus] = useState<{ message: string; error: boolean } | null>(null);
  const [onboarding, setOnboarding] = useState(false);
  const [generatedName, setGeneratedName] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const connectionAttemptRef = useRef(0);

  useEffect(() => {
    document.documentElement.style.setProperty("--ui-scale", String(settings.uiScale));
    document.documentElement.dataset.theme = settings.theme;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  const navigate = useCallback((next: Screen, replace = false) => {
    const state: HistoryState = { tetralatticeScreen: next };
    if (replace) {
      window.history.replaceState(state, "");
    } else {
      window.history.pushState(state, "");
    }
    setScreen(next);
  }, []);

  const goHome = useCallback(() => {
    if (screenFromHistory(window.history.state)) {
      window.history.back();
    } else {
      setScreen({ type: "home" });
    }
  }, []);

  const routeFromLocation = useCallback(async () => {
    const raw = parseInviteFromLocation();
    if (raw) {
      try {
        const verified = await verifyInvite(raw);
        setScreen({ type: "join", invite: verified, raw });
      } catch (caught) {
        setJoinError(caught instanceof Error ? caught.message : "Invalid invite link.");
        clearJoinParam();
      }
      return;
    }

    const gameId = takeGameParam();
    if (gameId) {
      setScreen({ type: "game", gameId, peerName: "your opponent" });
    }
  }, []);

  useEffect(() => {
    function handlePopState(event: PopStateEvent) {
      setScreen(screenFromHistory(event.state) ?? { type: "home" });
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function boot() {
      try {
        const stored = await loadIdentity();
        if (!stored) {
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
          setGeneratedName(name);
          setOnboarding(true);
          return;
        }

        if (cancelled) {
          return;
        }

        setIdentity(stored);
        setContacts(await loadContacts());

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

        await routeFromLocation();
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
        await saveIdentity(updated);
        setIdentity(updated);
        setContacts(nextContacts !== undefined ? nextContacts : await loadContacts());
        setOnboarding(false);
        setSessionReady(false);

        try {
          await ensureSession(updated);
          setOffline(false);
        } catch {
          setOffline(true);
        } finally {
          setSessionReady(true);
        }

        await requestPersistentStorage();
        await routeFromLocation();
      } catch (caught) {
        setSetupError(caught instanceof Error ? caught.message : "Could not save your identity.");
      } finally {
        setSetupBusy(false);
      }
    },
    [routeFromLocation],
  );

  async function acceptGeneratedName() {
    if (!identity || setupBusy) {
      return;
    }
    await finishSetup({ ...identity, displayName: generatedName });
  }

  async function chooseDisplayName(name: string) {
    if (!identity || setupBusy) {
      return;
    }

    const trimmed = name.trim();
    if (!trimmed) {
      setSetupError("Display name cannot be empty.");
      return;
    }

    await finishSetup({ ...identity, displayName: trimmed });
  }

  function regenerateName() {
    if (setupBusy) {
      return;
    }

    let next = generateDisplayName();
    while (next === generatedName) {
      next = generateDisplayName();
    }
    setGeneratedName(next);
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
      setSetupError(caught instanceof Error ? caught.message : "Could not import the identity.");
      setSetupBusy(false);
    }
  }

  const updateContacts = useCallback(async (next: Contact[]) => {
    setContacts(next);
    await saveContacts(next);
  }, []);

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
            message: "Display name saved locally. Some game profiles could not be updated.",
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

  const createGameWith = useCallback(
    async (contact: Contact) => {
      if (!identity) {
        return;
      }

      setBusy(true);
      setActionError(null);
      try {
        const game = await createGame(contact.pubkey);
        try {
          await publishGameProfile(game, identity, contact.pubkey);
        } catch {
          // Profile publication is best-effort; the game is still playable.
        }
        navigate({ type: "game", gameId: game.id, peerName: contact.name });
      } catch (caught) {
        if (isRelayUnavailable(caught)) {
          markRelayUnavailable();
        }
        setActionError(caught instanceof Error ? caught.message : "Could not create a game.");
      } finally {
        setBusy(false);
      }
    },
    [identity, markRelayUnavailable, navigate],
  );

  const createRematch = useCallback(async (peerPubkey: string, peerName: string) => {
    if (!identity) {
      return;
    }

    setBusy(true);
    setActionError(null);
    try {
      const game = await createGame(peerPubkey);
      try {
        await publishGameProfile(game, identity, peerPubkey);
      } catch {
        // Profile publication is best-effort; the game is still playable.
      }
      navigate({ type: "game", gameId: game.id, peerName }, true);
    } catch (caught) {
      if (isRelayUnavailable(caught)) {
        markRelayUnavailable();
      }
      setActionError(caught instanceof Error ? caught.message : "Could not create a rematch.");
    } finally {
      setBusy(false);
    }
  }, [identity, markRelayUnavailable, navigate]);

  async function exportBackup() {
    if (!identity) {
      return;
    }

    try {
      const [latestContacts, cachedGames] = await Promise.all([
        loadContacts(),
        loadCachedGames(identity.publicKeyId),
      ]);
      const payload = createBackupPayload(identity, latestContacts, cachedGames);

      setBackupText(JSON.stringify(payload, null, 2));
      setBackupStatus(
        "Backup generated. It contains your private key and device-only game archives; store it securely.",
      );
    } catch (caught) {
      setBackupStatus(caught instanceof Error ? caught.message : "Could not generate the backup.");
    }
  }

  async function copyBackup() {
    if (!backupText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(backupText);
      setBackupStatus("Backup copied.");
    } catch {
      setBackupStatus("Copy failed. Select the backup text and copy it manually.");
    }
  }

  async function restoreBackup() {
    if (!backupInput.trim()) {
      return;
    }
    if (!window.confirm("Replace the current identity with this backup? Games for the current identity will not be accessible.")) {
      return;
    }

    try {
      const result = await restoreIdentityFromBackup(backupInput);

      setIdentity(result.identity);
      if (result.contacts !== undefined) {
        setContacts(result.contacts);
      }
      setSessionReady(false);
      try {
        await ensureSession(result.identity);
        setOffline(false);
      } catch {
        setOffline(true);
      }
      setSessionReady(true);
      setBackupText(null);
      setBackupInput("");
      setBackupStatus(
        result.importedGames > 0
          ? `Identity restored and saved. Imported ${result.importedGames} device-only archived game${result.importedGames === 1 ? "" : "s"}.`
          : "Identity restored and saved.",
      );
    } catch (caught) {
      setBackupStatus(caught instanceof Error ? caught.message : "Could not restore the backup.");
    }
  }

  async function acceptInvite() {
    if (!identity || screen.type !== "join") {
      return;
    }

    setBusy(true);
    setJoinError(null);
    try {
      const game = await createGame(screen.invite.pk);
      try {
        await publishGameProfile(game, identity, screen.invite.pk);
      } catch {
        // Profile publication is best-effort; the game is still playable.
      }
      const contact: Contact = {
        pubkey: screen.invite.pk,
        name: screen.invite.name,
        fingerprint: screen.invite.fingerprint,
      };
      await updateContacts([...contacts.filter((item) => item.pubkey !== contact.pubkey), contact]);
      clearJoinParam();
      navigate({ type: "game", gameId: game.id, peerName: contact.name });
    } catch (caught) {
      if (isRelayUnavailable(caught)) {
        markRelayUnavailable();
      }
      setJoinError(caught instanceof Error ? caught.message : "Could not accept the invite.");
    } finally {
      setBusy(false);
    }
  }

  if (bootError) {
    return (
      <main className="app">
        <h1>Tetralattice</h1>
        <p className="alert" role="alert">
          {bootError}
        </p>
        <p>Try reloading the page. If this persists, your browser may not support Web Crypto or IndexedDB.</p>
      </main>
    );
  }

  if (!identity) {
    return (
      <main className="app">
        <h1>Tetralattice</h1>
        <Throbber label="Creating your local identity…" />
      </main>
    );
  }

  if (onboarding) {
    return (
      <div className="app">
        <main id="main-content" tabIndex={-1}>
          <OnboardingScreen
            generatedName={generatedName}
            busy={setupBusy}
            error={setupError}
            onAcceptGenerated={() => void acceptGeneratedName()}
            onRegenerate={regenerateName}
            onSubmitName={(name) => void chooseDisplayName(name)}
            onImportBackup={(text) => void importOnboardingIdentity(text)}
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
        <h1>Tetralattice</h1>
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
          <span className="fingerprint">{identity.fingerprint}</span>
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

        <details className="settings">
          <summary>Accessibility and display settings</summary>
          <div className="setting-row">
            <label htmlFor="ui-scale">Interface scale: {Math.round(settings.uiScale * 100)}%</label>
            <input
              id="ui-scale"
              type="range"
              min="1"
              max="3"
              step="0.25"
              value={settings.uiScale}
              aria-valuetext={`${Math.round(settings.uiScale * 100)} percent`}
              onChange={(event) =>
                setSettings((current) => ({ ...current, uiScale: Number(event.target.value) }))
              }
            />
          </div>

          <div className="setting-row">
            <label htmlFor="theme">Theme</label>
            <select
              id="theme"
              value={settings.theme}
              onChange={(event) =>
                setSettings((current) => ({ ...current, theme: event.target.value as Theme }))
              }
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="contrast">High contrast</option>
            </select>
          </div>

          <div className="setting-row">
            <label htmlFor="view-mode">Board view</label>
            <select
              id="view-mode"
              value={settings.viewMode}
              onChange={(event) =>
                setSettings((current) => ({
                  ...current,
                  viewMode: event.target.value === "3d" ? "3d" : "top-down",
                }))
              }
            >
              <option value="top-down">Top-down</option>
              <option value="3d">3D view</option>
            </select>
          </div>

          <div className="setting-row">
            <label>
              <input
                type="checkbox"
                checked={settings.showLabels}
                onChange={(event) =>
                  setSettings((current) => ({ ...current, showLabels: event.target.checked }))
                }
              />
              Show piece attribute text on the board
            </label>
          </div>

          <NotificationSettings relayReady={sessionReady && !offline} />

          <div className="setting-row">
            <button type="button" onClick={() => void exportBackup()}>
              Export identity backup
            </button>
          </div>

          {backupText && (
            <div className="invite-box">
              <label htmlFor="backup-text">Identity backup (contains your private key)</label>
              <textarea id="backup-text" readOnly value={backupText} rows={8} />
              <p className="hint">Store this securely. Anyone with this backup can act as your identity.</p>
              <button type="button" onClick={() => void copyBackup()}>
                Copy backup
              </button>
            </div>
          )}

          <div className="invite-box">
            <label htmlFor="backup-input">Restore identity from a backup</label>
            <textarea
              id="backup-input"
              value={backupInput}
              onChange={(event) => setBackupInput(event.target.value)}
              rows={4}
            />
            <button
              type="button"
              onClick={() => void restoreBackup()}
              disabled={!backupInput.trim()}
            >
              Restore identity
            </button>
          </div>

          {backupStatus && (
            <p role="status" aria-live="polite">
              {backupStatus}
            </p>
          )}
        </details>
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
            onContactsChange={(next) => void updateContacts(next)}
            onOpenGame={(gameId, peerName) => navigate({ type: "game", gameId, peerName })}
            onCreateGame={(contact) => void createGameWith(contact)}
            onPractice={() => navigate({ type: "practice" })}
            onRetryConnection={() => void retryConnection()}
            onRelayUnavailable={markRelayUnavailable}
          />
        )}

      {screen.type === "practice" && (
        <LocalGameScreen
          viewMode={settings.viewMode}
          theme={settings.theme}
          showLabels={settings.showLabels}
          onBack={goHome}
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
          theme={settings.theme}
          showLabels={settings.showLabels}
          onBack={goHome}
          onRematch={(peerPubkey, peerName) => void createRematch(peerPubkey, peerName)}
          onRelayUnavailable={markRelayUnavailable}
        />
      )}

      {screen.type === "join" && (
        <JoinScreen
          invite={screen.invite}
          busy={busy}
          error={joinError}
          onAccept={() => void acceptInvite()}
          onCancel={() => {
            clearJoinParam();
            setScreen({ type: "home" });
          }}
        />
      )}
      </main>
    </div>
  );
}
