import { homedir } from "node:os";
import type { LogField } from "../../local-log.js";
import { extraToolDirectories } from "../../platform/tool-path.js";
import { ProcessRunner, REMOTE_TIMEOUT_MS } from "../repository/process-runner.js";
import { GithubConnectorService } from "./connector-service.js";
import { ghLoginEnvironment, ghWatchEnvironmentOverrides } from "./gh-environment.js";
import { GH_AUTH_STATUS_ARGS, readAuthStatus } from "./gh-auth-policy.js";
import { GhInstaller, ensureGhLink, fetchGhZip } from "./gh-installer.js";
import { locateGh } from "./gh-locator.js";
import { startGhLogin } from "./gh-login.js";
import { ghLinkDirectory } from "./gh-paths.js";
import { runCommand, spawnStreaming } from "./gh-process.js";
import { GithubReadQueue, type GhApiRunResult } from "./read-queue.js";
import type { GithubWatchStore } from "./watch-store.js";

/** How long one `gh` read may take before it is given up on. */
const GH_READ_TIMEOUT_MS = 30_000;
const GH_STATUS_TIMEOUT_MS = 20_000;
const GH_READ_MAX_STDOUT_BYTES = 16 * 1024 * 1024;

export interface GithubConnector {
  service: GithubConnectorService;
  /** Every GitHub read goes through this (the watch, the PR chip, the popover). */
  queue: GithubReadQueue;
  /**
   * `gh` in a Pickle's folder with the environment that folder's own commands have, as push and pull run (docs/github-connector-plan.md
   * 5.6): the popover's merge and the rest. It is not the watching account unless the folder says so.
   */
  runInFolder(cwd: string, args: readonly string[]): Promise<GhApiRunResult>;
  stop(): Promise<void>;
}

export interface GithubConnectorOptions {
  appSupportDir: string;
  store: GithubWatchStore;
  /** The Host's environment. */
  env?: NodeJS.ProcessEnv;
  home?: string;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

/** The connector with its real `gh` runs: the repository worker's process runner, the real installer, and the real login. */
export function createGithubConnector(options: GithubConnectorOptions): GithubConnector {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const { appSupportDir, store, log } = options;
  const runner = new ProcessRunner({ appSupportDir, baseEnv: () => env });

  /** `gh` as the watching account, from the user's home. */
  const runGh = async (args: readonly string[], signal: AbortSignal | undefined, timeoutMs: number): Promise<GhApiRunResult> => {
    const result = await runner.run({
      lane: "summary",
      command: "gh",
      args,
      cwd: home,
      timeoutMs,
      maxStdoutBytes: GH_READ_MAX_STDOUT_BYTES,
      disablesOptionalLocks: false,
      env: ghWatchEnvironmentOverrides(),
      ...(signal ? { signal } : {}),
    });
    return {
      exitCode: result.exitCode,
      stdout: Buffer.from(result.stdout).toString("utf8"),
      stderr: result.stderr,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      ...(result.spawnError === undefined ? {} : { spawnError: result.spawnError }),
    };
  };

  let service: GithubConnectorService | undefined;
  const queue = new GithubReadQueue({
    run: (args, signal) => runGh(args, signal, GH_READ_TIMEOUT_MS),
    state: store.read().rateLimit,
    onThrottleChange: (_throttle, state) => service?.noteThrottleChanged(state),
  });
  const installer = new GhInstaller({ appSupportDir, download: fetchGhZip, run: runCommand });
  service = new GithubConnectorService({
    store,
    locate: () =>
      locateGh({
        env,
        appSupportDir,
        readVersionOutput: async (ghPath) => {
          const result = await runCommand(ghPath, ["--version"], { timeoutMs: 5_000 });
          return result.exitCode === 0 ? result.stdout : undefined;
        },
      }),
    readAuth: async () => {
      const result = await runGh(GH_AUTH_STATUS_ARGS, undefined, GH_STATUS_TIMEOUT_MS);
      return readAuthStatus(result);
    },
    installer,
    startLogin: (tool, purpose, onPrompt) =>
      startGhLogin({
        spawner: spawnStreaming,
        ghPath: tool.path,
        env: ghLoginEnvironment(env, [...extraToolDirectories(), ghLinkDirectory(appSupportDir)]),
        cwd: home,
        purpose,
        onPrompt,
      }),
    throttle: () => queue.throttle(),
    ...(log ? { log } : {}),
  });
  // A copy Picky downloaded earlier is what the runtimes' `PATH` points at: keep the link on its newest version.
  void ensureGhLink(appSupportDir).catch((error: unknown) => log?.("github tool link failed", { error: error instanceof Error ? error.message : String(error) }));
  const runInFolder = async (cwd: string, args: readonly string[]): Promise<GhApiRunResult> => {
    const result = await runner.run({ lane: "remote", command: "gh", args, cwd, timeoutMs: REMOTE_TIMEOUT_MS, maxStdoutBytes: 1024 * 1024, disablesOptionalLocks: false, env: { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" } });
    return {
      exitCode: result.exitCode,
      stdout: Buffer.from(result.stdout).toString("utf8"),
      stderr: result.stderr,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      ...(result.spawnError === undefined ? {} : { spawnError: result.spawnError }),
    };
  };
  return {
    service,
    queue,
    runInFolder,
    stop: async () => {
      service?.stop();
      await runner.killAll();
    },
  };
}
