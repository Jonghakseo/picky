import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { InMemorySecretStore, MAX_ENCODED_SECRET_LENGTH, MacKeychainSecretStore, SecretStoreUnavailableError, createSecretStore } from "./keychain.js";

describe("createSecretStore", () => {
  it("refuses a platform without an adapter instead of falling back to a file", () => {
    expect(() => createSecretStore({ service: "svc", account: "acct" }, "linux")).toThrow(SecretStoreUnavailableError);
  });
});

describe("InMemorySecretStore", () => {
  it("stores, replaces, and deletes a secret", async () => {
    const store = new InMemorySecretStore();
    expect(await store.read()).toBeUndefined();
    await store.write("one");
    await store.write("two");
    expect(await store.read()).toBe("two");
    await store.delete();
    expect(await store.read()).toBeUndefined();
  });
});

describe.runIf(process.platform === "darwin")("MacKeychainSecretStore", () => {
  it("round-trips a large JSON secret and removes it", async () => {
    const store = new MacKeychainSecretStore({ service: `com.jonghakseo.picky.connectors.test-${randomUUID()}`, account: "probe" });
    const secret = JSON.stringify({ refreshToken: "1//é한글 \"quoted\" -w x".repeat(40), nested: { n: 1 } });
    try {
      expect(await store.read()).toBeUndefined();
      await store.write(secret);
      expect(await store.read()).toBe(secret);
      await store.write("replaced");
      expect(await store.read()).toBe("replaced");
    } finally {
      await store.delete();
    }
    expect(await store.read()).toBeUndefined();
    await expect(store.delete()).resolves.toBeUndefined();
  });

  it("refuses a secret the security CLI would truncate, leaving the stored one intact", async () => {
    const store = new MacKeychainSecretStore({ service: `com.jonghakseo.picky.connectors.test-${randomUUID()}`, account: "probe" });
    try {
      await store.write("kept");
      await expect(store.write("x".repeat(MAX_ENCODED_SECRET_LENGTH))).rejects.toThrow(/too large/);
      expect(await store.read()).toBe("kept");
    } finally {
      await store.delete();
    }
  });

  it("rejects a service name that could alter the command line", () => {
    expect(() => new MacKeychainSecretStore({ service: "a b", account: "x" })).toThrow();
  });
});
