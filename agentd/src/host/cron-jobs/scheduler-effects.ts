import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { GUARD_STDOUT_CAPTURE_LIMIT, type GuardRun } from "../../features/cron-jobs/cron-guard.js";
import { CRON_JOB_TIMEOUT_MS, CronDeliveryDeferredError, type CronSchedulerEffects } from "../../features/cron-jobs/cron-scheduler.js";
import type { CronJob } from "../../features/cron-jobs/cron-store.js";
import { findGitBash, gitBashInvocation } from "../../platform/git-bash.js";
import { hasNetworkLink } from "../../platform/network-link.js";
import { launcherPath } from "../../platform/node-launcher.js";
import { claimName } from "../../platform/only-one.js";
import { folderKey } from "../../platform/paths.js";
import { killProcessTree } from "../../platform/process-tree.js";
import { spawn } from "../../platform/spawn.js";
import { DaemonNotStartedError } from "../session-commands.js";
import type { PiSessionOwners } from "./pi-session-owners.js";

/** After a stop, a process that already left the command's tree can hold its output open; the answer waits for it this long. */
const OUTPUT_GRACE_MS = 5_000;
const DELIVERY_TIMEOUT_MS = 60_000;

export interface HostCronEffectsOptions {
  appSupportDir: string;
  agentDir: string;
  cronDir: string;
  env: NodeJS.ProcessEnv;
  owners: Pick<PiSessionOwners, "lookup">;
  /** Sends a command to the daemon that has the Pickle, starting it when it sleeps; resolves at its ack (`SessionCommands.send`). */
  sendToPickle(sessionId: string, body: Record<string, unknown>, timeoutMs: number): Promise<void>;
  sendToPrimary(body: Record<string, unknown>, timeoutMs: number): Promise<void>;
  /** Whether the main agent is in a turn. Its input would interrupt that one. */
  isMainBusy(): Promise<boolean>;
}

/** What a scheduled job needs from the system and from the daemons, for the Host's scheduler on Windows. */
export function hostCronEffects(options: HostCronEffectsOptions): CronSchedulerEffects {
  const { appSupportDir, agentDir, env } = options;
  const childEnv = { ...env, PI_CODING_AGENT_DIR: agentDir };
  // The launcher the primary writes at its start. A run it recognizes goes to a Task worker (`cli/cron-job-runner.ts`), as on macOS.
  const pi = launcherPath(path.join(appSupportDir, "bin"), "picky-pi", "win32");
  const runHeadless: CronSchedulerEffects["runHeadless"] = async ({ args, cwd, timeoutMs, signal }) => {
    const run = await runToEnd(() => spawn(pi, args, { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] }), timeoutMs, signal);
    return { exitCode: run.code ?? 1, stdout: run.stdout, stderr: run.startError ? `${run.stderr}\n${run.startError}` : run.stderr, timedOut: run.timedOut };
  };
  return {
    runHeadless,
    hasNetwork: () => hasNetworkLink(),
    claimFolder: () => claimName(`picky-cron-${createHash("sha256").update(folderKey(options.cronDir)).digest("hex").slice(0, 16)}`),
    runGuard: async ({ command, cwd, timeoutMs, signal }): Promise<GuardRun> => {
      const bash = findGitBash(await userShellPath(agentDir), { env });
      if (!bash) return { finishedAt: new Date(), stdout: "", error: "guard spawn failed: no Git Bash was found. Install Git for Windows, or set shellPath in Pi's settings." };
      const run = await runToEnd(() => {
        const invocation = gitBashInvocation(bash, command, childEnv);
        return spawn(invocation.command, invocation.args, { cwd, env: invocation.env, stdio: ["ignore", "pipe", "pipe"] });
      }, timeoutMs, signal, GUARD_STDOUT_CAPTURE_LIMIT);
      const result = { finishedAt: new Date(), stdout: run.stdout, stdoutCapped: run.stdoutCapped };
      if (run.startError) return { ...result, error: `guard spawn failed: ${run.startError}` };
      if (run.timedOut) return { ...result, exit: "timeout", error: `guard timed out after ${timeoutMs}ms` };
      if (run.code === null) return { ...result, error: "guard was ended" };
      if (run.code <= 1) return { ...result, exit: run.code };
      const detail = run.stderr.trim().slice(-500);
      return { ...result, exit: run.code, error: `guard exited with code ${run.code}${detail ? `: ${detail}` : ""}` };
    },
    deliver: async (job, prompt, signal) => {
      const file = await checkedSessionFile(job);
      const owner = (await options.owners.lookup())({ id: job.sessionId, file });
      if (owner?.kind === "pickle" && !owner.archived) {
        const context = { id: `cron-${randomUUID()}`, source: "system", capturedAt: new Date().toISOString() };
        try {
          await options.sendToPickle(owner.sessionId, { type: "followUp", sessionId: owner.sessionId, text: prompt, context }, DELIVERY_TIMEOUT_MS);
        } catch (error) {
          if (error instanceof DaemonNotStartedError) throw new CronDeliveryDeferredError(error.message);
          throw error;
        }
        return "queued";
      }
      if (owner?.kind === "main") {
        // Any input to the main agent takes over from its running turn, so a scheduled one waits for it.
        if (await options.isMainBusy().catch(() => true)) throw new CronDeliveryDeferredError("the main conversation is busy");
        await options.sendToPrimary({ type: "routeTask", context: { id: `cron-${randomUUID()}`, source: "system", capturedAt: new Date().toISOString(), transcript: prompt, screenshots: [], inkMarks: [], warnings: [] } }, DELIVERY_TIMEOUT_MS);
        return "queued";
      }
      // Nobody has this session open: an archived Pickle, one that was deleted, or a session of a terminal Pi. It continues by itself.
      // Pi takes an argument that starts with `-` or `@` for an option or a file.
      const run = await runHeadless({ args: ["-p", "--session", file, /^[-@]/.test(prompt) ? `\n${prompt}` : prompt], cwd: job.cwd || agentDir, timeoutMs: CRON_JOB_TIMEOUT_MS, signal });
      if (run.timedOut) throw new Error("same-session run timed out");
      if (run.exitCode !== 0) throw new Error(`same-session run ended with exit code ${run.exitCode}${run.stderr.trim() ? `: ${run.stderr.trim().slice(-2_000)}` : ""}`);
      return "settled";
    },
  };
}

interface EndedProcess {
  code: number | null;
  stdout: string;
  stdoutCapped: boolean;
  stderr: string;
  timedOut: boolean;
  startError?: string;
}

function runToEnd(start: () => ChildProcess, timeoutMs: number, signal: AbortSignal, stdoutLimit = Number.POSITIVE_INFINITY): Promise<EndedProcess> {
  return new Promise((resolve) => {
    const stdout: Buffer[] = [];
    let [stdoutBytes, stdoutCapped, stderr, timedOut, settled] = [0, false, "", false, false];
    let grace: NodeJS.Timeout | undefined;
    const finish = (code: number | null, startError?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal.removeEventListener("abort", stop);
      resolve({ code, stdout: Buffer.concat(stdout).toString("utf8"), stdoutCapped, stderr, timedOut, ...(startError ? { startError } : {}) });
    };
    let child: ChildProcess | undefined;
    const stop = (): void => {
      if (!child) return;
      void killProcessTree(child, { signal: "SIGTERM", gitShell: child.spawnfile });
      grace ??= setTimeout(() => { child?.stdout?.destroy(); child?.stderr?.destroy(); finish(null); }, OUTPUT_GRACE_MS);
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    if (signal.aborted) return finish(null);
    signal.addEventListener("abort", stop, { once: true });
    try {
      child = start();
    } catch (error) {
      return finish(null, error instanceof Error ? error.message : String(error));
    }
    child.stdout?.on("data", (chunk: Buffer) => {
      const kept = chunk.subarray(0, Math.max(0, stdoutLimit - stdoutBytes));
      if (kept.length < chunk.length) stdoutCapped = true;
      stdoutBytes += kept.length;
      stdout.push(kept);
    });
    child.stderr?.on("data", (chunk: Buffer) => { stderr = `${stderr}${chunk.toString("utf8")}`.slice(-256 * 1024); });
    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code) => finish(code));
  });
}

/** The user's `shellPath`. Only their own settings count, never a project's: it names a program that runs unattended. */
async function userShellPath(agentDir: string): Promise<string | undefined> {
  try {
    const settings = JSON.parse(await readFile(path.join(agentDir, "settings.json"), "utf8")) as { shellPath?: unknown };
    return typeof settings.shellPath === "string" && settings.shellPath.trim() ? settings.shellPath : undefined;
  } catch {
    return undefined;
  }
}

async function checkedSessionFile(job: CronJob): Promise<string> {
  if (!job.sessionId || !job.sessionFile) throw new Error("session job is missing persisted session owner fields");
  let header: { type?: unknown; id?: unknown } | null;
  const [line = ""] = (await readFile(job.sessionFile, "utf8")).split("\n", 1);
  try {
    header = JSON.parse(line) as typeof header;
  } catch {
    throw new Error("session file has an invalid Pi session header");
  }
  if (header?.type !== "session" || header.id !== job.sessionId) throw new Error("session file does not belong to the persisted session");
  return job.sessionFile;
}
