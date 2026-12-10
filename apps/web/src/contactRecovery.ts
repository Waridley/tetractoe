import type { GameMeta } from "./api";
import type { Contact, RemovedContactEntry } from "./storage";

const PROFILE_GAME_LIMIT = 3;

export interface ContactCandidate {
  peer: string;
  /** Name known from a loaded game or an existing contact, if any. */
  name: string | null;
  /** Fingerprint known from a loaded game or an existing contact, if any. */
  fingerprint: string | null;
  /** Newest valid pair token found for this peer. */
  pairToken: string | null;
  /** Relay games to try when reading the peer's profile, active first. */
  profileGameIds: string[];
  newestCreatedAt: string;
  newestUpdatedAt: string;
}

export interface CollectContactCandidatesInput {
  owner: string;
  /** Every game the relay still retains. */
  metas: GameMeta[];
  /** Cached or device-only games, used only for names and peer discovery. */
  localGames: Array<{ peer: string; peerName: string; fingerprint: string }>;
  /** Peer names/fingerprints already resolved from loaded games. */
  namedPeers: Map<string, { name: string; fingerprint: string }>;
  existingContacts: Contact[];
  removedEntries: RemovedContactEntry[];
}

export interface CollectContactCandidatesResult {
  candidates: ContactCandidate[];
  /** Removal entries that still apply and should be preserved. */
  removalEntries: RemovedContactEntry[];
  /** Peers whose removal was overridden by a newer game. */
  overridden: string[];
}

interface PeerGame {
  meta?: GameMeta;
  peer: string;
  createdAt: string;
  updatedAt: string;
  pairToken: string | null;
  fromRelay: boolean;
  name: string | null;
  fingerprint: string | null;
}

function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Confirms that a pair token describes this exact pair. The relay still
 * verifies the signature; this only prevents a token from another pair being
 * stored or sent by mistake.
 */
export function pairTokenMatches(token: string, self: string, peer: string): boolean {
  if (!token || !self || !peer) {
    return false;
  }
  const separator = token.indexOf(".");
  if (separator <= 0 || separator === token.length - 1) {
    return false;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(decodeBase64Url(token.slice(0, separator)));
  } catch {
    return false;
  }
  if (!payload || typeof payload !== "object") {
    return false;
  }

  const record = payload as Record<string, unknown>;
  if (record.v !== 1 || typeof record.a !== "string" || typeof record.b !== "string") {
    return false;
  }
  const [a, b] = self < peer ? [self, peer] : [peer, self];
  return record.a === a && record.b === b;
}

function peerFor(meta: GameMeta, owner: string): string | null {
  if (meta.playerA === owner) {
    return meta.playerB;
  }
  if (meta.playerB === owner) {
    return meta.playerA;
  }
  return null;
}

function isActive(meta: GameMeta): boolean {
  return meta.closedAt === null;
}

/**
 * Groups every retained game by the peer on the other side. Peers are kept even
 * when the game is closed, reviewed, and not cached, which is exactly the case
 * that previously hid contacts after an identity-only restore.
 */
export function collectContactCandidates(
  input: CollectContactCandidatesInput,
): CollectContactCandidatesResult {
  const groups = new Map<string, PeerGame[]>();
  const existingByName = new Map<string, Contact>();
  for (const contact of input.existingContacts) {
    existingByName.set(contact.pubkey, contact);
  }

  function push(game: PeerGame): void {
    const list = groups.get(game.peer);
    if (list) {
      list.push(game);
    } else {
      groups.set(game.peer, [game]);
    }
  }

  for (const meta of input.metas) {
    const peer = peerFor(meta, input.owner);
    if (!peer) {
      continue;
    }
    push({
      meta,
      peer,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      pairToken: isNonEmptyToken(meta.pairToken) ? meta.pairToken : null,
      fromRelay: true,
      name: input.namedPeers.get(peer)?.name ?? null,
      fingerprint: input.namedPeers.get(peer)?.fingerprint ?? null,
    });
  }

  for (const local of input.localGames) {
    if (!local.peer || groups.has(local.peer)) {
      continue;
    }
    push({
      peer: local.peer,
      createdAt: "",
      updatedAt: "",
      pairToken: null,
      fromRelay: false,
      name: isNonEmptyString(local.peerName) ? local.peerName : null,
      fingerprint: isNonEmptyString(local.fingerprint) ? local.fingerprint : null,
    });
  }

  const removedAt = new Map(input.removedEntries.map((entry) => [entry.pubkey, entry.removedAt]));
  const overridden: string[] = [];
  const candidates: ContactCandidate[] = [];

  for (const [peer, games] of groups) {
    const relay = games.filter((game) => game.fromRelay && game.meta) as Array<
      PeerGame & { meta: GameMeta }
    >;
    const removal = removedAt.get(peer);
    if (removal !== undefined) {
      const newer = games.some((game) => game.createdAt && game.createdAt > removal);
      if (newer) {
        overridden.push(peer);
      } else {
        continue;
      }
    }

    const existing = existingByName.get(peer);
    const knownName =
      input.namedPeers.get(peer)?.name ??
      games.map((game) => game.name).find(isNonEmptyString) ??
      existing?.name ??
      null;
    const knownFingerprint =
      input.namedPeers.get(peer)?.fingerprint ??
      games.map((game) => game.fingerprint).find(isNonEmptyString) ??
      (existing && isNonEmptyString(existing.fingerprint) ? existing.fingerprint : null);

    const orderedRelay = relay
      .slice()
      .sort((a, b) => {
        const activeDelta = Number(isActive(b.meta)) - Number(isActive(a.meta));
        if (activeDelta !== 0) {
          return activeDelta;
        }
        return b.meta.updatedAt.localeCompare(a.meta.updatedAt);
      });

    const pairToken =
      relay
        .filter((game) => isNonEmptyToken(game.pairToken))
        .sort((a, b) => b.meta.updatedAt.localeCompare(a.meta.updatedAt))
        .map((game) => game.pairToken)
        .find((token): token is string => Boolean(token && pairTokenMatches(token, input.owner, peer))) ??
      null;

    candidates.push({
      peer,
      name: knownName,
      fingerprint: knownFingerprint,
      pairToken,
      profileGameIds: orderedRelay
        .slice(0, PROFILE_GAME_LIMIT)
        .map((game) => game.meta.id),
      newestCreatedAt: games
        .map((game) => game.createdAt)
        .filter(isNonEmptyString)
        .sort()
        .at(-1) ?? "",
      newestUpdatedAt: games
        .map((game) => game.updatedAt)
        .filter(isNonEmptyString)
        .sort()
        .at(-1) ?? "",
    });
  }

  const overriddenSet = new Set(overridden);
  return {
    candidates,
    removalEntries: input.removedEntries.filter((entry) => !overriddenSet.has(entry.pubkey)),
    overridden,
  };
}

export interface RecoveredPeer {
  peer: string;
  name: string;
  fingerprint: string;
  pairToken: string | null;
  newestUpdatedAt: string;
  /** True when the name is a placeholder rather than a real profile name. */
  nameIsFallback: boolean;
}

/**
 * Merges recovered peers into the existing contact book. Existing contacts are
 * preserved even when no retained game mentions them, so contact shares,
 * backups, and older caches are not discarded by a refresh.
 */
export function mergeRecoveredContacts(
  existing: Contact[],
  recovered: RecoveredPeer[],
): { contacts: Contact[]; changed: boolean } {
  const next = existing.map((contact) => ({ ...contact }));
  const indexByPeer = new Map(next.map((contact, index) => [contact.pubkey, index]));
  const additions: Array<{ contact: Contact; newestUpdatedAt: string }> = [];
  let changed = false;

  for (const peer of recovered) {
    const index = indexByPeer.get(peer.peer);
    if (index === undefined) {
      additions.push({
        contact: {
          pubkey: peer.peer,
          name: peer.name,
          fingerprint: peer.fingerprint,
          ...(peer.pairToken ? { pairToken: peer.pairToken } : {}),
        },
        newestUpdatedAt: peer.newestUpdatedAt,
      });
      changed = true;
      continue;
    }

    const current = next[index];
    const name = peer.nameIsFallback ? current.name : peer.name;
    const fingerprint = current.fingerprint || peer.fingerprint;
    const pairTokenChanged = Boolean(peer.pairToken && current.pairToken !== peer.pairToken);
    if (name !== current.name || fingerprint !== current.fingerprint || pairTokenChanged) {
      next[index] = {
        ...current,
        name,
        ...(fingerprint ? { fingerprint } : {}),
        ...(peer.pairToken ? { pairToken: peer.pairToken } : {}),
      };
      changed = true;
    }
  }

  additions.sort((a, b) => b.newestUpdatedAt.localeCompare(a.newestUpdatedAt));
  for (const addition of additions) {
    next.push(addition.contact);
  }

  return { contacts: next, changed };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNonEmptyToken(value: unknown): value is string {
  return isNonEmptyString(value);
}
