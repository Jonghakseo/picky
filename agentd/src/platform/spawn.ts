/**
 * `spawn`, `execFile`, and `execFileSync` of `node:child_process`, for every process Picky starts. Change the import and nothing else:
 * on POSIX the call goes to Node as it is. On Windows it also
 *
 * - hides the console window a program would flash open (`windowsHide`, always);
 * - finds a program by its `PATHEXT` name, and starts `.cmd` and `.bat` files (npm, pnpm), which Node refuses without a shell
 *   (CVE-2024-27980), as `cmd.exe /d /s /c "..."` with every argument quoted, so an argument cannot become a command;
 * - gives the child an environment without keys that differ only in case (`platform/env.ts`).
 *
 * A call that sets `shell` itself keeps its command and arguments as they are. A batch file runs below `cmd.exe`, so `child.kill()` ends
 * only that shell: stop such a process with `killProcessTree` (`platform/process-tree.ts`). A `.cmd` that does not exist ends with
 * exit code 1 and cmd's message instead of an `ENOENT` error.
 */
import { execFile as nodeExecFile, execFileSync as nodeExecFileSync, spawn as nodeSpawn } from "node:child_process";
import { promisify } from "node:util";
import { copyEnvironment, environmentValue } from "./env.js";
import { findExecutable, type FindExecutableOptions } from "./find-executable.js";

interface CommandOptions {
  cwd?: string | URL | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  shell?: boolean | string | undefined;
  windowsHide?: boolean | undefined;
  windowsVerbatimArguments?: boolean | undefined;
}

export interface PreparedCommand<Options> {
  command: string;
  args: readonly string[];
  options: Options;
}

export interface PrepareCommandRules {
  platform?: NodeJS.Platform;
  /** This process's environment: where `cmd.exe` is, and what the child gets when `options.env` is not set. */
  processEnv?: NodeJS.ProcessEnv;
  isExecutable?: FindExecutableOptions["isExecutable"];
}

/** A program of Windows itself by its full path, so that no folder on `PATH` can supply another one: `taskkill.exe`, `cmd.exe`. */
export function windowsSystemProgram(relativePath: string, env: NodeJS.ProcessEnv = process.env): string {
  return `${environmentValue(env, "SystemRoot", "win32")?.trim() || "C:\\Windows"}\\System32\\${relativePath}`;
}

/** What is really started for a command: the call itself on POSIX, the Windows form described above on Windows. */
export function prepareCommand<Options extends CommandOptions>(
  command: string,
  args: readonly string[],
  options: Options,
  rules: PrepareCommandRules = {},
): PreparedCommand<Options> {
  if ((rules.platform ?? process.platform) !== "win32") return { command, args, options };
  const processEnv = rules.processEnv ?? process.env;
  const hidden: Options = { ...options, windowsHide: true, ...(options.env ? { env: copyEnvironment(options.env, "win32") } : {}) };
  if (options.shell) return { command, args, options: hidden };
  const batchFile = batchFileOf(command, options, processEnv, rules.isExecutable);
  if (batchFile === undefined) return { command, args, options: hidden };
  return {
    command: windowsSystemProgram("cmd.exe", processEnv),
    // `/e:on` is what the `%` escape needs, `/v:off` keeps `!` plain, and both can be set otherwise in the registry.
    args: ["/d", "/e:on", "/v:off", "/s", "/c", `"${batchCommandLine(batchFile, args)}"`],
    options: { ...hidden, windowsVerbatimArguments: true },
  };
}

function batchFileOf(command: string, options: CommandOptions, processEnv: NodeJS.ProcessEnv, isExecutable: FindExecutableOptions["isExecutable"]): string | undefined {
  if (/\.(?:exe|com)$/i.test(command)) return undefined;
  const found = findExecutable(command, {
    platform: "win32",
    env: options.env ?? processEnv,
    ...(typeof options.cwd === "string" ? { cwd: options.cwd } : {}),
    ...(isExecutable ? { isExecutable } : {}),
  }) ?? command;
  return /\.(?:cmd|bat)$/i.test(found) ? found : undefined;
}

/**
 * The command line `cmd.exe` runs for a batch file. Everything is in quotes, where `&`, `|`, `<`, `>`, and `^` are plain characters.
 * A quote inside is doubled, which keeps cmd inside the quotes and is read as one quote by the program the batch file passes it to.
 */
export function batchCommandLine(file: string, args: readonly string[]): string {
  return [`"${escapePercent(singleLine(file))}"`, ...args.map(quoteBatchArgument)].join(" ");
}

function quoteBatchArgument(argument: string): string {
  // Backslashes before a quote would escape it for the program behind the batch file, so those, and only those, are doubled.
  const escaped = singleLine(argument).replace(/(\\*)"/g, '$1$1""').replace(/\\+$/, "$&$&");
  return `"${escapePercent(escaped)}"`;
}

/** cmd expands `%NAME%` even in quotes and has no escape for it. `%cd:~,%` expands to nothing and splits every pair of percent signs. */
function escapePercent(value: string): string {
  return value.replaceAll("%", "%%cd:~,%");
}

function singleLine(value: string): string {
  if (/[\r\n]/.test(value)) throw new TypeError("An argument of a .cmd or .bat file cannot contain a line break");
  return value;
}

/** Node's optional arguments: `(command, args?, options?)`. */
function commandArguments(rest: readonly unknown[]): { args: readonly string[]; options: CommandOptions } {
  const [first, second] = rest;
  const args = Array.isArray(first) ? (first as string[]) : [];
  const options = (Array.isArray(first) || first === undefined || first === null ? second : first) as CommandOptions | null | undefined;
  return { args, options: options ?? {} };
}

function spawnPrepared(command: string, ...rest: unknown[]): unknown {
  const { args, options } = commandArguments(rest);
  const prepared = prepareCommand(command, args, options);
  return nodeSpawn(prepared.command, prepared.args, prepared.options);
}

function execFilePrepared(command: string, ...rest: unknown[]): unknown {
  const last = rest.at(-1);
  const callback = typeof last === "function" ? (last as Parameters<typeof nodeExecFile>[3]) : undefined;
  const { args, options } = commandArguments(callback ? rest.slice(0, -1) : rest);
  const prepared = prepareCommand(command, args, options);
  return nodeExecFile(prepared.command, prepared.args, prepared.options, callback);
}

function execFilePromise(command: string, ...rest: unknown[]): unknown {
  const { args, options } = commandArguments(rest);
  const prepared = prepareCommand(command, args, options);
  return promisify(nodeExecFile)(prepared.command, prepared.args, prepared.options);
}

function execFileSyncPrepared(command: string, ...rest: unknown[]): unknown {
  const { args, options } = commandArguments(rest);
  const prepared = prepareCommand(command, args, options);
  return nodeExecFileSync(prepared.command, prepared.args, prepared.options);
}

export const spawn = spawnPrepared as typeof nodeSpawn;
/** `promisify(execFile)` works as with Node's: it resolves to `{ stdout, stderr }`. */
export const execFile = Object.assign(execFilePrepared as typeof nodeExecFile, { [promisify.custom]: execFilePromise });
export const execFileSync = execFileSyncPrepared as typeof nodeExecFileSync;
