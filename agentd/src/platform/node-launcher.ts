/**
 * Programs Picky puts on `PATH` on Windows (`picky`, `picky-pi`): a Node entry started with the Node inside Picky. On macOS these stay the
 * one `#!/bin/sh` file their installers write.
 *
 * Windows has no single file every caller can start, so a launcher is three files in one folder:
 *
 * - `<name>.mjs` does the work: it sets the environment, chooses the entry, and imports it in the same process, so the exit code, the
 *   standard streams, and the arguments are the entry's own. Its first line is a comment with the Node command that starts it.
 * - `<name>.cmd` is what cmd.exe, PowerShell, and a `PATHEXT` search find. It only runs `node <name>.mjs %*`.
 * - `<name>` without an extension is what Git Bash finds, the shell Pi uses on Windows. It `exec`s the same command, without cmd.exe.
 *
 * Picky's own processes use none of the shells: `platform/spawn.ts` reads the first line of the `.mjs` and starts Node directly. That
 * passes line breaks, which cmd.exe cannot, and leaves one process, so that ending it ends the program.
 *
 * What the `.cmd` has to get right:
 * - cmd.exe reads the file in the console's code page (949 on Korean Windows), so UTF-8 text in it is misread. Paths that are not ASCII,
 *   such as a user folder with a Korean name, are written relative to `%~dp0`; one that cannot be is read under code page 65001 into a
 *   variable, and the console's own code page is set back before Node starts.
 * - `%` is doubled in what is written. `%*` is put in as it came and not expanded again, so an argument is safe when the calling shell
 *   quoted it. PowerShell quotes an argument for a `.cmd` only when it has a space: there `R&D` must be written `'"R&D"'`, or the text
 *   sent on standard input. Only a native `.exe` can fix that.
 * - The exit stands on the line that runs Node: cmd.exe reads a batch file line by line while it runs, so nothing may be read after
 *   Node ends, when an update may have replaced the file. It names Node's exit code through `call`, which expands it only then; a bare
 *   `exit /b` there makes `cmd /c` and PowerShell see 0.
 *
 * What the Git Bash file has to get right: MSYS rewrites arguments that look like POSIX paths, `/compact` into
 * `C:/Program Files/Git/compact`. `keepArguments` turns that off, and passes where `/` and `/tmp` are in the environment, which MSYS does
 * translate, so that the program can resolve the real paths itself (`msysPath`).
 *
 * A native `<name>.exe` will replace the `.cmd` and the Git Bash file later (`PATHEXT` finds an `.exe` first, and Node can start one without
 * a shell). To take their place it must:
 * - read the Node command from the first line of `<name>.mjs` beside it (UTF-8 JSON, no shell and no code page involved) and start that
 *   with the `.mjs`; finding Node any other way would break after an update that moves it. The `.mjs` stays, and with it every rule in it;
 * - pass its arguments on as the text it got, by cutting its own program name off `GetCommandLineW()` instead of splitting and quoting them
 *   again, so that quotes, `&`, `%`, line breaks, and empty arguments survive every shell;
 * - pass its environment, folder, and standard handles on unchanged, open no console window of its own, and add nothing to the environment
 *   but, when Git Bash started it, what `keepArguments` needs. MSYS translates the arguments before the program starts, so no `.exe` can
 *   turn that off for itself: for a program with `keepArguments` the extensionless file has to stay;
 * - wait for Node and exit with its exit code as a full 32-bit number, leave Ctrl+C to Node, and hold Node in a job object that ends it
 *   when the launcher is ended;
 * - be replaced by renaming, since Windows does not overwrite a program that runs (CW-04).
 * `launcherPath` then names the `.exe`, and `platform/spawn.ts` may keep starting the `.mjs` directly.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { renameWithRetry } from "./atomic-file.js";
import { toNativePath } from "./paths.js";

const HEADER = "// picky-launcher ";
const ARGUMENTS_FILE_OPTION = "--picky-launcher-arguments=";
/** Windows takes 32,767 characters for a whole command line. The rest is room for Node, its options, and the paths. */
const MAX_ARGUMENTS_LENGTH = 24_000;
const MSYS_ROOT_ENV = "PICKY_MSYS_ROOT";
const MSYS_TMP_ENV = "PICKY_MSYS_TMP";

export interface WindowsNodeLauncher {
  binDir: string;
  name: string;
  /** The Node program and its own options. */
  execPath: string;
  execArgv?: readonly string[];
  /** The statements of the `.mjs`, after its header. `launcherImport` writes the last one. */
  body: string;
  /** From Git Bash, pass every argument as it was written. */
  keepArguments?: boolean;
}

/** Whether a program Picky puts on `PATH` is the launcher files described above. Elsewhere it is one shell script. */
export function startsThroughLauncherFiles(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}

/** The file a program is started by: `<name>` on POSIX, `<name>.cmd` on Windows. */
export function launcherPath(binDir: string, name: string, platform: NodeJS.Platform = process.platform): string {
  return path.join(binDir, startsThroughLauncherFiles(platform) ? `${name}.cmd` : name);
}

/** The statement that turns the launcher's process into `node <entry> ...args <the caller's arguments>`. */
export function launcherImport(entry: string, args: readonly string[] = []): string {
  const values = [entry, ...args].map((value) => JSON.stringify(value)).join(", ");
  return `process.argv.splice(1, 1, ${values}); await import(pathToFileURL(${JSON.stringify(entry)}).href);`;
}

/** Writes the three files, each only when it changed, and returns the path of the `.cmd`. */
export async function writeWindowsNodeLauncher(launcher: WindowsNodeLauncher): Promise<string> {
  const file = (extension: string) => path.join(launcher.binDir, `${launcher.name}${extension}`);
  await mkdir(launcher.binDir, { recursive: true });
  // The module first: the other two start it.
  await replaceFile(file(".mjs"), launcherModule(launcher));
  await replaceFile(file(""), gitBashScript(launcher, file(".mjs")));
  await replaceFile(file(".cmd"), batchScript(launcher));
  return file(".cmd");
}

function launcherModule(launcher: WindowsNodeLauncher): string {
  return [
    `${HEADER}${JSON.stringify([launcher.execPath, ...(launcher.execArgv ?? [])])}`,
    "// Generated by picky-agentd. Do not edit.",
    'import { readFileSync, rmSync } from "node:fs";',
    'import { pathToFileURL } from "node:url";',
    `if (process.argv.length === 3 && process.argv[2].startsWith(${JSON.stringify(ARGUMENTS_FILE_OPTION)})) {`,
    `  const file = process.argv[2].slice(${ARGUMENTS_FILE_OPTION.length});`,
    '  process.argv.splice(2, 1, ...JSON.parse(readFileSync(file, "utf8")));',
    "  rmSync(file, { force: true });",
    "}",
    // Only for the start of this process: a Git Bash below it must keep translating paths for other programs.
    ...(launcher.keepArguments ? ["delete process.env.MSYS2_ARG_CONV_EXCL;"] : []),
    launcher.body,
    "",
  ].join("\n");
}

/** Exported for its tests: the text depends on the folder alone, and no Mac can run it. */
export function batchScript(launcher: Pick<WindowsNodeLauncher, "binDir" | "name" | "execPath" | "execArgv">): string {
  const words = [launcher.execPath, ...(launcher.execArgv ?? [])].map((word) => batchWord(word, launcher.binDir));
  const variables = words.flatMap((word, index) => (isAscii(word) ? [] : [{ index, line: `set "PICKY_LAUNCHER_${index}=${word}"` }]));
  const command = words.map((word, index) => (isAscii(word) ? `"${word}"` : `"%PICKY_LAUNCHER_${index}%"`)).join(" ");
  return [
    "@echo off",
    "rem Generated by picky-agentd. Do not edit.",
    "setlocal DisableDelayedExpansion",
    ...(variables.length === 0 ? [] : [
      // Some languages end the line `chcp` prints with a period.
      `for /f "tokens=2 delims=:." %%c in ('chcp') do set "PICKY_LAUNCHER_CP=%%c"`,
      "chcp 65001 >nul",
      ...variables.map(({ line }) => line),
      "chcp %PICKY_LAUNCHER_CP% >nul",
    ]),
    `${command} "%~dp0${launcher.name}.mjs" %* & call exit /b %%errorlevel%%`,
    "",
  ].join("\r\n");
}

function batchWord(word: string, binDir: string): string {
  if (/["\r\n]/.test(word)) throw new TypeError("A launcher's command cannot contain a quote or a line break");
  const escaped = word.replaceAll("%", "%%");
  if (isAscii(word) || !path.win32.isAbsolute(word)) return escaped;
  const relative = path.win32.relative(binDir, word);
  return path.win32.isAbsolute(relative) || !isAscii(relative) ? escaped : `%~dp0${relative.replaceAll("%", "%%")}`;
}

function gitBashScript(launcher: WindowsNodeLauncher, moduleFile: string): string {
  const command = [launcher.execPath.replaceAll("\\", "/"), ...(launcher.execArgv ?? []), moduleFile.replaceAll("\\", "/")];
  return [
    "#!/bin/sh",
    "# Generated by picky-agentd. Do not edit.",
    ...(launcher.keepArguments ? [`export MSYS2_ARG_CONV_EXCL='*' ${MSYS_ROOT_ENV}=/ ${MSYS_TMP_ENV}=/tmp`] : []),
    `exec ${command.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ")} "$@"`,
    "",
  ].join("\n");
}

function isAscii(value: string): boolean {
  return !/[^\x20-\x7e]/.test(value);
}

async function replaceFile(file: string, text: string): Promise<void> {
  // A second start with the same build changes nothing, so it cannot meet a shell that is reading the file.
  if (await readFile(file, "utf8").catch(() => undefined) === text) return;
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, text, "utf8");
  await renameWithRetry(temporary, file);
}

/** The Node command behind a `.cmd` this module wrote, to start without cmd.exe; undefined for any other batch file. */
export function nodeLauncherCommand(batchFile: string): string[] | undefined {
  if (!/\.cmd$/i.test(batchFile)) return undefined;
  const moduleFile = batchFile.replace(/\.cmd$/i, ".mjs");
  try {
    const [header = ""] = readFileSync(moduleFile, "utf8").split("\n", 1);
    if (!header.startsWith(HEADER)) return undefined;
    const command: unknown = JSON.parse(header.slice(HEADER.length));
    return Array.isArray(command) && command.length > 0 && command.every((word) => typeof word === "string") ? [...command, moduleFile] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The arguments to give a launcher's `.mjs`: as they are, or, when a command line could not hold them (a subagent's task is one argument),
 * a file with them that the `.mjs` reads and removes. Only its owner can read the file.
 */
export function launcherArguments(args: readonly string[]): readonly string[] {
  // Every quote and backslash may take two characters, and every argument has quotes and a space around it.
  const length = args.reduce((sum, arg) => sum + arg.length + (arg.match(/["\\]/g)?.length ?? 0) + 3, 0);
  if (length <= MAX_ARGUMENTS_LENGTH) return args;
  const file = path.join(tmpdir(), `picky-launcher-${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify(args), { mode: 0o600, flag: "wx" });
  return [`${ARGUMENTS_FILE_OPTION}${file}`];
}

/**
 * A path from the command line as Windows writes it. Besides a drive (`/c/x`), a program behind a `keepArguments` launcher gets Git
 * Bash's own folders untranslated: `/tmp/x` and `/usr/x`. Any other value, and every value on POSIX, is returned unchanged.
 */
export function msysPath(value: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const native = toNativePath(value, platform);
  if (platform !== "win32" || native !== value || !/^\/(?!\/)/.test(value)) return native;
  const temporary = env[MSYS_TMP_ENV];
  if (temporary && /^\/tmp(?:\/|$)/.test(value)) return path.win32.join(temporary, value.slice("/tmp".length));
  const root = env[MSYS_ROOT_ENV];
  return root ? path.win32.join(root, value) : value;
}
