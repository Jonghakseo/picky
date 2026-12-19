import type { CredentialStore } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { PiSubscriptionCredentials, type SubscriptionAccountStore, type SubscriptionCredentialRuntime } from "./pi-subscription-credentials.js";

/** A runtime whose token refresh writes until the test lets it finish, like a rotated OAuth token. */
function refreshingRuntime(token: string) {
  let finishWrite!: () => void;
  const write = new Promise<void>((resolve) => { finishWrite = resolve; });
  let writeStarted = false;
  const runtime: SubscriptionCredentialRuntime = {
    checkAuth: async () => ({ type: "oauth" }),
    getAuth: async () => {
      writeStarted = true;
      return { auth: { apiKey: token } };
    },
    settleCredentialWrites: () => (writeStarted ? write : Promise.resolve()),
  };
  return { runtime, finishWrite };
}

function accountStore(): SubscriptionAccountStore {
  return {
    list: async () => [],
    credentialStore: (_provider, accountId) => ({ accountId }) as unknown as CredentialStore,
    recordIdentity: async () => {},
  };
}

async function isPending(promise: Promise<unknown>): Promise<boolean> {
  const marker = Symbol("pending");
  return (await Promise.race([promise.then(() => undefined, () => undefined), new Promise((resolve) => setTimeout(() => resolve(marker), 10))])) === marker;
}

describe("PiSubscriptionCredentials.settleCredentialWrites", () => {
  it("waits for the token writes of every runtime it cached, the shared one and each account's", async () => {
    const shared = refreshingRuntime("shared-token");
    const perAccount = new Map([["acct-1", refreshingRuntime("token-1")], ["acct-2", refreshingRuntime("token-2")]]);
    const credentials = new PiSubscriptionCredentials({
      createRuntime: async () => shared.runtime,
      accounts: {
        store: accountStore(),
        createRuntime: async (store) => perAccount.get((store as unknown as { accountId: string }).accountId)!.runtime,
      },
    });
    await expect(credentials.oauthAccessToken("anthropic")).resolves.toBe("shared-token");
    await expect(credentials.oauthAccessToken("anthropic", "acct-1")).resolves.toBe("token-1");
    await expect(credentials.oauthAccessToken("openai-codex", "acct-2")).resolves.toBe("token-2");

    const settled = credentials.settleCredentialWrites();
    shared.finishWrite();
    perAccount.get("acct-1")!.finishWrite();
    expect(await isPending(settled)).toBe(true);

    perAccount.get("acct-2")!.finishWrite();
    await expect(settled).resolves.toBeUndefined();
  });

  it("settles at once when no runtime was created or the only one failed to start", async () => {
    await expect(new PiSubscriptionCredentials({ createRuntime: async () => refreshingRuntime("t").runtime }).settleCredentialWrites()).resolves.toBeUndefined();

    const failing = new PiSubscriptionCredentials({ createRuntime: () => Promise.reject(new Error("no auth file")) });
    await expect(failing.oauthAccessToken("anthropic")).rejects.toThrow("no auth file");
    await expect(failing.settleCredentialWrites()).resolves.toBeUndefined();
  });
});
