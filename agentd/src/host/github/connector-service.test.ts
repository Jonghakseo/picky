import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GithubConnectorService, GithubConnectorError, type GithubConnectorClient, type GithubConnectorDeps } from "./connector-service.js";
import type { GhAuthReading } from "./gh-auth-policy.js";
import { GhInstallError, type GhInstallProgress } from "./gh-installer.js";
import type { GhPassedOver, GhTool } from "./gh-locator.js";
import type { GhLoginOutcome, GhLoginRun, LoginPurpose } from "./gh-login.js";
import type { GithubConnectorSnapshot } from "./protocol.js";
import type { Throttle } from "./rate-limit-policy.js";
import { MemoryGithubWatchStore } from "./watch-store.js";

const NOW = Date.parse("2026-11-02T05:00:00.000Z");
const PINNED = "2.103.3";
const brew: GhTool = { path: "/opt/homebrew/bin/gh", source: "homebrew", version: "2.99.0" };
const connected: GhAuthReading = { kind: "connected", login: "octocat", scopes: ["gist", "read:org", "repo"] };

interface Harness {
  service: GithubConnectorService;
  store: MemoryGithubWatchStore;
  seen: GithubConnectorSnapshot[];
  client: GithubConnectorClient;
  world: { tool: GhTool | undefined; passedOver?: GhPassedOver; auth: GhAuthReading; throttle: Throttle };
  install: { calls: number; progress: (progress: GhInstallProgress) => void; finish: (tool?: GhTool) => void; fail: (error: Error) => void };
  login: { purposes: LoginPurpose[]; prompt: (code: string) => void; end: (outcome: GhLoginOutcome) => void; cancelled: number };
  last: () => GithubConnectorSnapshot;
  /** The next status read takes the login as it is now and answers only when the returned function is called. */
  holdAuth: () => () => void;
}

/** Every outside effect is a fake the test drives: `gh` lookup, the status, the download, the login, the clock. */
function harness(initial: { tool?: GhTool; passedOver?: GhPassedOver; auth?: GhAuthReading } = {}): Harness {
  const store = new MemoryGithubWatchStore();
  let held: Promise<void> | undefined;
  const holdAuth = (): (() => void) => {
    let release: () => void = () => {};
    held = new Promise((resolve) => { release = () => { held = undefined; resolve(); }; });
    return release;
  };
  const world: Harness["world"] = { tool: initial.tool, ...(initial.passedOver ? { passedOver: initial.passedOver } : {}), auth: initial.auth ?? connected, throttle: { mode: "normal" } as Throttle };
  let progress: (progress: GhInstallProgress) => void = () => {};
  let finishInstall: () => void = () => {};
  let failInstall: (error: Error) => void = () => {};
  const install = { calls: 0, progress: (entry: GhInstallProgress) => progress(entry), finish: (tool?: GhTool) => { world.tool = tool ?? { path: "/support/Tools/gh/2.103.3/bin/gh", source: "picky", version: PINNED }; finishInstall(); }, fail: (error: Error) => failInstall(error) };
  let endLogin: (outcome: GhLoginOutcome) => void = () => {};
  let promptHandler: (prompt: { code?: string; url?: string }) => void = () => {};
  const login = { purposes: [] as LoginPurpose[], prompt: (code: string) => promptHandler({ code, url: "https://github.com/login/device" }), end: (outcome: GhLoginOutcome) => endLogin(outcome), cancelled: 0 };
  const deps: GithubConnectorDeps = {
    store,
    locate: async () => ({ tool: world.tool, ...(world.passedOver ? { passedOver: world.passedOver } : {}) }),
    readAuth: async () => {
      const reading = world.auth;
      await held;
      return reading;
    },
    installer: {
      pinnedVersion: PINNED,
      install: ({ signal, onProgress }) =>
        new Promise((resolve, reject) => {
          install.calls += 1;
          progress = onProgress;
          finishInstall = () => resolve({ version: PINNED, binaryPath: "/support/Tools/gh/2.103.3/bin/gh" });
          failInstall = reject;
          signal.addEventListener("abort", () => reject(new GhInstallError("cancelled", "cancelled")));
        }),
    },
    startLogin: (_tool, purpose, onPrompt) => {
      login.purposes.push(purpose);
      promptHandler = onPrompt;
      const done = new Promise<GhLoginOutcome>((resolve) => { endLogin = resolve; });
      const run: GhLoginRun = { cancel: () => { login.cancelled += 1; endLogin({ kind: "cancelled" }); }, done };
      return run;
    },
    throttle: () => world.throttle,
    now: () => Date.now(),
  };
  const service = new GithubConnectorService(deps);
  const seen: GithubConnectorSnapshot[] = [];
  const client: GithubConnectorClient = { sendGithubConnector: (snapshot) => seen.push(snapshot) };
  return { service, store, seen, client, world, install, login, last: () => seen.at(-1) as GithubConnectorSnapshot, holdAuth };
}

// Everything is faked and resolves in microtasks, so a fixed number of turns is deterministic here (no timer or I/O is involved).
const flushPromises = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("the card state", () => {
  it("says it is checking, then what it found", async () => {
    const h = harness({ tool: brew });
    h.service.attach(h.client);
    expect(h.last()).toMatchObject({ state: "checking", watching: true });
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "connected", login: "octocat", scopes: ["gist", "read:org", "repo"], tool: { source: "homebrew", version: "2.99.0" }, watching: true });
  });

  // parity: P22-183
  it("offers the download when no gh is found", async () => {
    const h = harness();
    h.service.attach(h.client);
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "notInstalled" });
    expect(h.last().tool).toBeUndefined();
  });

  // parity: P22-183
  it("asks for a login, or for permissions, depending on the account", async () => {
    const out = harness({ tool: brew, auth: { kind: "signedOut" } });
    out.service.attach(out.client);
    await flushPromises();
    expect(out.last()).toMatchObject({ state: "signedOut" });

    const scoped = harness({ tool: brew, auth: { kind: "missingScopes", login: "octocat", scopes: ["gist"] } });
    scoped.service.attach(scoped.client);
    await flushPromises();
    expect(scoped.last()).toMatchObject({ state: "missingScopes", login: "octocat" });
  });

  it("does not call a status it could not read signed out", async () => {
    const h = harness({ tool: brew, auth: { kind: "failed", code: "toolTooOld", message: "too old" } });
    h.service.attach(h.client);
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "statusFailed", failure: { kind: "status", code: "toolTooOld" } });
  });

  it("shows the request limit's wait on the card, and ends it by the clock", async () => {
    const h = harness({ tool: brew });
    h.service.attach(h.client);
    await flushPromises();
    const until = NOW + 10 * 60_000;
    h.world.throttle = { mode: "slow", untilMs: until };
    h.service.noteThrottleChanged({ backoffStep: 0 });
    expect(h.last().throttledUntil).toBe(new Date(until).toISOString());
    expect(h.last().throttleMode).toBe("slow");
    h.world.throttle = { mode: "stopped", untilMs: until };
    h.service.noteThrottleChanged({ backoffStep: 0 });
    expect(h.last().throttleMode).toBe("stopped");

    h.world.throttle = { mode: "normal" };
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 100);
    expect(h.last().throttledUntil).toBeUndefined();
  });

  it("starts the notification feed over when the active account changes", async () => {
    const h = harness({ tool: brew });
    h.store.update({ login: "someone-else", lastModified: "Mon, 02 Nov 2026 04:00:00 GMT" });
    h.service.attach(h.client);
    await flushPromises();
    expect(h.store.read()).toMatchObject({ login: "octocat" });
    expect(h.store.read().lastModified).toBeUndefined();
  });

  // parity: P23-215
  it("tells the card once that the account changed, not for the first account, and drops the line after an hour", async () => {
    const h = harness({ tool: brew });
    h.service.attach(h.client);
    await flushPromises();
    expect(h.last().accountChanged).toBeUndefined();

    h.world.auth = { kind: "connected", login: "monalisa", scopes: ["repo"] };
    await h.service.refresh();
    expect(h.last()).toMatchObject({ login: "monalisa", accountChanged: { from: "octocat", to: "monalisa" } });

    // Another look at the same account keeps it; the clock ends it.
    await h.service.refresh();
    expect(h.last().accountChanged).toEqual({ from: "octocat", to: "monalisa" });
    await vi.advanceTimersByTimeAsync(60 * 60_000 + 100);
    expect(h.last().accountChanged).toBeUndefined();
    expect(h.last().login).toBe("monalisa");
  });
});

describe("looking again", () => {
  it("answers a refresh asked while a look runs with a look that started after it", async () => {
    // A login finished while the earlier look had already read "signed out": joining that look would leave the card signed out.
    const h = harness({ tool: brew, auth: { kind: "signedOut" } });
    const release = h.holdAuth();
    h.service.attach(h.client);
    await flushPromises();
    h.world.auth = connected;
    const refreshed = h.service.refresh();
    release();
    await refreshed;
    expect(h.last()).toMatchObject({ state: "connected", login: "octocat" });
  });
});

describe("the master switch", () => {
  // parity: P23-216
  it("is on until the user turns it off, is kept in the store, and reaches every client", async () => {
    const h = harness({ tool: brew });
    h.service.attach(h.client);
    const second: GithubConnectorSnapshot[] = [];
    h.service.attach({ sendGithubConnector: (snapshot) => second.push(snapshot) });
    await flushPromises();
    expect(h.last().watching).toBe(true);
    h.service.setWatching(false);
    expect(h.last().watching).toBe(false);
    expect(second.at(-1)?.watching).toBe(false);
    expect(h.store.read().enabled).toBe(false);
  });

  it("stops sending to a client that left", async () => {
    const h = harness({ tool: brew });
    h.service.attach(h.client);
    await flushPromises();
    h.service.detach(h.client);
    const count = h.seen.length;
    h.service.setWatching(false);
    expect(h.seen).toHaveLength(count);
  });
});

describe("downloading gh", () => {
  // parity: P22-184, P23-211
  it("shows progress, then connects once the downloaded copy is found", async () => {
    const h = harness();
    h.service.attach(h.client);
    await flushPromises();
    h.service.install();
    expect(h.last()).toMatchObject({ state: "installing", install: { phase: "downloading", receivedBytes: 0 } });

    h.install.progress({ phase: "downloading", receivedBytes: 1024, totalBytes: 4096 });
    expect(h.last().install).toEqual({ phase: "downloading", receivedBytes: 1024, totalBytes: 4096 });
    h.install.progress({ phase: "verifying", receivedBytes: 0 });
    expect(h.last().install?.phase).toBe("verifying");

    h.install.finish();
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "connected", tool: { source: "picky", version: PINNED } });
    expect(h.last().install).toBeUndefined();
  });

  it("limits how often a download's progress is sent", async () => {
    const h = harness();
    h.service.attach(h.client);
    await flushPromises();
    h.service.install();
    const before = h.seen.length;
    for (let bytes = 1; bytes <= 100; bytes += 1) h.install.progress({ phase: "downloading", receivedBytes: bytes });
    expect(h.seen.length - before).toBeLessThan(3);
    await vi.advanceTimersByTimeAsync(300);
    h.install.progress({ phase: "downloading", receivedBytes: 500 });
    expect(h.last().install?.receivedBytes).toBe(500);
  });

  it("shows why it failed and lets the user try again", async () => {
    const h = harness();
    h.service.attach(h.client);
    await flushPromises();
    h.service.install();
    h.install.fail(new GhInstallError("checksumMismatch", "The downloaded file does not match the expected checksum."));
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "installFailed", failure: { kind: "install", code: "checksumMismatch" } });

    h.service.install();
    expect(h.last().failure).toBeUndefined();
    expect(h.last().state).toBe("installing");
    expect(h.install.calls).toBe(2);
  });

  // parity: P22-184, P23-211
  it("goes back to the offer, with no failure, when the user cancels", async () => {
    const h = harness();
    h.service.attach(h.client);
    await flushPromises();
    h.service.install();
    h.service.cancelInstall();
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "notInstalled" });
    expect(h.last().failure).toBeUndefined();
  });

  it("never replaces a gh the user installed, and does not run beside a login", async () => {
    const h = harness({ tool: brew, auth: { kind: "signedOut" } });
    h.service.attach(h.client);
    await flushPromises();
    expect(() => h.service.install()).toThrowError(expect.objectContaining({ code: "githubInvalid" }));
    h.service.startLogin("login");
    expect(() => h.service.install()).toThrowError(GithubConnectorError);
    expect(h.install.calls).toBe(0);
  });

  it("brings an older copy of Picky's own up to the pinned version when the card looks again, and says nothing if that fails", async () => {
    const old: GhTool = { path: "/support/Tools/gh-bin/gh", source: "picky", version: "2.90.0" };
    const h = harness({ tool: old });
    h.service.attach(h.client);
    await flushPromises();
    expect(h.install.calls).toBe(0);
    await h.service.status(h.client, "cmd-1", true);
    expect(h.install.calls).toBe(1);
    expect(h.last().state).toBe("installing");
    h.install.fail(new Error("offline"));
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "connected", tool: { source: "picky", version: "2.90.0" } });
    expect(h.last().failure).toBeUndefined();
    await h.service.status(h.client, "cmd-2", true);
    expect(h.install.calls).toBe(1);
  });

  it("leaves a user's own older gh alone", async () => {
    const h = harness({ tool: { ...brew, version: "2.1.0" } });
    h.service.attach(h.client);
    await flushPromises();
    await h.service.status(h.client, "cmd-1", true);
    expect(h.install.calls).toBe(0);
  });

  it("downloads Picky's copy by itself when the user's gh is too old to report its login, and uses it once found", async () => {
    const h = harness({ passedOver: { path: "/usr/local/bin/gh", version: "2.45.0" } });
    h.service.attach(h.client);
    await flushPromises();
    expect(h.install.calls).toBe(1);
    expect(h.last()).toMatchObject({ state: "installing" });
    expect(h.seen.some((snapshot) => snapshot.state === "notInstalled" || snapshot.state === "statusFailed")).toBe(false);

    h.install.finish();
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "connected", login: "octocat", tool: { source: "picky", version: PINNED } });
    expect(h.install.calls).toBe(1);
  });

  it("shows a failed download in place of a too-old gh, and does not retry on its own within the hour", async () => {
    const h = harness({ passedOver: { path: "/usr/local/bin/gh", version: "2.45.0" } });
    h.service.attach(h.client);
    await flushPromises();
    h.install.fail(new GhInstallError("downloadFailed", "offline"));
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "installFailed", failure: { kind: "install", code: "downloadFailed" } });

    await h.service.status(h.client, "cmd-1", true);
    expect(h.install.calls).toBe(1);
    expect(h.last().state).toBe("installFailed");

    vi.setSystemTime(NOW + 61 * 60_000);
    await h.service.status(h.client, "cmd-2", true);
    expect(h.install.calls).toBe(2);
    expect(h.last().state).toBe("installing");
  });
});

describe("signing in", () => {
  // parity: P22-185
  it("shows the one-time code and when it runs out, then connects once gh finishes", async () => {
    const h = harness({ tool: brew, auth: { kind: "signedOut" } });
    h.service.attach(h.client);
    await flushPromises();
    h.service.startLogin("login");
    expect(h.last()).toMatchObject({ state: "signingIn", loginSession: { purpose: "login", expiresAt: new Date(NOW + 5 * 60_000).toISOString() } });
    expect(h.last().loginSession?.code).toBeUndefined();

    h.login.prompt("ABCD-1234");
    expect(h.last().loginSession).toMatchObject({ code: "ABCD-1234", url: "https://github.com/login/device" });

    h.world.auth = connected;
    h.login.end({ kind: "succeeded" });
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "connected", login: "octocat" });
    expect(h.last().loginSession).toBeUndefined();
  });

  it("is idempotent while the same login runs, and refuses a different one", async () => {
    const h = harness({ tool: brew, auth: { kind: "missingScopes", login: "octocat", scopes: [] } });
    h.service.attach(h.client);
    await flushPromises();
    h.service.startLogin("scopes");
    h.service.startLogin("scopes");
    expect(h.login.purposes).toEqual(["scopes"]);
    expect(() => h.service.startLogin("login")).toThrowError(expect.objectContaining({ code: "githubBusy" }));
  });

  // parity: P22-185
  it("adds permissions only for a signed-in account, and ends connected once they are granted", async () => {
    const out = harness({ tool: brew, auth: { kind: "signedOut" } });
    out.service.attach(out.client);
    await flushPromises();
    expect(() => out.service.startLogin("scopes")).toThrowError(expect.objectContaining({ code: "githubNotSignedIn" }));

    const h = harness({ tool: brew, auth: { kind: "missingScopes", login: "octocat", scopes: ["gist"] } });
    h.service.attach(h.client);
    await flushPromises();
    h.service.startLogin("scopes");
    expect(h.last().loginSession?.purpose).toBe("scopes");
    h.world.auth = connected;
    h.login.end({ kind: "succeeded" });
    await flushPromises();
    expect(h.last().state).toBe("connected");
  });

  it("needs a gh to run", async () => {
    const h = harness();
    h.service.attach(h.client);
    await flushPromises();
    expect(() => h.service.startLogin("login")).toThrowError(expect.objectContaining({ code: "githubToolMissing" }));
  });

  it("returns to the sign-in offer with the reason when the login fails or runs out", async () => {
    const h = harness({ tool: brew, auth: { kind: "signedOut" } });
    h.service.attach(h.client);
    await flushPromises();
    h.service.startLogin("login");
    h.login.end({ kind: "failed", message: "access_denied" });
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "signedOut", failure: { kind: "login", code: "loginFailed", message: "access_denied" } });

    h.service.startLogin("login");
    expect(h.last().failure).toBeUndefined();
    h.login.end({ kind: "timedOut" });
    await flushPromises();
    expect(h.last()).toMatchObject({ state: "signedOut", failure: { kind: "login", code: "loginTimedOut" } });
  });

  // parity: P22-185
  it("goes back quietly when the user cancels", async () => {
    const h = harness({ tool: brew, auth: { kind: "signedOut" } });
    h.service.attach(h.client);
    await flushPromises();
    h.service.startLogin("login");
    h.service.cancelLogin();
    await flushPromises();
    expect(h.login.cancelled).toBe(1);
    expect(h.last()).toMatchObject({ state: "signedOut" });
    expect(h.last().failure).toBeUndefined();
  });
});

describe("githubStatus", () => {
  it("answers the asker with the state under the command's id, even when it never registered for the event", async () => {
    const h = harness({ tool: brew });
    const answers: Array<{ snapshot: GithubConnectorSnapshot; commandId?: string }> = [];
    const asker: GithubConnectorClient = { sendGithubConnector: (snapshot, commandId) => answers.push({ snapshot, ...(commandId ? { commandId } : {}) }) };
    await h.service.status(asker, "cmd-7", false);
    expect(answers.at(-1)).toMatchObject({ commandId: "cmd-7", snapshot: { state: "connected" } });
  });

  it("looks again when asked to refresh", async () => {
    const h = harness({ tool: brew, auth: { kind: "signedOut" } });
    h.service.attach(h.client);
    await flushPromises();
    expect(h.last().state).toBe("signedOut");
    h.world.auth = connected;
    await h.service.status(h.client, "cmd-8", true);
    expect(h.last().state).toBe("connected");
  });
});
