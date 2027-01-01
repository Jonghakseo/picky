import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AuthInteraction, AuthPrompt, Credential, Provider } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PiOAuthService, type PiOAuthRuntime } from "./pi-oauth-service.js";
import { ProviderAccountStore } from "./provider-account-store.js";

/** Credentials from the developer's shell would make "no account" untrue. */
beforeEach(() => {
  for (const name of Object.keys(process.env)) {
    if (/API_KEY|TOKEN|^AWS_|^AZURE_|^GOOGLE_|^GEMINI_|^ANTHROPIC_|^OPENAI_|COPILOT/.test(name)) vi.stubEnv(name, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const anthropicProvider = {
  id: "anthropic",
  name: "Anthropic",
  auth: { oauth: { name: "Anthropic OAuth" } },
} as unknown as Provider;

describe("PiOAuthService", () => {
  it("reads built-in provider status through the public ModelRuntime API", async () => {
    const agentDir = await mkdtemp(join(tmpdir(), "picky-pi-oauth-"));
    try {
      const service = new PiOAuthService({
        createRuntime: () => ModelRuntime.create({
          authPath: join(agentDir, "auth.json"),
          modelsPath: join(agentDir, "models.json"),
          allowModelNetwork: false,
        }),
      });

      await expect(service.status("anthropic")).resolves.toEqual({ configured: false });
      await expect(service.status("openai-codex")).resolves.toEqual({ configured: false });
      // Pi 1.9.0 adds the Google AI Ultra plan to every ModelRuntime with Pi's own Google client.
      await expect(service.status("google-ai-ultra")).resolves.toEqual({ configured: false });
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });

  it("deletes only the selected provider from the shared credential file", async () => {
    const agentDir = await mkdtemp(join(tmpdir(), "picky-pi-oauth-logout-"));
    const authPath = join(agentDir, "auth.json");
    const otherCredential = oauthCredential();
    try {
      await writeFile(authPath, JSON.stringify({ anthropic: oauthCredential(), "openai-codex": otherCredential }));
      const service = new PiOAuthService({
        createRuntime: () => ModelRuntime.create({
          authPath,
          modelsPath: join(agentDir, "models.json"),
          allowModelNetwork: false,
        }),
      });
      await expect(service.status("anthropic")).resolves.toEqual({ configured: true, source: "stored" });

      await service.logout("anthropic");

      expect(JSON.parse(await readFile(authPath, "utf8"))).toEqual({ "openai-codex": otherCredential });
      await expect(service.status("openai-codex")).resolves.toEqual({ configured: true, source: "stored" });
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });

  it("returns the effective fallback status after ModelRuntime logout", async () => {
    const runtime = fakeRuntime(async () => oauthCredential());
    runtime.getProviderAuthStatus.mockReturnValue({ configured: true, source: "environment", label: "API key" });
    const service = new PiOAuthService({ createRuntime: async () => runtime });

    await expect(service.logout("anthropic")).resolves.toEqual({
      configured: true,
      source: "environment",
      label: "API key",
    });

    expect(runtime.logout).toHaveBeenCalledWith("anthropic");
  });

  it("rejects logout while a login owns the provider", async () => {
    const owner = {};
    const prompts: string[] = [];
    const runtime = fakeRuntime(async (_providerId, _type, interaction) => {
      await interaction.prompt({ type: "manual_code", message: "Wait" });
      return oauthCredential();
    });
    const service = new PiOAuthService({ createRuntime: async () => runtime });
    const login = service.login({
      requestId: "login-then-logout",
      providerId: "anthropic",
      owner,
      onPrompt: (promptId) => prompts.push(promptId),
      onNotify: () => {},
    });
    await waitUntil(() => prompts.length === 1);

    await expect(service.logout("anthropic")).rejects.toThrow("login already in progress");

    service.cancel(owner, "login-then-logout");
    await expect(login).rejects.toThrow("cancelled");
  });

  it("rejects login while a logout owns the provider", async () => {
    let resolveLogout!: () => void;
    const logoutCompletion = new Promise<void>((resolve) => { resolveLogout = resolve; });
    const runtime = fakeRuntime(async () => oauthCredential(), async () => { await logoutCompletion; });
    const service = new PiOAuthService({ createRuntime: async () => runtime });
    const logout = service.logout("anthropic");
    await waitUntil(() => runtime.logout.mock.calls.length === 1);

    await expect(service.login({
      requestId: "logout-then-login",
      providerId: "anthropic",
      owner: {},
      onPrompt: () => {},
      onNotify: () => {},
    })).rejects.toThrow("logout already in progress");

    resolveLogout();
    await expect(logout).resolves.toEqual({ configured: false });
  });

  it("forwards provider prompts and notifications and persists the final status", async () => {
    const owner = {};
    const emittedPrompts: Array<{ promptId: string; prompt: AuthPrompt }> = [];
    const emittedNotifications: Parameters<AuthInteraction["notify"]>[0][] = [];
    const runtime = fakeRuntime(async (_providerId, _type, interaction) => {
      const method = await interaction.prompt({
        type: "select",
        message: "Choose a login method",
        options: [{ id: "browser", label: "Browser" }, { id: "device_code", label: "Device code" }],
      });
      expect(method).toBe("browser");
      interaction.notify({ type: "auth_url", url: "https://example.com/oauth" });
      return oauthCredential();
    });
    runtime.getProviderAuthStatus.mockReturnValue({ configured: true, source: "stored" });
    const service = new PiOAuthService({ createRuntime: async () => runtime });

    const login = service.login({
      requestId: "login-1",
      providerId: "anthropic",
      owner,
      onPrompt: (promptId, prompt) => emittedPrompts.push({ promptId, prompt }),
      onNotify: (event) => emittedNotifications.push(event),
    });

    await waitUntil(() => emittedPrompts.length === 1);
    service.answerPrompt({ owner, requestId: "login-1", promptId: emittedPrompts[0]!.promptId, value: "browser" });

    await expect(login).resolves.toEqual({ configured: true, source: "stored" });
    expect(emittedNotifications).toEqual([{ type: "auth_url", url: "https://example.com/oauth" }]);
    expect(runtime.login).toHaveBeenCalledWith("anthropic", "oauth", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it("rejects the pending provider prompt when the owning request is cancelled", async () => {
    const owner = {};
    let interactionSignal: AbortSignal | undefined;
    const prompts: string[] = [];
    const runtime = fakeRuntime(async (_providerId, _type, interaction) => {
      interactionSignal = interaction.signal;
      await interaction.prompt({ type: "manual_code", message: "Paste the redirect URL" });
      return oauthCredential();
    });
    const service = new PiOAuthService({ createRuntime: async () => runtime });

    const login = service.login({
      requestId: "login-cancel",
      providerId: "anthropic",
      owner,
      onPrompt: (promptId) => prompts.push(promptId),
      onNotify: () => {},
    });
    await waitUntil(() => prompts.length === 1);

    expect(service.cancel(owner, "login-cancel")).toBe(true);
    await expect(login).rejects.toThrow("cancelled");
    expect(interactionSignal?.aborted).toBe(true);
  });

  it("does not let another websocket answer or cancel an owned login", async () => {
    const owner = {};
    const intruder = {};
    const prompts: string[] = [];
    const runtime = fakeRuntime(async (_providerId, _type, interaction) => {
      await interaction.prompt({ type: "select", message: "Choose", options: [{ id: "browser", label: "Browser" }] });
      return oauthCredential();
    });
    const service = new PiOAuthService({ createRuntime: async () => runtime });
    const login = service.login({
      requestId: "login-owned",
      providerId: "anthropic",
      owner,
      onPrompt: (promptId) => prompts.push(promptId),
      onNotify: () => {},
    });
    await waitUntil(() => prompts.length === 1);

    expect(() => service.answerPrompt({ owner: intruder, requestId: "login-owned", promptId: prompts[0]!, value: "browser" }))
      .toThrow("owned by another client");
    expect(() => service.cancel(intruder, "login-owned")).toThrow("owned by another client");

    service.cancel(owner, "login-owned");
    await expect(login).rejects.toThrow("cancelled");
  });

  it("reserves a provider before runtime initialization and honors cancellation during initialization", async () => {
    const owner = {};
    const runtime = fakeRuntime(async () => oauthCredential());
    let resolveRuntime!: (runtime: PiOAuthRuntime) => void;
    const runtimeReady = new Promise<PiOAuthRuntime>((resolve) => { resolveRuntime = resolve; });
    const service = new PiOAuthService({ createRuntime: () => runtimeReady });

    const first = service.login({
      requestId: "login-initializing",
      providerId: "anthropic",
      owner,
      onPrompt: () => {},
      onNotify: () => {},
    });
    await expect(service.login({
      requestId: "login-racing",
      providerId: "anthropic",
      owner,
      onPrompt: () => {},
      onNotify: () => {},
    })).rejects.toThrow("already in progress");

    expect(service.cancel(owner, "login-initializing")).toBe(true);
    resolveRuntime(runtime);
    await expect(first).rejects.toThrow("cancelled");
    expect(runtime.login).not.toHaveBeenCalled();
  });

  it("enforces one active login per provider", async () => {
    const owner = {};
    const prompts: string[] = [];
    const runtime = fakeRuntime(async (_providerId, _type, interaction) => {
      await interaction.prompt({ type: "manual_code", message: "Wait" });
      return oauthCredential();
    });
    const service = new PiOAuthService({ createRuntime: async () => runtime });
    const first = service.login({
      requestId: "login-first",
      providerId: "anthropic",
      owner,
      onPrompt: (promptId) => prompts.push(promptId),
      onNotify: () => {},
    });
    await waitUntil(() => prompts.length === 1);

    await expect(service.login({
      requestId: "login-second",
      providerId: "anthropic",
      owner,
      onPrompt: () => {},
      onNotify: () => {},
    })).rejects.toThrow("already in progress");

    service.cancel(owner, "login-first");
    await expect(first).rejects.toThrow("cancelled");
  });

  it("retires the runtime an account change replaced and settles the token writes of both before exit", async () => {
    const writes: Array<() => void> = [];
    const runtimes = [0, 1].map(() => {
      const runtime = fakeRuntime(async () => oauthCredential());
      // Starting a runtime refreshes an expiring token; the write lasts until the test ends it.
      const write = new Promise<void>((resolve) => writes.push(resolve));
      return Object.assign(runtime, { settleCredentialWrites: vi.fn(() => write), dispose: vi.fn(() => write) });
    });
    let created = 0;
    const service = new PiOAuthService({
      createRuntime: async () => runtimes[created++]!,
      accounts: {
        store: { list: async () => [], add: async () => ({ accountId: "a", outcome: "added" }), activate: async () => {}, remove: async () => {}, rename: async () => {} },
      },
    });

    await service.renameAccount("anthropic", "acct-1", "Work");
    expect(created).toBe(1);
    await service.renameAccount("anthropic", "acct-1", "Personal");
    expect(created).toBe(2);

    let settled = false;
    const settling = service.settleCredentialWrites().then(() => { settled = true; });
    writes[1]!();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    writes[0]!();
    await settling;
    // The replaced runtime must start no new refresh of the old account's token (Pi's ModelRuntime.dispose).
    expect(runtimes.map((runtime) => runtime.dispose.mock.calls.length)).toEqual([1, 0]);
    expect(runtimes[1]!.settleCredentialWrites).toHaveBeenCalled();
  });
  it("still waits at exit for the token write of a replaced runtime whose disposal failed", async () => {
    let finishWrite!: () => void;
    const write = new Promise<void>((resolve) => { finishWrite = resolve; });
    const replaced = Object.assign(fakeRuntime(async () => oauthCredential()), {
      settleCredentialWrites: vi.fn(() => write),
      dispose: vi.fn(async () => { throw new Error("refresh failed while disposing"); }),
    });
    const runtimes = [replaced, fakeRuntime(async () => oauthCredential())];
    let created = 0;
    const service = new PiOAuthService({
      createRuntime: async () => runtimes[created++]!,
      accounts: {
        store: { list: async () => [], add: async () => ({ accountId: "a", outcome: "added" }), activate: async () => {}, remove: async () => {}, rename: async () => {} },
      },
    });
    await service.renameAccount("anthropic", "acct-1", "Work");
    await service.renameAccount("anthropic", "acct-1", "Personal");

    let settled = false;
    const settling = service.settleCredentialWrites().then(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(replaced.dispose).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    finishWrite();
    await settling;
    expect(replaced.settleCredentialWrites).toHaveBeenCalled();
  });
});

describe("PiOAuthService with stored accounts", () => {
  async function accountsHarness() {
    const dir = await mkdtemp(join(tmpdir(), "picky-pi-oauth-accounts-"));
    const authPath = join(dir, "auth.json");
    let ids = 0;
    const store = new ProviderAccountStore({ authPath, accountsPath: join(dir, "accounts.json"), newId: () => `acct-${++ids}` });
    /** The account the browser is signed in to: what the next sign-in returns. */
    const browser = { account: "a" };
    const changed = vi.fn();
    const loginRuntimes: Array<ReturnType<typeof fakeRuntime>> = [];
    const service = new PiOAuthService({
      createRuntime: () => ModelRuntime.create({ authPath, modelsPath: null, allowModelNetwork: false }),
      accounts: {
        store,
        createLoginRuntime: async () => {
          const runtime = fakeRuntime(async () => ({ ...oauthCredential(), access: `token-${browser.account}-${Date.now()}-${Math.random()}`, expires: Date.now() + 3_600_000 }));
          loginRuntimes.push(runtime);
          return runtime;
        },
        identify: async () => browser.account === "unknown" ? undefined : { identity: browser.account, label: `${browser.account}@example.com` },
        onChanged: changed,
      },
    });
    const signIn = (requestId: string, accountId?: string) => service.login({ requestId, providerId: "anthropic", accountId, owner: {}, onPrompt: () => {}, onNotify: () => {} });
    const stored = async () => JSON.parse(await readFile(authPath, "utf8")) as Record<string, { access: string }>;
    return { dir, authPath, service, browser, changed, signIn, stored, loginRuntimes };
  }

  it("does not store a sign-in that was cancelled while the provider was asked who it is", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-pi-oauth-late-"));
    const authPath = join(dir, "auth.json");
    const store = new ProviderAccountStore({ authPath, accountsPath: join(dir, "accounts.json") });
    let identified!: () => void;
    const asked = new Promise<void>((resolve) => { identified = resolve; });
    let answer!: () => void;
    const service = new PiOAuthService({
      createRuntime: () => ModelRuntime.create({ authPath, modelsPath: null, allowModelNetwork: false }),
      accounts: {
        store,
        createLoginRuntime: async () => fakeRuntime(async () => oauthCredential()),
        identify: () => { identified(); return new Promise((resolve) => { answer = () => resolve({ identity: "a" }); }); },
      },
    });
    const owner = {};
    try {
      const login = service.login({ requestId: "late", providerId: "anthropic", owner, onPrompt: () => {}, onNotify: () => {} });
      await asked;
      service.cancel(owner, "late");
      await service.logout("anthropic");
      answer();
      await expect(login).rejects.toThrow("cancelled");
      expect(await store.list("anthropic")).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("adds a second account beside the one in use instead of replacing it", async () => {
    const { dir, browser, changed, signIn, stored, loginRuntimes } = await accountsHarness();
    try {
      await expect(signIn("first")).resolves.toMatchObject({ configured: true, signIn: { accountId: "acct-1", outcome: "added" } });
      const inUse = (await stored()).anthropic!.access;

      browser.account = "b";
      const second = await signIn("second");

      expect(second.signIn).toEqual({ accountId: "acct-2", outcome: "added" });
      expect(second.accounts).toEqual([
        { id: "acct-1", label: "a@example.com", active: true },
        { id: "acct-2", label: "b@example.com", active: false },
      ]);
      expect((await stored()).anthropic!.access).toBe(inUse);
      expect(changed).toHaveBeenCalledTimes(2);
      // Each sign-in ran on a runtime of its own, retired when it ended.
      expect(loginRuntimes.map((runtime) => (runtime.dispose as ReturnType<typeof vi.fn>).mock.calls.length)).toEqual([1, 1]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refreshes the listed account when the browser signs in to one Picky already stores", async () => {
    const { dir, browser, signIn } = await accountsHarness();
    try {
      await signIn("first");
      browser.account = "b";
      await signIn("second");

      const again = await signIn("third");

      expect(again.signIn).toEqual({ accountId: "acct-2", outcome: "refreshed" });
      expect(again.accounts).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("signs the chosen account in again when the provider cannot say who signed in", async () => {
    const { dir, browser, signIn, stored } = await accountsHarness();
    try {
      await signIn("first");
      browser.account = "b";
      await signIn("second");
      const expired = (await stored())["anthropic#acct-2"]!.access;

      browser.account = "unknown";
      const again = await signIn("again", "acct-2");

      expect(again.signIn).toEqual({ accountId: "acct-2", outcome: "refreshed" });
      expect((await stored())["anthropic#acct-2"]!.access).not.toBe(expired);
      expect(again.accounts).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("switches the account in use and reports it", async () => {
    const { dir, service, browser, signIn, stored } = await accountsHarness();
    try {
      await signIn("first");
      browser.account = "b";
      await signIn("second");
      const waiting = (await stored())["anthropic#acct-2"]!.access;

      const status = await service.switchAccount("anthropic", "acct-2");

      expect(status).toMatchObject({ configured: true, source: "stored" });
      expect(status.accounts?.map((account) => [account.id, account.active])).toEqual([["acct-1", false], ["acct-2", true]]);
      expect((await stored()).anthropic!.access).toBe(waiting);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("lets a session started after a switch use the new account while a status check overlaps the switch", async () => {
    const { dir, authPath, service, browser, signIn, stored } = await accountsHarness();
    try {
      await signIn("first");
      browser.account = "b";
      await signIn("second");
      const waiting = (await stored())["anthropic#acct-2"]!.access;

      // The switch retires the status runtime that the overlapping check is still using.
      const [during, switched] = await Promise.all([service.status("anthropic"), service.switchAccount("anthropic", "acct-2")]);
      expect(during).toMatchObject({ configured: true });
      expect(switched.accounts?.find((account) => account.active)?.id).toBe("acct-2");

      // /new gives the session a new model runtime over the same credential file.
      const session = await ModelRuntime.create({ authPath, modelsPath: null, allowModelNetwork: false });
      try {
        expect((await session.getAuth("anthropic"))?.auth.apiKey).toBe(waiting);
      } finally {
        await session.dispose();
      }
      await expect(service.status("anthropic")).resolves.toMatchObject({ configured: true, accounts: [{ id: "acct-1", active: false }, { id: "acct-2", active: true }] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("removes one account, and reports the provider signed out once none is left", async () => {
    const { dir, service, browser, signIn } = await accountsHarness();
    try {
      await signIn("first");
      browser.account = "b";
      await signIn("second");

      const afterWaiting = await service.logout("anthropic", "acct-2");
      expect(afterWaiting).toMatchObject({ configured: true, accounts: [{ id: "acct-1", active: true }] });

      await expect(service.logout("anthropic")).resolves.toEqual({ configured: false, accounts: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("shows a renamed account under its new name", async () => {
    const { dir, service, signIn } = await accountsHarness();
    try {
      await signIn("first");
      const status = await service.renameAccount("anthropic", "acct-1", "Personal");
      expect(status.accounts).toEqual([{ id: "acct-1", label: "a@example.com", name: "Personal", active: true }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

function fakeRuntime(
  login: PiOAuthRuntime["login"],
  logout: PiOAuthRuntime["logout"] = async () => {}
): PiOAuthRuntime & {
  getProviderAuthStatus: ReturnType<typeof vi.fn>;
  login: ReturnType<typeof vi.fn>;
  logout: ReturnType<typeof vi.fn>;
} {
  return {
    getProvider: vi.fn(() => anthropicProvider),
    getProviderAuthStatus: vi.fn(() => ({ configured: false })),
    login: vi.fn(login),
    logout: vi.fn(logout),
    settleCredentialWrites: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
  } as unknown as PiOAuthRuntime & {
    getProviderAuthStatus: ReturnType<typeof vi.fn>;
    login: ReturnType<typeof vi.fn>;
    logout: ReturnType<typeof vi.fn>;
  };
}

function oauthCredential(): Credential {
  return { type: "oauth", access: "access", refresh: "refresh", expires: Date.now() + 60_000 };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("condition not reached");
}
