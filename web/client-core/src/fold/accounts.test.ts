/** The accounts through a page, on a scripted Host: `PickyPiOAuthLoginControllerTests`, `...CancellationTests` and `PickyProviderAccountsTests`. */
import { describe, expect, it } from "vitest";
import { fakeHost, listed, run, settled, startCore, state } from "../testing/core-page";
import { until, type SentCommand } from "../testing/fake-host";
import { FakeShell } from "../testing/fake-shell";

const PAGE = "https://example.com/oauth";
const account = (id: string, active: boolean, more = {}) => ({ id, label: `${id}@example.com`, active, ...more });
const two = [account("a", true), account("b", false, { name: "Work" })];

/** A daemon that keeps `accounts` and leaves a sign-in open until the test ends it. */
async function accountsCore(accounts: ReturnType<typeof account>[] = [], options: { silent?: string; daemons?: number } = {}) {
  const host = await fakeHost();
  const shell = new FakeShell();
  let reply!: (frame: Record<string, unknown>) => void;
  const held = { accounts, refuses: undefined as string | undefined };
  const statusFor = ({ id, providerId }: SentCommand, more = {}) => {
    const own = providerId === "anthropic" ? held.accounts : [];
    return { type: "piOAuthStatus", requestId: id, providerId, configured: own.length > 0, ...(own.length > 0 ? { source: "stored" } : {}), accounts: own, ...more };
  };
  host.answer = (command, answer) => {
    reply = answer;
    if (command.type === options.silent) return "handled";
    if (command.type === "signInPiOAuth") return "handled";
    if (command.type === "reloadPiAuthentication") {
      const daemons = options.daemons ?? 2;
      answer({ type: "commandFanout", commandId: command.id, daemonCount: daemons });
      for (let index = 0; index < daemons; index += 1) answer({ type: "piAuthenticationReloaded", requestId: command.id, reloadedHandleCount: 1 });
      return undefined;
    }
    if (!/PiOAuth(Status|Account)?$/.test(command.type) || command.type === "cancelPiOAuth") return undefined;
    if (held.refuses !== undefined) {
      answer({ type: "error", commandId: command.id, code: "failed", message: held.refuses });
      return "handled";
    }
    if (command.type === "switchPiOAuthAccount") held.accounts = held.accounts.map((each) => ({ ...each, active: each.id === command.accountId }));
    if (command.type === "renamePiOAuthAccount") held.accounts = held.accounts.map((each) => (each.id === command.accountId ? { ...each, name: String(command.name) } : each));
    if (command.type === "signOutPiOAuth") held.accounts = held.accounts.filter(({ id }) => id !== command.accountId);
    answer(statusFor(command));
    return undefined;
  };
  const page = startCore(host, { shell });
  page.client.subscribe("accounts", () => {});
  await listed(page);
  const signIns = () => host.commandsOf("signInPiOAuth");
  return {
    host, page, shell, held, signIns,
    say: (frame: Record<string, unknown>) => reply(frame),
    provider: (id: "anthropic" | "openai-codex" | "google-ai-ultra" = "anthropic") => state(page, "accounts").providers[id],
    login: async (count = 1) => {
      await until("the daemon was asked", () => signIns().length === count);
      return signIns()[count - 1]!;
    },
    finish: (command: SentCommand, more = {}) => {
      reply(statusFor(command, more));
      reply({ type: "ack", commandId: command.id });
    },
  };
}
const url = ({ id, providerId }: SentCommand, more = {}) => ({ type: "piOAuthUrlRequested", requestId: id, providerId, url: PAGE, ...more });
const prompt = ({ id, providerId }: SentCommand, more = {}) => ({ type: "piOAuthPromptRequested", requestId: id, providerId, promptId: "p1", promptType: "select", message: "How?", options: [{ id: "browser", label: "Browser" }, { id: "device_code", label: "Code" }], ...more });

describe("what is connected", () => {
  // parity: P19-103, P19-117
  it("is asked for every provider without a sign-in, and never says Pi's own word for a saved one", async () => {
    const { host, page, provider } = await accountsCore(two);
    expect(provider().status.kind).toBe("unknown");
    await run(page, "accounts.refresh", {});
    expect(host.commandsOf("getPiOAuthStatus").map(({ providerId }) => providerId)).toEqual(["openai-codex", "anthropic", "google-ai-ultra"]);
    expect([provider(), provider("openai-codex").status]).toEqual([{ status: { kind: "configured" }, accounts: two }, { kind: "notConfigured" }]);
    expect(host.commandsOf("signInPiOAuth")).toEqual([]);
  });

  // parity: P19-104
  it("fails after five seconds without an answer, and at once with the connection", async () => {
    const { host, page, provider } = await accountsCore([], { silent: "getPiOAuthStatus" });
    const asked = Date.now();
    await run(page, "accounts.refresh", { provider: "anthropic" });
    expect(Date.now() - asked).toBeGreaterThan(4_900);
    expect(provider().status).toEqual({ kind: "failed", failure: { kind: "timedOut" } });
    const lost = run(page, "accounts.refresh", { provider: "anthropic" });
    await until("it was asked again", () => host.commandsOf("getPiOAuthStatus").length === 2);
    host.dropClients();
    await lost;
    expect(provider().status).toEqual({ kind: "failed", failure: { kind: "disconnected" } });
  }, 15_000);
});

describe("a sign-in", () => {
  // parity: P19-105, P19-110, P22-248
  it('"signInOpensTheBrowserAnswersBrowserSelectionAndReloadsEveryDaemon"', async () => {
    const { host, page, shell, held, provider, login, say, finish } = await accountsCore();
    const lookups = () => host.commandsOf("listMainAgentModels").length;
    const before = lookups();
    const signedIn = page.client.command("accounts.signIn", { provider: "anthropic" });
    const command = await login();
    say(prompt(command));
    say(url(command));
    say(prompt(command, { promptId: "p2", promptType: "manual_code" }));
    await until("the page opened", () => shell.calls.length === 1);
    expect(shell.calls).toEqual([["openUrl", PAGE]]);
    // Longer than any other command may take (`FAST` gives those 300 ms).
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(host.commandsOf("answerPiOAuthPrompt")).toMatchObject([{ requestId: command.id, promptId: "p1", value: "browser" }]);
    expect(provider().status).toEqual({ kind: "signingIn", method: "browser" });
    held.accounts = [account("a", true)];
    finish(command, { signIn: { accountId: "a", outcome: "added" } });
    expect(await signedIn).toEqual({ ok: true, value: null });
    expect(provider()).toEqual({ status: { kind: "configured" }, accounts: held.accounts });
    expect(host.commandsOf("reloadPiAuthentication")).toHaveLength(1);
    await until("the models are read again", () => lookups() === before + 1);
  });

  // parity: P19-106
  it('"browserFailureCancelsTheDaemonLogin", and so does an address no browser takes', async () => {
    const { host, page, shell, provider, login, say } = await accountsCore();
    shell.fails = "no browser";
    const first = page.client.command("accounts.signIn", { provider: "anthropic" });
    const command = await login();
    say(url(command));
    expect(await first).toMatchObject({ ok: false, error: { code: "browserNotOpened", message: PAGE } });
    expect(provider().status).toEqual({ kind: "failed", failure: { kind: "browserNotOpened", detail: PAGE } });
    const second = page.client.command("accounts.signIn", { provider: "anthropic" });
    const next = await login(2);
    say(url(next, { url: "file:///etc/passwd" }));
    expect(await second).toMatchObject({ ok: false, error: { code: "invalidUrl", message: "file:///etc/passwd" } });
    await until("the daemon gave both up", () => host.commandsOf("cancelPiOAuth").length === 2);
    expect(host.commandsOf("cancelPiOAuth").map(({ requestId }) => requestId)).toEqual([command.id, next.id]);
  });

  // parity: P19-107, P19-108, P22-248
  it('"deviceCodeSignInShowsTheCodeWithoutOpeningTheBrowserUntilTheDaemonCompletes", "deviceCodeSignInFailsWhenTheDaemonSendsNoUserCode"', async () => {
    const { host, page, shell, provider, login, say } = await accountsCore();
    const first = page.client.command("accounts.signIn", { provider: "openai-codex", method: "deviceCode" });
    const command = await login();
    say(prompt(command));
    say(url(command, { userCode: "ABCD-1234" }));
    await until("the code shows", () => "code" in provider("openai-codex").status);
    expect(provider("openai-codex").status).toEqual({ kind: "signingIn", method: "deviceCode", code: { userCode: "ABCD-1234", url: PAGE } });
    expect(host.commandsOf("answerPiOAuthPrompt")).toMatchObject([{ value: "device_code" }]);
    await run(page, "accounts.cancelSignIn", { provider: "openai-codex" });
    await first;
    const second = page.client.command("accounts.signIn", { provider: "openai-codex", method: "deviceCode" });
    say(url(await login(2)));
    expect(await second).toMatchObject({ ok: false, error: { code: "codeMissing" } });
    expect(provider("openai-codex").status).toEqual({ kind: "failed", failure: { kind: "codeMissing" } });
    expect(shell.calls).toEqual([]);
    expect(await page.client.command("accounts.signIn", { provider: "anthropic", method: "deviceCode" })).toMatchObject({ ok: false, error: { code: "codeUnavailable" } });
  });

  // parity: P19-108
  it('"browserSignInStillOpensTheBrowserWhenTheDaemonAlsoSendsAUserCode"', async () => {
    const { page, shell, provider, login, say } = await accountsCore();
    void page.client.command("accounts.signIn", { provider: "openai-codex" });
    say(url(await login(), { userCode: "ABCD-1234" }));
    await until("the page opened", () => shell.calls.length === 1);
    await settled(page);
    expect(provider("openai-codex").status).toEqual({ kind: "signingIn", method: "browser" });
  });

  // parity: P19-109
  it('"cancelledDeviceCodeAttemptCannotShowItsCodeDuringTheNextAttempt", "cancellingReconnectRechecksStoredAuthAndIgnoresOldCompletion"', async () => {
    const { host, page, held, provider, login, say, finish } = await accountsCore([account("a", true)]);
    await run(page, "accounts.refresh", {});
    const cancelled = page.client.command("accounts.signIn", { provider: "anthropic" });
    const old = await login();
    await run(page, "accounts.cancelSignIn", { provider: "anthropic" });
    expect(await cancelled).toMatchObject({ ok: false, error: { code: "cancelled" } });
    await settled(page);
    expect(host.commandsOf("cancelPiOAuth")).toMatchObject([{ requestId: old.id }]);
    await until("it was checked again", () => host.commandsOf("getPiOAuthStatus").filter(({ providerId }) => providerId === "anthropic").length === 2);
    held.accounts = two;
    finish(old, { signIn: { accountId: "b", outcome: "added" } });
    await until("it is settled", () => provider().status.kind === "configured");
    expect(provider().accounts).toEqual([account("a", true)]);

    const code = page.client.command("accounts.signIn", { provider: "openai-codex", method: "deviceCode" });
    const first = await login(2);
    await run(page, "accounts.cancelSignIn", { provider: "openai-codex" });
    await code;
    void page.client.command("accounts.signIn", { provider: "openai-codex", method: "deviceCode" });
    const second = await login(3);
    say(url(first, { userCode: "STALE-1" }));
    await settled(page);
    expect(provider("openai-codex").status).toEqual({ kind: "signingIn", method: "deviceCode" });
    say(url(second, { userCode: "FRESH-2" }));
    await until("the code shows", () => "code" in provider("openai-codex").status);
    expect(provider("openai-codex").status).toMatchObject({ code: { userCode: "FRESH-2" } });
  });

  // parity: P26-066
  it("whose page is opened again starts over in the same way, for the same account", async () => {
    const { host, page, shell, login, say } = await accountsCore(two);
    await run(page, "accounts.refresh", {});
    void page.client.command("accounts.signIn", { provider: "anthropic", accountId: "b" });
    const first = await login();
    say(url(first));
    await until("the page opened", () => shell.calls.length === 1);
    await run(page, "accounts.reopenSignIn", { provider: "anthropic" });
    const second = await login(2);
    expect(host.commandsOf("cancelPiOAuth")).toMatchObject([{ requestId: first.id }]);
    expect(second).toMatchObject({ providerId: "anthropic", accountId: "b" });
    say(prompt(second));
    say(url(second));
    await until("the page opened again", () => shell.calls.length === 2);
    expect(host.commandsOf("answerPiOAuthPrompt")).toMatchObject([{ requestId: second.id, value: "browser" }]);
  });
});

describe("what a sign-in asks and tells", () => {
  // parity: P19-114, P22-247
  it('"addingAnAccountThatIsAlreadyListedSaysSoInsteadOfListingItTwice"', async () => {
    const { page, held, provider, login, finish } = await accountsCore(two);
    await run(page, "accounts.refresh", {});
    const signIn = { accountId: "b", outcome: "refreshed" };
    const added = page.client.command("accounts.signIn", { provider: "anthropic" });
    finish(await login(), { signIn });
    await added;
    expect(provider().notice).toEqual({ kind: "alreadyConnected", accountId: "b" });
    const another = page.client.command("accounts.signIn", { provider: "anthropic" });
    held.accounts = [...two, account("c", false)];
    finish(await login(2), { signIn: { accountId: "c", outcome: "added" } });
    await another;
    expect([provider().accounts.map(({ id }) => id), provider().notice]).toEqual([["a", "b", "c"], undefined]);
    const again = page.client.command("accounts.signIn", { provider: "anthropic", accountId: "b" });
    finish(await login(3), { signIn });
    await again;
    expect(provider()).toEqual({ status: { kind: "configured" }, accounts: held.accounts });
  });

  // parity: P22-248
  it("never asks the user for text or a secret: both prompts are cancelled, and the sign-in goes on", async () => {
    const { host, page, provider, login, say } = await accountsCore();
    void page.client.command("accounts.signIn", { provider: "anthropic" });
    const command = await login();
    say(prompt(command, { promptId: "t", promptType: "text" }));
    say(prompt(command, { promptId: "s", promptType: "secret" }));
    await until("both were answered", () => host.commandsOf("answerPiOAuthPrompt").length === 2);
    expect(host.commandsOf("answerPiOAuthPrompt").map(({ promptId, cancelled, value }) => [promptId, cancelled, value])).toEqual([["t", true, undefined], ["s", true, undefined]]);
    await settled(page);
    expect(provider().status).toEqual({ kind: "signingIn", method: "browser" });
  });
});

describe("several accounts", () => {
  // parity: P25-182
  it("can be switched from the plan limits before the list was read once", async () => {
    const { host, page, provider } = await accountsCore(two);
    expect(provider().accounts).toEqual([]);
    await run(page, "accounts.switch", { provider: "anthropic", accountId: "b" });
    expect(host.commandsOf("switchPiOAuthAccount")).toMatchObject([{ providerId: "anthropic", accountId: "b" }]);
    expect(provider().accounts.map(({ id, active }) => [id, active])).toEqual([["a", false], ["b", true]]);
  });

  // parity: P19-112
  it('"switchingMovesTheAccountInUseSaysSoAndAsksForFreshLimits", "choosingTheAccountAlreadyInUseOrAnUnknownOneSendsNothing"', async () => {
    const { host, page, provider } = await accountsCore(two);
    await run(page, "accounts.refresh", {});
    await run(page, "accounts.switch", { provider: "anthropic", accountId: "a" });
    await run(page, "accounts.switch", { provider: "anthropic", accountId: "gone" });
    expect(host.commandsOf("switchPiOAuthAccount")).toEqual([]);
    await run(page, "accounts.switch", { provider: "anthropic", accountId: "b" });
    expect(provider()).toMatchObject({ status: { kind: "configured" }, notice: { kind: "switched", accountId: "b" }, accounts: [{ id: "a", active: false }, { id: "b", active: true }] });
    expect(provider()).not.toHaveProperty("switchingTo");
    expect(host.commandsOf("reloadPiAuthentication"), "every conversation reads it with its next request").toEqual([]);
  });

  // parity: P19-113
  it('"aFailedSwitchKeepsTheAccountsOnScreenAndSaysWhy", and a failed rename does too', async () => {
    const { page, held, provider } = await accountsCore(two);
    await run(page, "accounts.refresh", {});
    held.refuses = "Unknown anthropic account: b";
    const failed = { status: { kind: "configured" }, accounts: two, notice: { kind: "failed", failure: { kind: "service", detail: held.refuses } } };
    expect(await page.client.command("accounts.switch", { provider: "anthropic", accountId: "b" })).toMatchObject({ ok: false, error: { code: "service", message: held.refuses } });
    expect(provider()).toEqual(failed);
    held.refuses = undefined;
    await run(page, "accounts.switch", { provider: "anthropic", accountId: "b" });
    held.refuses = "The name is too long";
    await page.client.command("accounts.rename", { provider: "anthropic", accountId: "b", name: "x" });
    expect(provider()).toMatchObject({ status: { kind: "configured" }, notice: { kind: "failed", failure: { detail: "The name is too long" } }, accounts: [{ id: "a" }, { id: "b" }] });
  });

  // parity: P19-115, P19-116
  it('"removingOneAccountAndRenamingOneNameThatAccount"', async () => {
    const { host, page, provider } = await accountsCore(two);
    await run(page, "accounts.refresh", {});
    await run(page, "accounts.rename", { provider: "anthropic", accountId: "a", name: "Personal" });
    expect(host.commandsOf("renamePiOAuthAccount")).toMatchObject([{ accountId: "a", name: "Personal" }]);
    await run(page, "accounts.signOut", { provider: "anthropic", accountId: "b" });
    expect(host.commandsOf("signOutPiOAuth")).toMatchObject([{ accountId: "b" }]);
    expect(host.commandsOf("reloadPiAuthentication")).toHaveLength(1);
    expect(provider().accounts).toMatchObject([{ id: "a", name: "Personal" }]);
  });

  // parity: P19-118
  it("take no other action while a sign-in runs, and each action clears the line of the one before", async () => {
    const { host, page, provider, login } = await accountsCore(two);
    await run(page, "accounts.refresh", {});
    await run(page, "accounts.switch", { provider: "anthropic", accountId: "b" });
    void page.client.command("accounts.signIn", { provider: "anthropic" });
    await login();
    await settled(page);
    expect(provider()).not.toHaveProperty("notice");
    const busy = { ok: false, error: { code: "busy" } };
    expect(await page.client.command("accounts.signIn", { provider: "anthropic" })).toMatchObject(busy);
    expect(await page.client.command("accounts.signOut", { provider: "anthropic", accountId: "a" })).toMatchObject(busy);
    expect(await page.client.command("accounts.switch", { provider: "anthropic", accountId: "a" })).toMatchObject(busy);
    expect(await page.client.command("accounts.rename", { provider: "anthropic", accountId: "a", name: "x" })).toMatchObject(busy);
    await run(page, "accounts.refresh", { provider: "anthropic" });
    expect([provider().status.kind, host.commandsOf("signInPiOAuth").length, host.commandsOf("signOutPiOAuth").length, host.commandsOf("switchPiOAuthAccount").length]).toEqual(["signingIn", 1, 0, 1]);
  });
});
