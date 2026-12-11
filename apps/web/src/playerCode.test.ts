import { describe, expect, it, vi } from "vitest";
import { createIdentity } from "@tetractoe/crypto";
import {
  createPlayerCode,
  parsePlayerCode,
  playerCodeCredential,
  savePlayerCodeToPasswordManager,
  type PasswordManagerScope,
} from "./playerCode";
import type { StoredIdentity } from "./storage";

async function identity(displayName = "Alice"): Promise<StoredIdentity> {
  const created = await createIdentity();
  return {
    ...created,
    displayName,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("player code", () => {
  it("round-trips the identity without contacts or games", async () => {
    const alice = await identity();
    const code = createPlayerCode(alice);
    expect(code.startsWith("TTP1.")).toBe(true);

    const restored = await parsePlayerCode(code);
    expect(restored.publicKeyId).toBe(alice.publicKeyId);
    expect(restored.fingerprint).toBe(alice.fingerprint);
    expect(restored.displayName).toBe("Alice");
    expect(restored.createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(restored.publicJwk).toEqual(alice.publicJwk);
    expect(restored.privateJwk.d).toBe(alice.privateJwk.d);
  });

  it("accepts surrounding whitespace and line breaks", async () => {
    const alice = await identity();
    const code = createPlayerCode(alice);
    const padded = `\n  ${code.slice(0, 20)}\n${code.slice(20)}  \n`;
    const restored = await parsePlayerCode(padded);
    expect(restored.publicKeyId).toBe(alice.publicKeyId);
  });

  it("round-trips Unicode display names", async () => {
    const alice = await identity("Ålice 龍");
    const restored = await parsePlayerCode(createPlayerCode(alice));
    expect(restored.displayName).toBe("Ålice 龍");
  });

  it("rejects a wrong prefix, truncation, and malformed payloads", async () => {
    const alice = await identity();
    const code = createPlayerCode(alice);

    await expect(parsePlayerCode(code.replace("TTP1.", "TTP2."))).rejects.toThrow(
      /not valid/,
    );
    await expect(parsePlayerCode(code.slice(0, code.length - 10))).rejects.toThrow(
      /not valid|incomplete/,
    );
    await expect(parsePlayerCode("TTP1.not-base64!!")).rejects.toThrow(/not valid/);
  });

  it("rejects a tampered private key", async () => {
    const alice = await identity();
    const payload = JSON.parse(
      Buffer.from(
        createPlayerCode(alice).slice("TTP1.".length),
        "base64url",
      ).toString("utf8"),
    );
    payload.privateJwk.d = payload.privateJwk.x;
    const tampered = `TTP1.${Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    )}`;
    await expect(parsePlayerCode(tampered)).rejects.toThrow(/not valid/);
  });

  it("rejects an incomplete payload", async () => {
    const payload = {
      v: 1,
      kind: "tetractoe-player",
      privateJwk: { kty: "EC", crv: "P-256", x: "x" },
      displayName: "Alice",
    };
    const code = `TTP1.${Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    )}`;
    await expect(parsePlayerCode(code)).rejects.toThrow(/incomplete/);
  });
});

describe("playerCodeCredential", () => {
  it("uses the short fingerprint as the username and the full code as the password", async () => {
    const alice = await identity();
    expect(playerCodeCredential(alice)).toEqual({
      id: alice.fingerprint,
      name: "Alice",
      password: createPlayerCode(alice),
    });
  });
});

describe("savePlayerCodeToPasswordManager", () => {
  it("hands a PasswordCredential to the credential API when available", async () => {
    const alice = await identity();
    const stored: Array<{ id: string; name?: string; password: string }> = [];
    class FakeCredential {
      constructor(init: { id: string; name?: string; password: string }) {
        stored.push(init);
      }
    }
    const store = vi.fn(async () => undefined);
    const scope = {
      PasswordCredential: FakeCredential,
      navigator: { credentials: { store } },
    } as unknown as PasswordManagerScope;

    expect(await savePlayerCodeToPasswordManager(alice, scope)).toBe("credential-api");
    expect(store).toHaveBeenCalledTimes(1);
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe(alice.fingerprint);
    expect(stored[0].id).not.toContain("Alice");
    expect(stored[0].name).toBe("Alice");
    expect(stored[0].password).toBe(createPlayerCode(alice));
  });

  it("keeps the username stable when the display name changes", async () => {
    const alice = await identity("Alice");
    const renamed: StoredIdentity = { ...alice, displayName: "Alicia" };
    const ids: string[] = [];
    class FakeCredential {
      constructor(init: { id: string }) {
        ids.push(init.id);
      }
    }
    const scope = {
      PasswordCredential: FakeCredential,
      navigator: { credentials: { store: async () => undefined } },
    } as unknown as PasswordManagerScope;

    expect(await savePlayerCodeToPasswordManager(alice, scope)).toBe("credential-api");
    expect(await savePlayerCodeToPasswordManager(renamed, scope)).toBe("credential-api");
    expect(ids).toEqual([alice.fingerprint, alice.fingerprint]);
  });

  it("submits a transient, non-navigating form without the credential API", async () => {
    const alice = await identity();
    let prevented = false;

    class FakeInput {
      type = "";
      name = "";
      autocomplete = "";
      value = "";
      attributes: Record<string, string> = {};
      setAttribute(name: string, value: string) {
        this.attributes[name] = value;
      }
    }

    class FakeForm {
      autocomplete = "";
      noValidate = false;
      style = { cssText: "" };
      children: FakeInput[] = [];
      submitCalls = 0;
      removed = false;
      private submitListeners: Array<(event: { preventDefault: () => void }) => void> = [];
      setAttribute() {
        // Attributes are irrelevant to this fake.
      }
      addEventListener(
        type: string,
        listener: (event: { preventDefault: () => void }) => void,
      ) {
        if (type === "submit") {
          this.submitListeners.push(listener);
        }
      }
      appendChild(child: FakeInput) {
        this.children.push(child);
        return child;
      }
      requestSubmit() {
        this.submitCalls += 1;
        for (const listener of this.submitListeners) {
          listener({ preventDefault: () => { prevented = true; } });
        }
      }
      remove() {
        this.removed = true;
      }
    }

    const forms: FakeForm[] = [];
    const documentRef = {
      body: { appendChild: (node: FakeForm) => forms.push(node) },
      createElement: (tag: string) => (tag === "form" ? new FakeForm() : new FakeInput()),
    } as unknown as Document;

    expect(await savePlayerCodeToPasswordManager(alice, { document: documentRef })).toBe(
      "form",
    );
    expect(forms).toHaveLength(1);
    const form = forms[0];
    expect(form.submitCalls).toBe(1);
    expect(prevented).toBe(true);
    expect(form.removed).toBe(true);
    expect(form.children).toHaveLength(2);
    expect(form.children[0].autocomplete).toBe("username");
    expect(form.children[0].value).toBe(alice.fingerprint);
    expect(form.children[1].type).toBe("password");
    expect(form.children[1].autocomplete).toBe("new-password");
    expect(form.children[1].value).toBe(createPlayerCode(alice));
  });

  it("reports unsupported without a credential API or a document", async () => {
    const alice = await identity();
    expect(
      await savePlayerCodeToPasswordManager(alice, {} as PasswordManagerScope),
    ).toBe("unsupported");
    expect(
      await savePlayerCodeToPasswordManager(alice, {
        navigator: { credentials: { store: async () => undefined } },
      } as unknown as PasswordManagerScope),
    ).toBe("unsupported");
  });

  it("reports unsupported when the browser rejects the credential", async () => {
    const alice = await identity();
    const scope = {
      PasswordCredential: class {
        constructor() {
          // Minimal stand-in for the browser constructor.
        }
      },
      navigator: {
        credentials: {
          store: async () => {
            throw new Error("declined");
          },
        },
      },
    } as unknown as PasswordManagerScope;

    expect(await savePlayerCodeToPasswordManager(alice, scope)).toBe("unsupported");
  });
});

describe("player code v2", () => {
  it("round-trips the ML-KEM keypair", async () => {
    const alice = await identity();
    if (!alice.kem) {
      return;
    }
    const restored = await parsePlayerCode(createPlayerCode(alice));
    expect(restored.kem).toEqual(alice.kem);
    expect(restored.v).toBe(2);
    expect(restored.kemSuites?.[0]).toBe("mlkem768-ecdh256-v1");
  });

  it("rejects a tampered ML-KEM public key", async () => {
    const alice = await identity();
    if (!alice.kem) {
      return;
    }
    const payload = JSON.parse(
      Buffer.from(
        createPlayerCode(alice).slice("TTP1.".length),
        "base64url",
      ).toString("utf8"),
    );
    const first = payload.kem.publicKey[0] === "A" ? "B" : "A";
    payload.kem.publicKey = first + payload.kem.publicKey.slice(1);
    const tampered = `TTP1.${Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    )}`;
    await expect(parsePlayerCode(tampered)).rejects.toThrow(/not valid/);
  });
});
