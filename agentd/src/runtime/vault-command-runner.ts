import { getAgentDir, getShellConfig, SettingsManager, SHELL_COMMAND_ENV_VAR } from "@earendil-works/pi-coding-agent";
import { redactVaultValue } from "../domain/vault-redaction.js";
import { fixedCommandShell } from "../platform/command-shell.js";
import { copyEnvironment } from "../platform/env.js";
import { hasSignalableProcessGroups } from "../platform/process-control.js";
import { killProcessTree } from "../platform/process-tree.js";
import { spawn } from "../platform/spawn.js";

/**
 * Runs the command of a `vault_run_command` call (docs/vault-implementation.md 14): a shell command with one Vault token in its
 * environment, in the session's folder. It runs in the daemon, like the agent's own shell commands, so it finds the same tools. The
 * token is in the child's environment and in this call's memory only; what the command prints comes back with the token taken out
 * (`redactVaultValue`), and nothing here logs.
 */

export const VAULT_COMMAND_DEFAULT_TIMEOUT_SECONDS = 120;
export const VAULT_COMMAND_MAX_TIMEOUT_SECONDS = 600;
/** What comes back to the agent: the end of the output, where a failing command says why. */
export const VAULT_COMMAND_MAX_OUTPUT_CHARS = 100_000;
/** What is kept while the command runs. Larger than the answer by far more than a token is long, so a cut never leaves part of one in the answer. */
const RAW_MAX_BYTES = 1_000_000;
const KILL_GRACE_MS = 2_000;

export interface VaultCommandRun {
  command: string;
  cwd: string;
  /** The environment variable the command reads the token from, and the token. */
  env: { name: string; value: string };
  /** The environment the variable is added to. This process's own when absent; a Task's worker has another (`taskWorkerCommandEnvironment`). */
  baseEnv?: NodeJS.ProcessEnv | undefined;
  timeoutSeconds?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface VaultCommandResult {
  /** Null when the command was ended by a signal. */
  exitCode: number | null;
  /** stdout and stderr in the order they came, with the token removed. */
  output: string;
  /** The start of the output was dropped. */
  truncated: boolean;
  /** Why the command did not end by itself, if it did not. */
  stopped?: "timeout" | "aborted";
}

/** How one command line is handed to a shell. `stdin` is set for a shell that reads the command there. */
interface ShellInvocation {
  shell: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  stdin?: string;
}

/**
 * The shell on POSIX is `fixedCommandShell`. On Windows it is the bash of the agent's own shell tool, found by the Pi SDK with the
 * user's own `shellPath` (never a project's: it would name the program that gets the token). A bash there cuts a long quoted
 * argument, so the SDK names another way in (`commandTransport`); see its `shell.js`.
 */
function shellInvocation(command: string, cwd: string): ShellInvocation {
  const fixed = fixedCommandShell();
  if (fixed !== undefined) return { shell: fixed, args: ["-c", command], env: {} };
  const config = getShellConfig(SettingsManager.create(cwd, getAgentDir(), { projectTrusted: false }).getShellPath());
  if (config.commandTransport === "env") return { shell: config.shell, args: config.args, env: { [SHELL_COMMAND_ENV_VAR]: command } };
  if (config.commandTransport === "stdin") return { shell: config.shell, args: config.args, env: {}, stdin: command };
  return { shell: config.shell, args: [...config.args, command], env: {} };
}

export function clampVaultCommandTimeout(seconds: number | undefined): number {
  if (seconds === undefined || !Number.isFinite(seconds)) return VAULT_COMMAND_DEFAULT_TIMEOUT_SECONDS;
  return Math.min(VAULT_COMMAND_MAX_TIMEOUT_SECONDS, Math.max(1, Math.round(seconds)));
}

export function runVaultCommand(run: VaultCommandRun): Promise<VaultCommandResult> {
  const timeoutSeconds = clampVaultCommandTimeout(run.timeoutSeconds);
  return new Promise((resolve, reject) => {
    if (run.signal?.aborted) return resolve({ exitCode: null, output: "", truncated: false, stopped: "aborted" });
    let invocation: ShellInvocation;
    try {
      invocation = shellInvocation(run.command, run.cwd);
    } catch (error) {
      // Windows without a bash. The SDK's sentence says what to install and names no command.
      return reject(new Error(`The command could not be started: ${error instanceof Error ? error.message : "no shell was found"}`));
    }
    // Its own process group, so a stop reaches what the command started too. Windows has none; there the stop ends the tree.
    const child = spawn(invocation.shell, invocation.args, {
      cwd: run.cwd,
      env: copyEnvironment({ ...(run.baseEnv ?? process.env), [run.env.name]: run.env.value, ...invocation.env }),
      stdio: [invocation.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      detached: hasSignalableProcessGroups(),
    });
    child.stdin?.on("error", () => { /* The shell is gone; its exit is the answer. */ });
    child.stdin?.end(invocation.stdin);
    const chunks: Buffer[] = [];
    let kept = 0;
    let dropped = false;
    let stopped: VaultCommandResult["stopped"];
    let settled = false;
    const keep = (chunk: Buffer): void => {
      chunks.push(chunk);
      kept += chunk.length;
      while (kept > RAW_MAX_BYTES && chunks.length > 1) {
        kept -= chunks.shift()!.length;
        dropped = true;
      }
    };
    const signalTree = (signal: NodeJS.Signals): void => {
      void killProcessTree(child, { signal, gitShell: invocation.shell });
    };
    let forceKill: NodeJS.Timeout | undefined;
    const stop = (why: NonNullable<VaultCommandResult["stopped"]>): void => {
      if (stopped || settled) return;
      stopped = why;
      signalTree("SIGTERM");
      forceKill = setTimeout(() => {
        signalTree("SIGKILL");
        if (hasSignalableProcessGroups()) return;
        // On Windows a process whose parent had already ended is in no tree any more. It may still hold the output open, and the
        // answer must not wait for it.
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, KILL_GRACE_MS);
    };
    const timer = setTimeout(() => stop("timeout"), timeoutSeconds * 1000);
    const onAbort = (): void => stop("aborted");
    run.signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (): void => {
      settled = true;
      clearTimeout(timer);
      if (forceKill) clearTimeout(forceKill);
      run.signal?.removeEventListener("abort", onAbort);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.once("error", (error) => {
      finish();
      // The system's own words (no such folder, no shell). The command line and the environment are not in them.
      reject(new Error(`The command could not be started: ${(error as NodeJS.ErrnoException).code ?? "unknown error"}.`));
    });
    child.once("close", (code) => {
      finish();
      const clean = redactVaultValue(Buffer.concat(chunks).toString("utf8"), run.env.value, "");
      const cut = clean.length > VAULT_COMMAND_MAX_OUTPUT_CHARS;
      resolve({
        exitCode: code,
        output: cut ? clean.slice(-VAULT_COMMAND_MAX_OUTPUT_CHARS) : clean,
        truncated: cut || dropped,
        ...(stopped ? { stopped } : {}),
      });
    });
  });
}
