import { afterEach, describe, expect, it, vi } from "vitest";
import { createIdentity } from "@tetractoe/crypto";
import { createGame, ensureSession, registerPushSubscription } from "./api";

interface Call {
  url: string;
  body: Record<string, unknown> | null;
}

interface Reply {
  status: number;
  body: unknown;
}

function mockFetch(replies: Reply[]): Call[] {
  const calls: Call[] = [];
  const queue = [...replies];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      });
      const next = queue.shift();
      if (!next) {
        throw new Error("unexpected fetch");
      }
      return new Response(JSON.stringify(next.body), {
        status: next.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("proof-of-work retry", () => {
  it("solves the auth challenge and retries once at level three", async () => {
    const identity = await createIdentity();
    const calls = mockFetch([
      { status: 200, body: { pubkey: null } },
      {
        status: 428,
        body: {
          error: "Connecting takes a moment. Retrying automatically.",
          challenge: "challenge-1",
          difficulty: 0,
          expiresAt: Date.now() + 60_000,
        },
      },
      { status: 200, body: { nonce: "signed-nonce" } },
      { status: 200, body: { pubkey: identity.publicKeyId } },
    ]);

    const session = await ensureSession(identity);

    expect(session.pubkey).toBe(identity.publicKeyId);
    expect(calls.map((call) => call.url)).toEqual([
      "/api/me",
      "/api/auth/challenge",
      "/api/auth/challenge",
      "/api/auth/session",
    ]);
    expect(calls[1].body).toEqual({ pubkey: identity.publicKeyId });
    expect(calls[2].body).toMatchObject({
      pubkey: identity.publicKeyId,
      pow: { challenge: "challenge-1" },
    });
    expect(typeof (calls[2].body?.pow as { nonce?: unknown }).nonce).toBe("string");
    expect(calls[3].body).toMatchObject({
      pubkey: identity.publicKeyId,
      nonce: "signed-nonce",
    });
  });

  it("retries when the relay replaces the challenge after a level change", async () => {
    const calls = mockFetch([
      {
        status: 428,
        body: {
          challenge: "challenge-1",
          difficulty: 0,
          expiresAt: Date.now() + 60_000,
        },
      },
      {
        status: 428,
        body: {
          challenge: "challenge-2",
          difficulty: 0,
          expiresAt: Date.now() + 60_000,
        },
      },
      { status: 201, body: { game: { id: "game-1" } } },
    ]);

    await createGame("peer-pubkey");

    expect(calls).toHaveLength(3);
    expect(calls[0].body).toEqual({ peerPubkey: "peer-pubkey" });
    expect(calls[1].body).toMatchObject({
      peerPubkey: "peer-pubkey",
      pow: { challenge: "challenge-1" },
    });
    expect(calls[2].body).toMatchObject({
      peerPubkey: "peer-pubkey",
      pow: { challenge: "challenge-2" },
    });
  });

  it("keeps the subscription keys when retrying a push registration", async () => {
    const calls = mockFetch([
      {
        status: 428,
        body: {
          error: "Connecting takes a moment. Retrying automatically.",
          challenge: "push-challenge",
          difficulty: 0,
          expiresAt: Date.now() + 60_000,
        },
      },
      { status: 201, body: { subscribed: true } },
    ]);

    await registerPushSubscription({
      endpoint: "https://push.example.com/sub",
      keys: { p256dh: "p256dh-value", auth: "auth-value" },
    });

    expect(calls).toHaveLength(2);
    expect(calls[1].body).toMatchObject({
      endpoint: "https://push.example.com/sub",
      keys: { p256dh: "p256dh-value", auth: "auth-value" },
      pow: { challenge: "push-challenge" },
    });
  });
});
