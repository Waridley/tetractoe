import { describe, expect, it } from "vitest";
import { createIdentity } from "@tetractoe/crypto";
import type { GameMeta } from "./api";
import {
  collectContactCandidates,
  mergeRecoveredContacts,
  pairTokenMatches,
  type RecoveredPeer,
} from "./contactRecovery";
import type { Contact } from "./storage";

function pairToken(self: string, peer: string): string {
  const [a, b] = self < peer ? [self, peer] : [peer, self];
  const payload = JSON.stringify({ v: 1, a, b, exp: Date.now() + 60_000 });
  return `${Buffer.from(payload, "utf8").toString("base64url")}.signature`;
}

function meta(overrides: Partial<GameMeta>): GameMeta {
  return {
    id: "game-1",
    playerA: "owner",
    playerB: "peer",
    gameSalt: "salt",
    genesisHash: "genesis",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    lastSeq: 0,
    lastHash: "hash",
    closedAt: null,
    reviewedAt: null,
    ...overrides,
  };
}

function collect(
  metas: GameMeta[],
  options: {
    existingContacts?: Contact[];
    removedEntries?: Array<{ pubkey: string; removedAt: string }>;
    namedPeers?: Map<string, { name: string; fingerprint: string }>;
  } = {},
) {
  return collectContactCandidates({
    owner: "owner",
    metas,
    localGames: [],
    namedPeers: options.namedPeers ?? new Map(),
    existingContacts: options.existingContacts ?? [],
    removedEntries: options.removedEntries ?? [],
  });
}

describe("pair token matching", () => {
  it("accepts a token for the exact pair in either order", () => {
    expect(pairTokenMatches(pairToken("owner", "peer"), "owner", "peer")).toBe(true);
    expect(pairTokenMatches(pairToken("peer", "owner"), "owner", "peer")).toBe(true);
  });

  it("rejects a token for another pair or malformed tokens", () => {
    expect(pairTokenMatches(pairToken("owner", "someone"), "owner", "peer")).toBe(false);
    expect(pairTokenMatches("nonsense", "owner", "peer")).toBe(false);
    expect(pairTokenMatches("", "owner", "peer")).toBe(false);
  });
});

describe("contact candidate collection", () => {
  it("recovers the peer from a closed, already-reviewed, uncached game", () => {
    const result = collect([
      meta({
        closedAt: "2026-01-05T00:00:00.000Z",
        reviewedAt: "2026-01-06T00:00:00.000Z",
        pairToken: pairToken("owner", "peer"),
      }),
    ]);

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].peer).toBe("peer");
    expect(result.candidates[0].profileGameIds).toEqual(["game-1"]);
  });

  it("selects the newest valid pair token", () => {
    const older = pairToken("owner", "peer");
    const newer = pairToken("owner", "peer");
    const result = collect([
      meta({ id: "old", updatedAt: "2026-01-02T00:00:00.000Z", pairToken: older }),
      meta({ id: "new", updatedAt: "2026-01-09T00:00:00.000Z", pairToken: newer }),
    ]);

    expect(result.candidates[0].pairToken).toBe(newer);
  });

  it("ignores a token that names another pair", () => {
    const result = collect([
      meta({ pairToken: pairToken("owner", "someone-else") }),
    ]);
    expect(result.candidates[0].pairToken).toBeNull();
  });

  it("prefers active games for the profile lookup", () => {
    const result = collect([
      meta({
        id: "closed",
        closedAt: "2026-01-03T00:00:00.000Z",
        updatedAt: "2026-01-04T00:00:00.000Z",
      }),
      meta({
        id: "active",
        closedAt: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ]);

    expect(result.candidates[0].profileGameIds[0]).toBe("active");
  });

  it("skips a removed peer while every game predates the removal", () => {
    const result = collect(
      [meta({ createdAt: "2026-01-01T00:00:00.000Z" })],
      {
        removedEntries: [
          { pubkey: "peer", removedAt: "2026-01-10T00:00:00.000Z" },
        ],
      },
    );

    expect(result.candidates).toHaveLength(0);
    expect(result.removalEntries).toHaveLength(1);
    expect(result.overridden).toEqual([]);
  });

  it("re-adds a peer when a game was created after the removal", () => {
    const result = collect(
      [meta({ createdAt: "2026-01-11T00:00:00.000Z" })],
      {
        removedEntries: [
          { pubkey: "peer", removedAt: "2026-01-10T00:00:00.000Z" },
        ],
      },
    );

    expect(result.candidates).toHaveLength(1);
    expect(result.removalEntries).toHaveLength(0);
    expect(result.overridden).toEqual(["peer"]);
  });

  it("does not override a removal when an old game merely updated later", () => {
    const result = collect(
      [
        meta({
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-02-01T00:00:00.000Z",
        }),
      ],
      {
        removedEntries: [
          { pubkey: "peer", removedAt: "2026-01-10T00:00:00.000Z" },
        ],
      },
    );

    expect(result.candidates).toHaveLength(0);
    expect(result.overridden).toEqual([]);
  });

  it("keeps known names from loaded games or existing contacts", () => {
    const existing: Contact = {
      pubkey: "peer",
      name: "Known Friend",
      fingerprint: "BBBB-2222",
    };
    const result = collect([meta({})], { existingContacts: [existing] });
    expect(result.candidates[0].name).toBe("Known Friend");
    expect(result.candidates[0].fingerprint).toBe("BBBB-2222");
  });
});

describe("contact merging", () => {
  it("preserves existing contacts that have no retained game", () => {
    const existing: Contact = {
      pubkey: "old-friend",
      name: "Old Friend",
      fingerprint: "CCCC-3333",
    };
    const result = mergeRecoveredContacts([existing], []);
    expect(result.changed).toBe(false);
    expect(result.contacts).toEqual([existing]);
  });

  it("appends new peers and updates pair tokens", () => {
    const existing: Contact = {
      pubkey: "peer",
      name: "Peer",
      fingerprint: "DDDD-4444",
    };
    const recovered: RecoveredPeer[] = [
      {
        peer: "peer",
        name: "Peer",
        fingerprint: "DDDD-4444",
        pairToken: "token",
        newestUpdatedAt: "2026-01-02T00:00:00.000Z",
        nameIsFallback: false,
      },
      {
        peer: "new-peer",
        name: "New Peer",
        fingerprint: "EEEE-5555",
        pairToken: null,
        newestUpdatedAt: "2026-01-05T00:00:00.000Z",
        nameIsFallback: false,
      },
    ];

    const result = mergeRecoveredContacts([existing], recovered);
    expect(result.changed).toBe(true);
    expect(result.contacts.map((contact) => contact.pubkey)).toEqual(["peer", "new-peer"]);
    expect(result.contacts[0].pairToken).toBe("token");
  });

  it("does not replace an existing name with a fallback placeholder", () => {
    const existing: Contact = {
      pubkey: "peer",
      name: "Real Name",
      fingerprint: "DDDD-4444",
    };
    const result = mergeRecoveredContacts([existing], [
      {
        peer: "peer",
        name: "Calm Otter",
        fingerprint: "DDDD-4444",
        pairToken: null,
        newestUpdatedAt: "2026-01-02T00:00:00.000Z",
        nameIsFallback: true,
      },
    ]);
    expect(result.contacts[0].name).toBe("Real Name");
  });
});

describe("identity-based public keys", () => {
  it("uses canonical identities in tokens", async () => {
    const alice = await createIdentity();
    const bob = await createIdentity();
    const token = pairToken(alice.publicKeyId, bob.publicKeyId);
    expect(pairTokenMatches(token, alice.publicKeyId, bob.publicKeyId)).toBe(true);
  });
});
