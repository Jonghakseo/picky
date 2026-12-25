import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Credential } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PI_AUTH_PATH_ENV, ProviderAccountStore, usePickyCredentialFile, pickyAuthPath } from "./provider-account-store.js";

const HOUR = 60 * 60 * 1000;

function oauth(access: string): Credential {
  return { type: "oauth", access, refresh: `${access}-refresh`, expires: Date.now() + HOUR };
}

/** A ChatGPT access token carries its user and workspace as claims. */
function codexToken(email: string, workspace = "ws-1"): string {
  const claims = {
    "https://api.openai.com/profile": { email },
    "https://api.openai.com/auth": { chatgpt_user_id: `user-${email}`, chatgpt_account_id: workspace },
  };
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}

describe("ProviderAccountStore", () => {
  let dir: string;
  let authPath: string;
  let store: ProviderAccountStore;
  let ids: number;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "picky-accounts-"));
    authPath = join(dir, "Auth", "auth.json");
    ids = 0;
    store = new ProviderAccountStore({ authPath, accountsPath: join(dir, "Auth", "accounts.json"), newId: () => `acct-${++ids}` });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const credentials = async () => JSON.parse(await readFile(authPath, "utf8")) as Record<string, Credential>;
  /** The token a session would send: what the SDK resolves for the provider right now. */
  const tokenInUse = async (runtime: ModelRuntime) => (await runtime.getAuth("anthropic"))?.auth.apiKey;

  it("keeps the first sign-in in use and lets later ones wait", async () => {
    const first = await store.add("anthropic", oauth("token-a"), { identity: { identity: "a", label: "a@example.com" } });
    const second = await store.add("anthropic", oauth("token-b"), { identity: { identity: "b", label: "b@example.com" } });

    expect([first.outcome, second.outcome]).toEqual(["added", "added"]);
    expect(await store.list("anthropic")).toEqual([
      { id: "acct-1", label: "a@example.com", active: true },
      { id: "acct-2", label: "b@example.com", active: false },
    ]);
    expect((await credentials()).anthropic).toMatchObject({ access: "token-a" });
    expect(await store.list("openai-codex")).toEqual([]);
  });

  // A Google sign-in whose userinfo lookup failed is stored without an identity, and no limits check names it later.
  // Signing that account in again from its row, with Google answering this time, must refresh it, not add a twin.
  it("refreshes the chosen account that was stored without an identity when its new sign-in has one", async () => {
    await store.add("google-ai-ultra", oauth("expired"));

    const again = await store.add("google-ai-ultra", oauth("fresh"), { identity: { identity: "sub-1", label: "me@example.com" }, replaceAccountId: "acct-1" });

    expect(again).toEqual({ accountId: "acct-1", outcome: "refreshed" });
    expect(await store.list("google-ai-ultra")).toEqual([{ id: "acct-1", label: "me@example.com", active: true }]);
    expect((await credentials())["google-ai-ultra"]).toMatchObject({ access: "fresh" });
  });

  it("adds another account when the chosen one already belongs to someone else", async () => {
    await store.add("google-ai-ultra", oauth("a"), { identity: { identity: "sub-a", label: "a@example.com" } });

    const other = await store.add("google-ai-ultra", oauth("b"), { identity: { identity: "sub-b", label: "b@example.com" }, replaceAccountId: "acct-1" });

    expect(other.outcome).toBe("added");
    expect((await credentials())["google-ai-ultra"]).toMatchObject({ access: "a" });
  });

  it("refreshes the stored account when the same account signs in again", async () => {
    await store.add("anthropic", oauth("token-a"), { identity: { identity: "a", label: "a@example.com" } });
    await store.add("anthropic", oauth("token-b"), { identity: { identity: "b", label: "b@example.com" } });

    const again = await store.add("anthropic", oauth("token-b2"), { identity: { identity: "b", label: "b@example.com" } });

    expect(again).toEqual({ accountId: "acct-2", outcome: "refreshed" });
    expect(await store.list("anthropic")).toHaveLength(2);
    expect(await credentials()).toMatchObject({ anthropic: { access: "token-a" }, "anthropic#acct-2": { access: "token-b2" } });
  });

  it("recognizes a ChatGPT account by its token and names it without asking the provider", async () => {
    await store.add("openai-codex", oauth(codexToken("me@example.com")));
    const again = await store.add("openai-codex", oauth(codexToken("me@example.com")));
    const otherWorkspace = await store.add("openai-codex", oauth(codexToken("me@example.com", "ws-2")));

    expect(again.outcome).toBe("refreshed");
    expect(otherWorkspace.outcome).toBe("added");
    expect((await store.list("openai-codex")).map((account) => account.label)).toEqual(["me@example.com", "me@example.com"]);
  });

  it("switches the account a running SDK runtime uses, and keeps the other account's credential", async () => {
    await store.add("anthropic", oauth("token-a"), { identity: { identity: "a" } });
    await store.add("anthropic", oauth("token-b"), { identity: { identity: "b" } });
    const runtime = await ModelRuntime.create({ authPath, modelsPath: null, allowModelNetwork: false });
    expect(await tokenInUse(runtime)).toBe("token-a");

    await store.activate("anthropic", "acct-2");

    // No reload: the runtime a session already holds picks the new account up on its next request.
    expect(await tokenInUse(runtime)).toBe("token-b");
    expect(await credentials()).toMatchObject({ anthropic: { access: "token-b" }, "anthropic#acct-1": { access: "token-a" } });
    expect((await store.list("anthropic")).map((account) => [account.id, account.active])).toEqual([["acct-1", false], ["acct-2", true]]);

    await store.activate("anthropic", "acct-1");
    expect(await tokenInUse(runtime)).toBe("token-a");
    expect(Object.keys(await credentials()).sort()).toEqual(["anthropic", "anthropic#acct-2"]);
  });

  it("rejects switching to an account it does not store", async () => {
    await store.add("anthropic", oauth("token-a"), { identity: { identity: "a" } });
    await expect(store.activate("anthropic", "missing")).rejects.toThrow("Unknown anthropic account");
    expect((await credentials()).anthropic).toMatchObject({ access: "token-a" });
  });

  it("hands over to the next account when the one in use is removed, and signs out with the last", async () => {
    await store.add("anthropic", oauth("token-a"), { identity: { identity: "a" } });
    await store.add("anthropic", oauth("token-b"), { identity: { identity: "b" } });

    await store.remove("anthropic", "acct-1");
    expect(await store.list("anthropic")).toEqual([{ id: "acct-2", active: true }]);
    expect(await credentials()).toEqual({ anthropic: expect.objectContaining({ access: "token-b" }) });

    await store.remove("anthropic", "acct-2");
    expect(await store.list("anthropic")).toEqual([]);
    expect(await credentials()).toEqual({});
  });

  it("removes a waiting account without touching the one in use", async () => {
    await store.add("anthropic", oauth("token-a"), { identity: { identity: "a" } });
    await store.add("anthropic", oauth("token-b"), { identity: { identity: "b" } });

    await store.remove("anthropic", "acct-2");

    expect(await store.list("anthropic")).toEqual([{ id: "acct-1", active: true }]);
    expect(await credentials()).toEqual({ anthropic: expect.objectContaining({ access: "token-a" }) });
  });

  // parity: P19-115
  it("shows a user-given name and clears it with an empty one", async () => {
    await store.add("anthropic", oauth("token-a"), { identity: { identity: "a", label: "a@example.com" } });

    await store.rename("anthropic", "acct-1", "  Work  ");
    expect(await store.list("anthropic")).toEqual([{ id: "acct-1", label: "a@example.com", name: "Work", active: true }]);

    await store.rename("anthropic", "acct-1", " ");
    expect(await store.list("anthropic")).toEqual([{ id: "acct-1", label: "a@example.com", active: true }]);
  });

  it("reads and refreshes a waiting account's token on that account, wherever it sits", async () => {
    await store.add("anthropic", oauth("token-a"), { identity: { identity: "a" } });
    await store.add("anthropic", oauth("token-b"), { identity: { identity: "b" } });
    const waiting = store.credentialStore("anthropic", "acct-2");
    const runtime = await ModelRuntime.create({ credentials: waiting, modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    expect((await runtime.getAuth("anthropic"))?.auth.apiKey).toBe("token-b");

    await waiting.modify("anthropic", async () => oauth("token-b-refreshed"));
    expect(await credentials()).toMatchObject({ anthropic: { access: "token-a" }, "anthropic#acct-2": { access: "token-b-refreshed" } });

    await store.activate("anthropic", "acct-2");
    await waiting.modify("anthropic", async () => oauth("token-b-again"));
    expect(await credentials()).toMatchObject({ anthropic: { access: "token-b-again" }, "anthropic#acct-1": { access: "token-a" } });
    expect(await waiting.read("openai-codex")).toBeUndefined();
  });

  it("lists a stored credential again when the account list lost it", async () => {
    await store.add("anthropic", oauth("token-a"), { identity: { identity: "a" } });
    await store.add("anthropic", oauth("token-b"), { identity: { identity: "b" } });
    await writeFile(join(dir, "Auth", "accounts.json"), JSON.stringify({ version: 1, providers: {} }));

    const accounts = await store.list("anthropic");

    expect(accounts.filter((account) => account.active)).toHaveLength(1);
    expect(accounts.map((account) => account.id)).toContain("acct-2");
    expect(await credentials()).toMatchObject({ anthropic: { access: "token-a" }, "anthropic#acct-2": { access: "token-b" } });
  });

  describe("taking over the Pi CLI's credentials", () => {
    it("copies every credential once, and makes an existing sign-in the account in use", async () => {
      const legacy = join(dir, "pi-auth.json");
      await writeFile(legacy, JSON.stringify({ anthropic: oauth("pi-claude"), openrouter: { type: "api_key", key: "sk-or" } }));

      expect(await store.importFrom(legacy)).toEqual({ imported: 2, firstRun: true });

      expect(await credentials()).toMatchObject({ anthropic: { access: "pi-claude" }, openrouter: { type: "api_key", key: "sk-or" } });
      expect(await store.list("anthropic")).toEqual([{ id: "acct-1", importedFromPi: true, active: true }]);
      // Pi's own file is left as it was.
      expect(JSON.parse(await readFile(legacy, "utf8"))).toHaveProperty("anthropic");
    });

    it("stops calling an account taken from Pi once the user signs in to it in Picky", async () => {
      const legacy = join(dir, "pi-auth.json");
      await writeFile(legacy, JSON.stringify({ anthropic: oauth("pi-claude") }));
      await store.importFrom(legacy);

      await store.add("anthropic", oauth("own-sign-in"), { replaceAccountId: "acct-1" });

      expect(await store.list("anthropic")).toEqual([{ id: "acct-1", active: true }]);
      expect(await credentials()).toMatchObject({ anthropic: { access: "own-sign-in" } });
    });

    it("never takes a managed provider's sign-in a second time, but still picks up other providers", async () => {
      const legacy = join(dir, "pi-auth.json");
      await writeFile(legacy, JSON.stringify({ anthropic: oauth("pi-claude") }));
      await store.importFrom(legacy);
      await store.remove("anthropic", "acct-1");

      await writeFile(legacy, JSON.stringify({ anthropic: oauth("pi-claude-2"), "openai-codex": oauth(codexToken("me@example.com")), "github-copilot": oauth("copilot") }));
      expect(await store.importFrom(legacy)).toEqual({ imported: 1, firstRun: false });

      expect(Object.keys(await credentials())).toEqual(["github-copilot"]);
      expect(await store.list("anthropic")).toEqual([]);
    });

    it("starts empty when Pi was never signed in, and does not take a later Pi sign-in", async () => {
      const legacy = join(dir, "pi-auth.json");
      expect(await store.importFrom(legacy)).toEqual({ imported: 0, firstRun: true });

      await writeFile(legacy, JSON.stringify({ anthropic: oauth("pi-claude") }));
      expect(await store.importFrom(legacy)).toEqual({ imported: 0, firstRun: false });
      expect(await store.list("anthropic")).toEqual([]);
    });
  });

  it("points the SDK at Picky's file whatever agent directory a runtime names", async () => {
    const env: NodeJS.ProcessEnv = {};
    await usePickyCredentialFile({ appSupportDir: dir, importLegacy: false, env });
    expect(env[PI_AUTH_PATH_ENV]).toBe(pickyAuthPath(dir));

    await store.add("anthropic", oauth("token-a"), { identity: { identity: "a" } });
    const previous = process.env[PI_AUTH_PATH_ENV];
    process.env[PI_AUTH_PATH_ENV] = authPath;
    try {
      // What `createAgentSessionServices` does with the user's agent directory.
      const runtime = await ModelRuntime.create({ authPath: join(dir, "pi-agent", "auth.json"), modelsPath: null, allowModelNetwork: false });
      expect(await tokenInUse(runtime)).toBe("token-a");
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, PI_AUTH_PATH_ENV);
      else process.env[PI_AUTH_PATH_ENV] = previous;
    }
  });
});
