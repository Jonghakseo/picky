/**
 * Keeps `git` from opening Apple's "install the command line developer tools" dialog.
 *
 * On a Mac with neither Xcode nor the Command Line Tools, `/usr/bin/git` is a stub: running it
 * shows that install dialog and then fails. Picky runs `git` for the dock chip, the review window,
 * worktrees, and memory cleanup, and an agent's shell runs it too, so a person who only asked Picky
 * to tidy a folder got a developer-tools prompt (found on a clean macOS 27 install, 2026-11-11).
 *
 * The fix is one small script placed on `PATH` directly before `/usr/bin`. With developer tools
 * present it hands over to the real `git`; without them it fails like a missing command, with a
 * sentence an agent can pass on. A `git` the user installed elsewhere (Homebrew) sits earlier on
 * `PATH` and is never touched. Nothing is written to the user's shell.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { joinPathList, pathOf, setPath, splitPathList } from "./env.js";

const SYSTEM_BIN = "/usr/bin";
const SYSTEM_GIT = "/usr/bin/git";

/** Where a real `git` lives, in the order `xcrun` looks for a developer folder. `$DEVELOPER_DIR` is checked by the script itself. */
export const DEVELOPER_GIT_CANDIDATES: readonly string[] = [
  "/var/db/xcode_select_link/usr/bin/git",
  "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
  "/Library/Developer/CommandLineTools/usr/bin/git",
];

export const GIT_UNAVAILABLE_MESSAGE =
  "git: not available on this Mac. Neither Xcode nor the Command Line Tools are installed, and Picky did not open Apple's install dialog. Continue without git; if git is needed, tell the user they can install it with `xcode-select --install`.";

export function gitShimDirectory(appSupportDir: string): string {
  return path.join(appSupportDir, "shims");
}

export interface GitShimScriptInput {
  systemGit?: string;
  candidates?: readonly string[];
}

export function gitShimScript(input: GitShimScriptInput = {}): string {
  const systemGit = input.systemGit ?? SYSTEM_GIT;
  const candidates = input.candidates ?? DEVELOPER_GIT_CANDIDATES;
  const quoted = candidates.map((candidate) => shellQuote(candidate)).join(" ");
  return [
    "#!/bin/sh",
    "# Written by Picky. Runs the system git only when developer tools are installed, because without",
    "# them /usr/bin/git opens Apple's install dialog instead of running.",
    `for candidate in "\${DEVELOPER_DIR:+$DEVELOPER_DIR/usr/bin/git}" ${quoted}; do`,
    `  if [ -n "$candidate" ] && [ -x "$candidate" ]; then exec ${shellQuote(systemGit)} "$@"; fi`,
    "done",
    `echo ${shellQuote(GIT_UNAVAILABLE_MESSAGE)} >&2`,
    "exit 127",
    "",
  ].join("\n");
}

/** `PATH` with the shim folder directly before `/usr/bin`, or at the end when `/usr/bin` is not listed (callers that append it later still find the shim first). */
export function withGitShimBeforeSystemBin(pathValue: string | undefined, shimDirectory: string): string {
  // A macOS `PATH`, whatever this runs on.
  const entries = splitPathList(pathValue, "darwin");
  if (entries.includes(shimDirectory)) return joinPathList(entries, "darwin");
  const systemIndex = entries.indexOf(SYSTEM_BIN);
  if (systemIndex === -1) return joinPathList([...entries, shimDirectory], "darwin");
  return joinPathList([...entries.slice(0, systemIndex), shimDirectory, ...entries.slice(systemIndex)], "darwin");
}

/**
 * Writes the shim (only when its content changed) and puts it on this process's `PATH`. macOS only.
 * A failure to write leaves `PATH` alone: a missing shim costs the old behavior, never a broken `git`.
 */
export function exposeGitShim(appSupportDir: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): void {
  if (platform !== "darwin") return;
  const directory = gitShimDirectory(appSupportDir);
  const file = path.join(directory, "git");
  const script = gitShimScript();
  try {
    if (readIfPresent(file) !== script) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(file, script, { mode: 0o755 });
    }
    chmodSync(file, 0o755);
  } catch {
    return;
  }
  setPath(env, withGitShimBeforeSystemBin(pathOf(env, platform), directory), platform);
}

function readIfPresent(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
