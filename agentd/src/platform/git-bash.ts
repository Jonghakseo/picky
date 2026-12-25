/**
 * The bash of the agent's shell tool on Windows, for the Host, which does not load the Pi SDK. The order is the SDK's (`getShellConfig` in
 * its `utils/shell.js`): the user's `shellPath`, Git for Windows in its usual folders, the one whose git is on PATH, any other bash on
 * PATH. `git-bash.test.ts` compares the two on Windows. WSL's `bash.exe` is passed over: it runs in another system, with other files.
 *
 * The command goes in an environment variable, as the SDK passes it, because a Windows bash cuts a long quoted argument.
 */
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { copyEnvironment, environmentValue, pathOf, splitPathList } from "./env.js";
import { findExecutable } from "./find-executable.js";
import { execFileSync } from "./spawn.js";

const COMMAND_ENV = "PI_BASH_COMMAND";
const RUN_COMMAND = `eval -- "unset ${COMMAND_ENV}; $${COMMAND_ENV}"`;

export interface FindGitBashOptions {
  env?: NodeJS.ProcessEnv;
  exists?: (file: string) => boolean;
  /** What `git var GIT_SHELL_PATH` prints for this git. */
  gitShellPath?: (git: string) => string;
}

export function findGitBash(shellPath: string | undefined, options: FindGitBashOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  if (shellPath) return exists(shellPath) ? shellPath : undefined;
  const usual = ["ProgramFiles", "ProgramFiles(x86)"].flatMap((name) => environmentValue(env, name, "win32") ?? []).map((folder) => win32.join(folder, "Git", "bin", "bash.exe"));
  const found = usual.find(exists);
  if (found) return found;
  const onPath = (name: string): string | undefined => findExecutable(name, { platform: "win32", env, isExecutable: exists });
  const git = onPath("git.exe");
  const besideGit = git && bashOfGit(git, options.gitShellPath ?? askGit);
  if (besideGit && exists(besideGit)) return besideGit;
  const folder = splitPathList(pathOf(env, "win32"), "win32").find((entry) => !isWslFolder(entry) && exists(win32.join(entry, "bash.exe")));
  return folder === undefined ? undefined : win32.join(folder, "bash.exe");
}

/** The program, arguments, and environment that run `command` in this bash. */
export function gitBashInvocation(bash: string, command: string, env: NodeJS.ProcessEnv): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  return { command: bash, args: ["-c", RUN_COMMAND], env: { ...copyEnvironment(env, "win32"), [COMMAND_ENV]: command } };
}

/** Git names `<root>\usr\bin\sh.exe`. The bash in `<root>\bin` is the one that sets up a PATH with the Unix tools. */
function bashOfGit(git: string, gitShellPath: (git: string) => string): string | undefined {
  try {
    const shell = win32.normalize(gitShellPath(git).trim());
    const suffix = "\\usr\\bin\\sh.exe";
    return shell.toLowerCase().endsWith(suffix) ? `${shell.slice(0, -suffix.length)}\\bin\\bash.exe` : undefined;
  } catch {
    return undefined;
  }
}

const askGit = (git: string): string => execFileSync(git, ["var", "GIT_SHELL_PATH"], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] });
const isWslFolder = (folder: string): boolean => /[\\/](?:system32|sysnative|windowsapps)[\\/]*$/i.test(folder);
