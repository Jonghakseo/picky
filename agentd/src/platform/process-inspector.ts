/**
 * What a pid is running, to tell our own process from another program that got its number.
 *
 * `inspectProcess` answers undefined only when no such process exists. When the system could not be asked it rejects, so "I do not know"
 * is never taken for "it is gone". Record `startedAt` with a pid and compare it with `===` later: Windows gives a pid out again quickly,
 * and one pid with one start time is one process.
 *
 * Windows has no `ps`; the answer comes from Windows PowerShell, which takes up to a second to start. An answer is therefore kept per
 * pid and used again while the pid lives, for up to `maxAgeMs`. In that time a reused pid is not noticed: pass `maxAgeMs: 0` right
 * before ending a process.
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
const POWERSHELL_TIMEOUT_MS = 15_000;
const CACHE_LIMIT = 64;

/** One entry per pid. A pid that turns out to have another start time replaces its entry, so an entry always is one process. */
export type ProcessInfoCache = Map<number, { info: ProcessInfo; checkedAt: number }>;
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
  if (kept && now() - kept.checkedAt < (options.maxAgeMs ?? DEFAULT_MAX_AGE_MS)) return kept.info;
  const env = copyEnvironment(process.env, "win32");
  // Set by PowerShell 7 for its children, it makes Windows PowerShell load modules it cannot run. Without it the default is used.
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PSMODULEPATH") Reflect.deleteProperty(env, key);
  const output = await run(
    windowsSystemProgram("WindowsPowerShell\\v1.0\\powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", windowsProcessQuery(pid)],
    { env, timeoutMs: POWERSHELL_TIMEOUT_MS },
  );
  const info = parseWindowsProcess(output);
  if (info === undefined) {
    cache.delete(pid);
    return undefined;
  }
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(pid, { info, checkedAt: now() });
  return info;
}

/**
 * Prints one line of JSON, or nothing when the pid is gone. It writes UTF-8 bytes itself, because the console's encoding is the
 * system's code page (CP949 on Korean Windows), and has no double quotes, which would have to survive the command line.
 */
function windowsProcessQuery(pid: number): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'`,
    "if ($p) { $started = $null",
    "if ($p.CreationDate) { $started = ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() }",
    "$json = ConvertTo-Json -Compress @{ CommandLine = $p.CommandLine; CreationDate = $started }",
    "$bytes = [Text.Encoding]::UTF8.GetBytes($json)",
    "$out = [Console]::OpenStandardOutput()",
    "$out.Write($bytes, 0, $bytes.Length)",
    "$out.Flush() }",
  ].join("; ");
}

/** Reads what the query above printed. Throws on anything else, so a failed query is not taken for a missing process. */
export function parseWindowsProcess(output: string): ProcessInfo | undefined {
  const text = output.replace(/^\uFEFF/, "").trim();
  if (text === "") return undefined;
  const parsed = JSON.parse(text) as { CommandLine?: unknown; CreationDate?: unknown } | null;
  if (typeof parsed !== "object" || parsed === null) throw new Error("Windows PowerShell gave no process record");
  const { CommandLine: commandLine, CreationDate: startedAt } = parsed;
  return {
    ...(typeof commandLine === "string" && commandLine !== "" ? { commandLine } : {}),
    ...(typeof startedAt === "number" ? { startedAt } : {}),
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
