/**
 * What the Cron daemon starts for a user or project job, in place of a headless `pi -p`. The daemon's contract stays as it was: it
 * spawns `PI_CRON_PI_BIN -p --session <run transcript> [--model <id>] @<run prompt>` in the job's folder (`--model` only for a job
 * the user gave a model, cron 0.8.0+), records stdout, stderr, and the exit code in the run log, counts exit 0 as success, and
 * stops the process with SIGTERM at its time limit. This runner keeps that contract and moves the work: it asks the primary daemon
 * to run the prompt in a Task worker (`runScheduledJob`), on the job's model when it names one, waits for the worker's report,
 * prints it, and exits 0 only for a `success` report. Being stopped closes its connection, which stops the Task. A job whose model
 * Picky cannot use fails with the reason in the run log; it never runs on another model.
 *
 * The work runs as a headless Pi after all only when no Task was or will be started for this request: Picky is not running, or
 * its primary cannot run Tasks yet. A request that was sent and then lost is never run a second time.
 */
import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { loadCliConnection, type PickyCliConnection } from "./connection-loader.js";
import { PickyCliConnectionError, PickyCliServerError, sendCommand } from "./ws-client.js";
import type { EventEnvelope } from "../protocol.js";
import { signalChild } from "../platform/process-tree.js";
import { spawn } from "../platform/spawn.js";

/** Set by the `picky-pi` wrapper: itself, to start again as a plain Pi. */
export const CRON_FALLBACK_BIN_ENV = "PICKY_CRON_FALLBACK_BIN";
/** Tells the wrapper to run Pi itself instead of this runner. */
export const CRON_DIRECT_ENV = "PICKY_CRON_DIRECT";
const DEFAULT_JOB_TIMEOUT_MS = 10 * 60_000;
/** The primary answers within its own grace after the job's bound (`SCHEDULED_RUN_TIMEOUT_GRACE_MS`); this waits a little longer. */
const ANSWER_GRACE_MS = 60_000;

export interface CronJobInvocation {
  jobId: string;
  promptFile: string;
  /** The job's own model (`--model`), as the user gave it to Cron: `provider/id[:thinking]` or anything `pi --model` takes. */
  model?: string;
}

type ScheduledJobResult = Extract<EventEnvelope, { type: "scheduledJobResult" }>;

/**
 * Reads the daemon's headless invocation, in one of its two shapes:
 * `-p --session <agent dir>/cron/runs/<job id>/<run id>.session.jsonl @<prompt file>`, or the same with `--model <id>` before the
 * prompt. Anything else is not a Cron job run.
 */
export function parseCronJobInvocation(args: readonly string[]): CronJobInvocation | undefined {
  if (args[0] !== "-p" || args[1] !== "--session") return undefined;
  let sessionFile: string, promptArg: string, model: string | undefined;
  if (args.length === 4) [, , sessionFile, promptArg] = args as [string, string, string, string];
  else if (args.length === 6 && args[3] === "--model" && args[4]) [, , sessionFile, , model, promptArg] = args as [string, string, string, string, string, string];
  else return undefined;
  if (!promptArg.startsWith("@") || promptArg.length < 2 || !sessionFile.endsWith(".session.jsonl")) return undefined;
  const jobDir = dirname(sessionFile);
  if (basename(dirname(jobDir)) !== "runs" || basename(dirname(dirname(jobDir))) !== "cron") return undefined;
  const jobId = basename(jobDir);
  if (!/^[a-zA-Z0-9._-]{1,200}$/.test(jobId)) return undefined;
  return { jobId, promptFile: promptArg.slice(1), ...(model ? { model } : {}) };
}

export interface CronJobRunnerDependencies {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdout(text: string): void;
  stderr(text: string): void;
  loadConnection(): Promise<PickyCliConnection>;
  send: typeof sendCommand;
  /** Runs the same arguments as a headless Pi and resolves with its exit code. */
  runHeadless(args: readonly string[], signal: AbortSignal): Promise<number>;
  /** Aborts when the daemon stops this process. */
  signal: AbortSignal;
}

/** The lines the daemon keeps as the run's stdout: the worker's report, readable on its own. */
export function formatScheduledJobReport(result: ScheduledJobResult): string {
  const section = (title: string, items: readonly string[] | undefined): string[] => (items?.length ? ["", `${title}:`, ...items.map((item) => `- ${item}`)] : []);
  return [
    `Task ${result.taskId ?? "(unknown)"} reported ${result.status ?? "nothing"}.`,
    "",
    result.summary ?? "",
    ...section("Artifacts", result.artifacts),
    ...section("Verification", result.verification),
    ...section("Blockers", result.blockers),
    "",
  ].join("\n");
}

/** Resolves with the process exit code. */
export async function runCronJob(args: readonly string[], deps: CronJobRunnerDependencies): Promise<number> {
  const invocation = parseCronJobInvocation(args);
  if (!invocation) return await deps.runHeadless(args, deps.signal);
  const fallback = async (why: string): Promise<number> => {
    deps.stderr(`picky: ${why}; running this job as a headless Pi instead.\n`);
    return await deps.runHeadless(args, deps.signal);
  };

  let prompt: string;
  try {
    prompt = await readFile(invocation.promptFile, "utf8");
  } catch (error) {
    deps.stderr(`picky: could not read the run prompt ${invocation.promptFile}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (!prompt.trim()) {
    deps.stderr(`picky: the run prompt ${invocation.promptFile} is empty.\n`);
    return 1;
  }

  let connection: PickyCliConnection;
  try {
    connection = await deps.loadConnection();
  } catch {
    return await fallback("Picky is not running");
  }
  const jobTimeoutMs = positiveInt(deps.env.PI_CRON_JOB_TIMEOUT_MS) ?? DEFAULT_JOB_TIMEOUT_MS;
  let result: ScheduledJobResult;
  try {
    result = await deps.send(connection, scheduledJobCommand(invocation, prompt, deps.cwd, jobTimeoutMs), {
      matchEvent: (event, commandId) => (event.type === "scheduledJobResult" && event.commandId === commandId ? event : null),
      timeoutMs: jobTimeoutMs + ANSWER_GRACE_MS,
      signal: deps.signal,
    });
  } catch (error) {
    // An `error` answer means the command was refused before any handler ran it, and a connection that never carried the command
    // cannot have started anything either. Everything else may have started a Task: never run the job twice.
    if (error instanceof PickyCliServerError) return await fallback(`Picky refused the run (${error.code})`);
    if (error instanceof PickyCliConnectionError && !error.commandSent) return await fallback("Picky could not be reached");
    deps.stderr(`picky: the scheduled Task did not report: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (result.unavailable) return await fallback("Picky cannot run Tasks yet");
  if (!result.ok) {
    deps.stderr(`picky: the scheduled Task did not report (${result.reason ?? "error"}): ${result.error ?? "no reason given"}\n`);
    return 1;
  }
  deps.stdout(formatScheduledJobReport(result));
  if (result.status === "success") return 0;
  // A blocked run needs a decision nobody is there to give; both count as a failed run for the schedule.
  return result.status === "blocked" ? 2 : 1;
}

/** The request for one run: the job's own model goes along when it names one, so the Task runs on it. */
function scheduledJobCommand(invocation: CronJobInvocation, prompt: string, cwd: string, timeoutMs: number) {
  return { type: "runScheduledJob" as const, jobId: invocation.jobId, prompt, cwd, timeoutMs, ...(invocation.model ? { model: invocation.model } : {}) };
}

function positiveInt(raw: string | undefined): number | undefined {
  const value = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Starts the wrapper again as a plain Pi, in this process's place as far as the daemon can tell. */
function runHeadlessPi(env: NodeJS.ProcessEnv): CronJobRunnerDependencies["runHeadless"] {
  return async (args, signal) => {
    const bin = env[CRON_FALLBACK_BIN_ENV];
    if (!bin) {
      process.stderr.write("picky: no bundled Pi to fall back to.\n");
      return 1;
    }
    return await new Promise<number>((resolve) => {
      const child = spawn(bin, [...args], { stdio: "inherit", env: { ...env, [CRON_DIRECT_ENV]: "1" } });
      const onAbort = (): void => { signalChild(child, "SIGTERM"); };
      signal.addEventListener("abort", onAbort, { once: true });
      child.on("error", (error) => {
        process.stderr.write(`picky: could not start ${bin}: ${error.message}\n`);
        resolve(1);
      });
      child.on("close", (code, killedBy) => {
        signal.removeEventListener("abort", onAbort);
        resolve(code ?? (killedBy ? 143 : 1));
      });
    });
  };
}

/** The process entry (`cron-job-runner.ts`). */
export async function main(): Promise<void> {
  const stopped = new AbortController();
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(name, () => stopped.abort());
  const code = await runCronJob(process.argv.slice(2), {
    cwd: process.cwd(),
    env: process.env,
    stdout: (text) => { process.stdout.write(text); },
    stderr: (text) => { process.stderr.write(text); },
    loadConnection: () => loadCliConnection(),
    send: sendCommand,
    runHeadless: runHeadlessPi(process.env),
    signal: stopped.signal,
  });
  process.exitCode = stopped.signal.aborted && code === 0 ? 143 : code;
}
