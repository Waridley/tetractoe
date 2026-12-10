import { describe, expect, it } from "vitest";
import {
  contactsForOwner,
  removedEntriesForOwner,
  type Contact,
} from "./storage";

const aliceContact: Contact = {
  pubkey: "alice",
  name: "Alice",
  fingerprint: "AAAA-1111",
};

describe("owner-scoped contacts", () => {
  it("returns contacts only for the matching owner", () => {
    const stored = {
      owner: "owner-a",
      contacts: [aliceContact],
      savedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(contactsForOwner(stored, "owner-a")).toEqual([aliceContact]);
    expect(contactsForOwner(stored, "owner-b")).toEqual([]);
  });

  it("does not adopt a legacy unscoped array", () => {
    expect(contactsForOwner([aliceContact], "owner-a")).toEqual([]);
  });

  it("drops malformed entries", () => {
    const stored = {
      owner: "owner-a",
      contacts: [
        aliceContact,
        { name: "missing key" },
        { pubkey: "bob", name: "" },
        "not a contact",
      ],
    };
    expect(contactsForOwner(stored, "owner-a")).toEqual([aliceContact]);
    expect(contactsForOwner(null, "owner-a")).toEqual([]);
  });
});

describe("removed contact entries", () => {
  it("migrates the legacy pubkey list using the cache timestamp", () => {
    const stored = {
      owner: "owner-a",
      pubkeys: ["alice", "bob"],
      savedAt: "2026-02-03T04:05:06.000Z",
    };
    expect(removedEntriesForOwner(stored, "owner-a")).toEqual([
      { pubkey: "alice", removedAt: "2026-02-03T04:05:06.000Z" },
      { pubkey: "bob", removedAt: "2026-02-03T04:05:06.000Z" },
    ]);
  });

  it("uses the current time when the legacy timestamp is missing", () => {
    const now = new Date("2026-06-07T08:09:10.000Z");
    const stored = { owner: "owner-a", pubkeys: ["alice"] };
    expect(removedEntriesForOwner(stored, "owner-a", now)).toEqual([
      { pubkey: "alice", removedAt: now.toISOString() },
    ]);
  });

  it("is scoped to the matching owner", () => {
    const stored = {
      owner: "owner-a",
      entries: [{ pubkey: "alice", removedAt: "2026-01-01T00:00:00.000Z" }],
      savedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(removedEntriesForOwner(stored, "owner-b")).toEqual([]);
  });
});
