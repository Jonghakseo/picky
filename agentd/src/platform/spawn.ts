/**
 * `spawn`, `execFile`, and `execFileSync` of `node:child_process`, for every process Picky starts. Change the import and nothing else:
 * on POSIX the call goes to Node as it is. On Windows it also
 *
 * - hides the console window a program would flash open (`windowsHide`, always);
 * - finds a program by its `PATHEXT` name on the child's `PATH` and starts that file by its full path. Given a bare name, Windows looks in
 *   the child's folder first, so a project with a `git.exe` in it would run that one. A name that is not on `PATH` is `ENOENT`;
 * - starts `.cmd` and `.bat` files (npm, pnpm), which Node refuses without a shell
 *   (CVE-2024-27980), as `cmd.exe /d /s /c "..."` with every argument quoted, so an argument cannot become a command;
 * - starts Picky's own `.cmd` launchers (`platform/node-launcher.ts`) as the Node process behind them, without `cmd.exe`;
 * - gives the child an environment without keys that differ only in case (`platform/env.ts`).
 *
 * A call that sets `shell` itself keeps its command and arguments as they are. A batch file runs below `cmd.exe`, so `child.kill()` ends
 * only that shell: stop such a process with `killProcessTree` (`platform/process-tree.ts`).
 *
 * `cmd.exe` limits what a batch file can be given. These calls throw a `TypeError` at once, as Node does for an argument with a NUL:
 *
 * - an argument with a line break;
 * - a command line over 8,191 characters after quoting (one `%` takes 8);
 * - a network folder (`\\server\share`) as `cwd`, which cmd.exe silently replaces with the Windows folder.
 *
 * So a program that takes any text, such as npm, is started as `node.exe` with its JavaScript entry, not through its `.cmd`; for Picky's
 * own launchers that happens here.
 * What a batch file starts by name is not looked for in the current folder either (`NoDefaultCurrentDirectoryInExePath`).
 */
import { execFile as nodeExecFile, execFileSync as nodeExecFileSync, spawn as nodeSpawn } from "node:child_process";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { copyEnvironment, environmentValue, pathOf } from "./env.js";
import { findExecutable, type FindExecutableOptions } from "./find-executable.js";
import { launcherArguments, nodeLauncherCommand } from "./node-launcher.js";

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
  return `${windowsFolder(env)}\\System32\\${relativePath}`;
}

function windowsFolder(env: NodeJS.ProcessEnv): string {
  return environmentValue(env, "SystemRoot", "win32")?.trim() || "C:\\Windows";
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
  const cwd = options.cwd instanceof URL ? fileURLToPath(options.cwd) : options.cwd;
  const program = win32.isAbsolute(command) && nodeLauncherCommand(command) ? command : programFile(command, cwd, options.env, processEnv, rules.isExecutable);
  const batchFile = BATCH_FILE.test(program) ? program : undefined;
  if (batchFile === undefined) return { command: program, args, options: hidden };
  const [node, ...nodeArgs] = nodeLauncherCommand(batchFile) ?? [];
  if (node !== undefined) return { command: node, args: [...nodeArgs, ...launcherArguments(args)], options: hidden };
  return prepareBatchFile(batchFile, args, cwd, hidden, processEnv);
}

function prepareBatchFile<Options extends CommandOptions>(
  batchFile: string,
  args: readonly string[],
  cwd: string | undefined,
  hidden: Options,
  processEnv: NodeJS.ProcessEnv,
): PreparedCommand<Options> {
  if (/^[\\/]{2}/.test(cwd ?? process.cwd())) throw new TypeError(`A .cmd or .bat file cannot run in the network folder ${cwd ?? process.cwd()}`);
  const shell = windowsSystemProgram("cmd.exe", processEnv);
  // `/e:on` is what the `%` escape needs, `/v:off` keeps `!` plain, and both can be set otherwise in the registry.
  const shellArgs = ["/d", "/e:on", "/v:off", "/s", "/c", `"${batchCommandLine(batchFile, args)}"`];
  const length = [shell, ...shellArgs].join(" ").length;
  if (length > MAX_CMD_LINE) throw new TypeError(`The command line of ${batchFile} has ${length} characters; cmd.exe takes ${MAX_CMD_LINE}`);
  const env = hidden.env ?? copyEnvironment(processEnv, "win32");
  if (environmentValue(env, NO_CWD_SEARCH, "win32") === undefined) env[NO_CWD_SEARCH] = "1";
  return { command: shell, args: shellArgs, options: { ...hidden, env, windowsVerbatimArguments: true } };
}

const BATCH_FILE = /\.(?:cmd|bat)$/i;
const MAX_CMD_LINE = 8_191;
const NO_CWD_SEARCH = "NoDefaultCurrentDirectoryInExePath";

/** The file to start. One that is not there gives Node a path it answers with `ENOENT`, where a bare name would make it search the child's folder. */
function programFile(
  command: string,
  cwd: string | undefined,
  childEnv: NodeJS.ProcessEnv | undefined,
  processEnv: NodeJS.ProcessEnv,
  isExecutable: FindExecutableOptions["isExecutable"],
): string {
  const env = childEnv ?? processEnv;
  const found = findExecutable(command, {
    platform: "win32",
    env,
    // Node, too, uses this process's PATH for a child whose environment has none.
    pathValue: pathOf(env, "win32") ?? pathOf(processEnv, "win32"),
    ...(cwd === undefined ? {} : { cwd }),
    ...(isExecutable ? { isExecutable } : {}),
  });
  if (found !== undefined) return found;
  // Node refuses a batch file before it looks whether it exists.
  if (/[\\/]/.test(command) && !BATCH_FILE.test(command)) return command;
  return `${windowsFolder(processEnv)}\\program not found\\${win32.basename(command)}.exe`;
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
export const execFile = Object.assign(execFilePrepared as typeof nodeExecFile, { [promisify.custom]: execFilePromise as typeof nodeExecFile.__promisify__ });
export const execFileSync = execFileSyncPrepared as typeof nodeExecFileSync;
