import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ghLoginEnvironment, ghWatchEnvironmentOverrides } from "./gh-environment.js";
import { LOGIN_TIMEOUT_MS, startGhLogin, type GhLoginOutcome } from "./gh-login.js";
import type { StreamExit, StreamRequest, StreamSpawner } from "./gh-process.js";

/** A `gh` that prints what the test feeds it and exits when the test says so. Nothing real is started. */
function fakeGh() {
  const state = { request: undefined as StreamRequest | undefined, kills: 0, output: (_text: string) => {}, exit: (_exit: Partial<StreamExit>) => {} };
  const spawner: StreamSpawner = (request, onOutput) => {
    state.request = request;
    state.output = onOutput;
    let finish: (exit: StreamExit) => void = () => {};
    const done = new Promise<StreamExit>((resolve) => { finish = resolve; });
    state.exit = (exit) => finish({ exitCode: 0, signal: null, stdout: "", stderr: "", ...exit });
    return {
      kill: () => {
        state.kills += 1;
        finish({ exitCode: null, signal: "SIGTERM", stdout: "", stderr: "" });
      },
      done,
    };
  };
  return { state, spawner };
}

const start = (gh: ReturnType<typeof fakeGh>, purpose: "login" | "scopes", onPrompt: (prompt: { code?: string; url?: string }) => void) =>
  startGhLogin({ spawner: gh.spawner, ghPath: "/fake/gh", env: { PATH: "/usr/bin" }, cwd: "/home/me", purpose, onPrompt });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the device login", () => {
  it("hands over the code once it has been printed, then succeeds when gh exits cleanly", async () => {
    const gh = fakeGh();
    const prompts: Array<{ code?: string; url?: string }> = [];
    const run = start(gh, "login", (prompt) => prompts.push(prompt));
    expect(gh.state.request).toMatchObject({ command: "/fake/gh", cwd: "/home/me" });
    expect(gh.state.request?.args).toEqual(["auth", "login", "--web", "--hostname", "github.com", "--git-protocol", "https", "--skip-ssh-key"]);

    gh.state.output("! First copy your one-time ");
    gh.state.output("code: ABCD-1234\nOpen this URL to continue in your web browser: https://github.com/login/device\n");
    gh.state.output("Waiting for authentication...\n");
    expect(prompts).toEqual([{ code: "ABCD-1234", url: "https://github.com/login/device" }]);

    gh.state.exit({ exitCode: 0 });
    expect(await run.done).toEqual({ kind: "succeeded" });
    expect(gh.state.kills).toBe(0);
  });

  it("adds the repo scope with gh auth refresh", () => {
    const gh = fakeGh();
    start(gh, "scopes", () => {});
    expect(gh.state.request?.args).toEqual(["auth", "refresh", "--hostname", "github.com", "--scopes", "repo"]);
  });

  it("ends gh and reports a cancel", async () => {
    const gh = fakeGh();
    const run = start(gh, "login", () => {});
    run.cancel();
    expect(await run.done).toEqual({ kind: "cancelled" });
    expect(gh.state.kills).toBe(1);
  });

  it("gives up after five minutes and ends gh", async () => {
    const gh = fakeGh();
    const run = start(gh, "login", () => {});
    let outcome: GhLoginOutcome | undefined;
    void run.done.then((result) => { outcome = result; });
    await vi.advanceTimersByTimeAsync(LOGIN_TIMEOUT_MS - 1);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2);
    expect(outcome).toEqual({ kind: "timedOut" });
    expect(gh.state.kills).toBe(1);
  });

  it("reports gh's own reason when the login fails, without the code line", async () => {
    const gh = fakeGh();
    const run = start(gh, "login", () => {});
    gh.state.exit({ exitCode: 1, stderr: "! First copy your one-time code: ABCD-1234\nfailed to authenticate via web browser: access_denied\n" });
    expect(await run.done).toEqual({ kind: "failed", message: "failed to authenticate via web browser: access_denied" });
  });

  it("reports a gh that could not start", async () => {
    const gh = fakeGh();
    const run = start(gh, "login", () => {});
    gh.state.exit({ exitCode: null, spawnError: "spawn /fake/gh ENOENT" });
    expect(await run.done).toMatchObject({ kind: "failed", message: expect.stringContaining("ENOENT") });
  });
});

describe("the environment gh runs in for the card", () => {
  it("drops the variables that would pick another account, and keeps gh from opening a browser or asking anything", () => {
    const env = ghLoginEnvironment({ PATH: "/usr/bin", GH_TOKEN: "secret", GITHUB_TOKEN: "secret", GH_CONFIG_DIR: "/elsewhere", GH_HOST: "ghe.example.com", HOME: "/home/me" }, ["/extra"], "darwin");
    expect(env).toMatchObject({ HOME: "/home/me", GH_BROWSER: "true", GH_PROMPT_DISABLED: "1", PATH: "/usr/bin:/extra" });
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_CONFIG_DIR", "GH_HOST"]) expect(env).not.toHaveProperty(name);
  });

  it("drops them in any spelling on Windows, and names a command that exists there as the browser", () => {
    const env = ghLoginEnvironment({ Path: "C:\\Windows", gh_token: "secret", Gh_Browser: "firefox.exe", SystemRoot: "D:\\Windows" }, ["C:\\extra"], "win32");
    expect(env).toEqual({
      PATH: "C:\\Windows;C:\\extra",
      SystemRoot: "D:\\Windows",
      GH_BROWSER: "D:/Windows/System32/where.exe /q",
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      GH_SPINNER_DISABLED: "1",
      NO_COLOR: "1",
    });
  });

  it("asks the process runner to remove the same variables for a read", () => {
    const overrides = ghWatchEnvironmentOverrides();
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_CONFIG_DIR"]) expect(overrides).toHaveProperty(name, undefined);
  });
});
