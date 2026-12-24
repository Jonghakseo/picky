/**
 * What a pid is running, to tell our own process from another program that got its number.
 *
 * `inspectProcess` answers undefined only when no such process exists. When the system could not be asked it rejects, so "I do not know"
 * is never taken for "it is gone". Record `startedAt` with a pid and compare it with `===` later: Windows gives a pid out again quickly,
 * and one pid with one start time is one process.
 *
 * Windows has no `ps`; the answer comes from Windows PowerShell and takes seconds. Measured on a Windows 11 ARM64 VM with 4 cores: 0.9 to
 * 2.3 s, 1.4 s for the first call minutes after a boot, and 3.8 to 5.7 s under x64 emulation; nearly all of it the start of PowerShell. (`Get-CimInstance` took 12.5 s the first time, 9 s the second, and 2.7 s after that,
 * because it loads a module; the query here uses the .NET class instead.) Nothing faster that is part of Windows gives both values:
 * `tasklist` answers in 0.1 s without either, and Node has no call for them.
 *
 * So never await this where somebody waits (startup, a request, a timer that must be on time): ask early or in the background, and act
 * when the answer is there. An answer is kept per pid and used again while the pid lives, for up to `maxAgeMs` from the moment it was
 * asked for, and callers that ask meanwhile share one PowerShell. In that time a reused pid is not noticed: pass `maxAgeMs: 0` right
 * before ending a process, which always asks anew.
 */
import { execFile, execFileSync, windowsSystemProgram } from "./spawn.js";
import { copyEnvironment } from "./env.js";

export interface ProcessInfo {
  /** As the system reports it, quotes included. Missing when this user may not read it (a protected Windows process). */
  commandLine?: string;
  /** Epoch milliseconds; whole seconds on POSIX. Missing when the system did not say. */
  startedAt?: number;
}

/** Runs a program and gives its stdout. Rejects like `execFile`: a numeric `code` is the exit status. */
export type InspectorCommandRunner = (file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<string>;

export interface InspectProcessOptions {
  /** How old a kept answer may be on Windows. Default: one minute. */
  maxAgeMs?: number;
  platform?: NodeJS.Platform;
  run?: InspectorCommandRunner;
  isAlive?: (pid: number) => boolean;
  now?: () => number;
  /** Where Windows answers are kept. Default: one cache per process. */
  cache?: ProcessInfoCache;
}

const DEFAULT_MAX_AGE_MS = 60_000;
const PS_TIMEOUT_MS = 3_000;
const POWERSHELL_TIMEOUT_MS = 30_000;
const CACHE_LIMIT = 64;

/** The last question per pid, answered or still running. */
export type ProcessInfoCache = Map<number, { askedAt: number; answer: Promise<ProcessInfo | undefined> }>;
const sharedCache: ProcessInfoCache = new Map();

export async function inspectProcess(pid: number, options: InspectProcessOptions = {}): Promise<ProcessInfo | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  const run = options.run ?? runCommand;
  return (options.platform ?? process.platform) === "win32" ? await inspectOnWindows(pid, run, options) : await inspectWithPs(pid, run);
}

/** The command line of a live pid as `ps` prints it, or undefined. Blocks; POSIX only, always undefined on Windows. */
export function processCommandSync(pid: number, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform === "win32") return undefined;
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: PS_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

async function inspectWithPs(pid: number, run: InspectorCommandRunner): Promise<ProcessInfo | undefined> {
  // `lstart` is written in the user's language otherwise.
  const options = { env: { ...process.env, LC_ALL: "C" }, timeoutMs: PS_TIMEOUT_MS };
  try {
    const [command, started] = await Promise.all([
      run("ps", ["-o", "command=", "-p", String(pid)], { ...options, env: process.env }),
      run("ps", ["-o", "lstart=", "-p", String(pid)], options),
    ]);
    const startedAt = Date.parse(started.trim());
    return { commandLine: command.replace(/\n$/, ""), ...(Number.isNaN(startedAt) ? {} : { startedAt }) };
  } catch (error) {
    // `ps` exits with 1 when there is no such pid.
    if ((error as { code?: unknown }).code === 1) return undefined;
    throw error;
  }
}

async function inspectOnWindows(pid: number, run: InspectorCommandRunner, options: InspectProcessOptions): Promise<ProcessInfo | undefined> {
  const cache = options.cache ?? sharedCache;
  const now = options.now ?? Date.now;
  if (!(options.isAlive ?? isAlive)(pid)) {
    cache.delete(pid);
    return undefined;
  }
  const kept = cache.get(pid);
  if (kept && now() - kept.askedAt < (options.maxAgeMs ?? DEFAULT_MAX_AGE_MS)) return await kept.answer;
  const entry = { askedAt: now(), answer: queryWindows(pid, run) };
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(pid, entry);
  // A failure is reported to those who asked and not kept; neither is "gone", since the number can be given out again.
  const forget = (): void => { if (cache.get(pid) === entry) cache.delete(pid); };
  try {
    const info = await entry.answer;
    if (info === undefined) forget();
    return info;
  } catch (error) {
    forget();
    throw error;
  }
}

async function queryWindows(pid: number, run: InspectorCommandRunner): Promise<ProcessInfo | undefined> {
  const env = copyEnvironment(process.env, "win32");
  // Set by PowerShell 7 for its children, it makes Windows PowerShell load modules it cannot run. Without it the default is used.
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PSMODULEPATH") Reflect.deleteProperty(env, key);
  return parseWindowsProcess(await run(
    windowsSystemProgram("WindowsPowerShell\\v1.0\\powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", windowsProcessQuery(pid)],
    { env, timeoutMs: POWERSHELL_TIMEOUT_MS },
  ));
}

/**
 * Prints `process <start in epoch ms, or -> <command line as base64 of UTF-8, or ->`, or nothing when the pid is gone. Base64, because the
 * console writes in the system's code page (CP949 on Korean Windows). Only .NET calls, because a cmdlet costs the loading of its
 * module, and no double quotes, which would have to survive the command line.
 */
function windowsProcessQuery(pid: number): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$query = [Management.ManagementObjectSearcher]::new('SELECT CommandLine, CreationDate FROM Win32_Process WHERE ProcessId = ${pid}')`,
    "foreach ($p in $query.Get()) { $started = '-'; $command = '-'",
    "if ($p['CreationDate']) { $started = ([DateTimeOffset][Management.ManagementDateTimeConverter]::ToDateTime($p['CreationDate'])).ToUnixTimeMilliseconds() }",
    "if ($p['CommandLine']) { $command = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p['CommandLine'])) }",
    "[Console]::Out.Write('process ' + $started + ' ' + $command) }",
  ].join("; ");
}

/** Reads what the query above printed. Throws on anything else, so a failed query is not taken for a missing process. */
export function parseWindowsProcess(output: string): ProcessInfo | undefined {
  const text = output.trim();
  if (text === "") return undefined;
  const match = /^process (-|\d+) (-|[A-Za-z0-9+/]+=*)$/.exec(text);
  if (!match) throw new Error("Windows PowerShell gave no process record");
  const [, started, command] = match;
  return {
    ...(command === "-" ? {} : { commandLine: Buffer.from(command!, "base64").toString("utf8") }),
    ...(started === "-" ? {} : { startedAt: Number(started) }),
  };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists and belongs to somebody else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function runCommand(file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "utf8", env: options.env, timeout: options.timeoutMs }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}
