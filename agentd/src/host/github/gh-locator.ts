import { accessSync, constants, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathOf, splitPathList } from "../../platform/env.js";
import { executableNames } from "../../platform/find-executable.js";
import { folderKey, toForwardSlashes } from "../../platform/paths.js";
import { execFileSync } from "../../platform/spawn.js";
import { extraToolDirectories, homebrewToolDirectories } from "../../platform/tool-path.js";
import { ghBinaryPath, ghLinkDirectory, ghToolsRoot } from "./gh-paths.js";
import { MIN_GH_VERSION } from "./gh-pins.js";
import { compareGhVersions, isGhVersionName, parseGhVersion } from "./gh-version.js";

/**
 * Finds the `gh` the Host uses (docs/github-connector-plan.md 4.1). One search, used by the GitHub connector and by the repository
 * worker's process runner, so the card, the PR badge, and the watch all run the same binary. The order:
 *
 * 1. The `PATH` the Host runs with. The app builds it for the daemons (`PickyAgentDaemonLauncher.augmentedExecutablePATH`), so it
 *    already stands for the user's shell plus the usual tool folders.
 * 2. `extraToolDirectories()`, for a Host started with a bare `PATH` (Finder).
 * 3. The copy Picky downloaded, newest version first.
 *
 * A `gh` found in step 1 or 2 that is older than `MIN_GH_VERSION` is passed over: it cannot report its login status, so the card would be stuck asking
 * the user to update it. The search goes on to Picky's copy, and the connector downloads one when there is none. A `gh` whose version
 * cannot be read is used as before.
 */

export type GhSource = "homebrew" | "path" | "picky";

export interface GhLocation {
  path: string;
  source: GhSource;
}

export interface GhLocatorInput {
  /** The `PATH` to search. */
  pathValue: string | undefined;
  extraDirectories: readonly string[];
  /** Without it the Picky copy is not searched. */
  appSupportDir?: string | undefined;
}

export interface GhLocatorFileSystem {
  isExecutableFile(file: string): boolean;
  /** The version folders under `Tools/gh`, any order. */
  installedPickyVersions(appSupportDir: string): string[];
  /** The version `file --version` prints, or undefined when it cannot be read. Without it no `gh` is passed over. */
  readVersion?(file: string): string | undefined;
}

/** A `gh` the search passed over because it is older than `MIN_GH_VERSION`. */
export interface GhPassedOver {
  path: string;
  version: string;
}

export function isGhTooOld(version: string | undefined): version is string {
  return version !== undefined && compareGhVersions(version, MIN_GH_VERSION) < 0;
}

/**
 * The versions read so far, per file, valid while the file stays the same (an upgrade replaces it). The connector's look reads
 * versions without blocking and fills this, so the repository runner's synchronous search in the same thread rarely starts `gh` itself.
 */
const versionCache = new Map<string, { stamp: string; version: string | undefined }>();

function fileStamp(file: string): string | undefined {
  try {
    const stat = statSync(file);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return undefined;
  }
}

function cachedVersion(file: string): { version: string | undefined } | undefined {
  const entry = versionCache.get(file);
  return entry !== undefined && entry.stamp === fileStamp(file) ? { version: entry.version } : undefined;
}

function rememberVersion(file: string, version: string | undefined): void {
  const stamp = fileStamp(file);
  if (stamp !== undefined) versionCache.set(file, { stamp, version });
}

interface SearchEntry {
  directory: string;
  source: GhSource;
}

/** Which kind of install a folder on `PATH` is. A guess from the folder name: it is only shown to the user. */
export function classifyGhDirectory(directory: string, appSupportDir?: string): GhSource {
  const resolved = path.resolve(directory);
  if (appSupportDir !== undefined && folderKey(resolved).startsWith(folderKey(path.join(path.resolve(appSupportDir), "Tools")) + path.sep)) return "picky";
  if (homebrewToolDirectories().includes(resolved) || /\/(homebrew|cellar|\.linuxbrew)\//i.test(`${toForwardSlashes(resolved)}/`)) return "homebrew";
  return "path";
}

/** The folders to look in, first match wins. A folder that appears twice keeps its first place. */
export function ghSearchOrder(input: GhLocatorInput, installedVersions: readonly string[]): SearchEntry[] {
  const entries: SearchEntry[] = [];
  const seen = new Set<string>();
  const add = (directory: string): void => {
    const key = folderKey(path.resolve(directory));
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ directory, source: classifyGhDirectory(directory, input.appSupportDir) });
  };
  for (const directory of splitPathList(input.pathValue)) add(directory);
  for (const directory of input.extraDirectories) add(directory);
  if (input.appSupportDir !== undefined) {
    for (const version of [...installedVersions].sort((a, b) => compareGhVersions(b, a))) add(path.dirname(ghBinaryPath(input.appSupportDir, version)));
    add(ghLinkDirectory(input.appSupportDir));
  }
  return entries;
}

export const nodeGhFileSystem: GhLocatorFileSystem = {
  isExecutableFile(file) {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  },
  installedPickyVersions(appSupportDir) {
    try {
      return readdirSync(ghToolsRoot(appSupportDir)).filter(isGhVersionName);
    } catch {
      return [];
    }
  },
  readVersion(file) {
    const cached = cachedVersion(file);
    if (cached) return cached.version;
    let version: string | undefined;
    try {
      version = parseGhVersion(execFileSync(file, ["--version"], { encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] }));
    } catch {
      version = undefined;
    }
    rememberVersion(file, version);
    return version;
  },
};

/** Every executable `gh` in search order. */
function executableCandidates(input: GhLocatorInput, fileSystem: GhLocatorFileSystem): GhLocation[] {
  const installed = input.appSupportDir === undefined ? [] : fileSystem.installedPickyVersions(input.appSupportDir);
  return ghSearchOrder(input, installed)
    // On Windows the candidates are only names `PATHEXT` makes a program (`gh.exe`, a `gh.cmd` shim), since `X_OK` holds for any file there.
    .flatMap((entry) => executableNames("gh").map((name) => ({ path: path.join(entry.directory, name), source: entry.source })))
    .filter((candidate) => fileSystem.isExecutableFile(candidate.path));
}

export function locateGhSync(input: GhLocatorInput, fileSystem: GhLocatorFileSystem = nodeGhFileSystem): GhLocation | undefined {
  for (const candidate of executableCandidates(input, fileSystem)) {
    // Picky's copies are pinned at or above the minimum: their version is not read.
    if (candidate.source !== "picky" && isGhTooOld(fileSystem.readVersion?.(candidate.path))) continue;
    return candidate;
  }
  return undefined;
}

/** What the connector reports about the `gh` it found. */
export interface GhTool extends GhLocation {
  version?: string;
}

/** The connector's look: the `gh` to use, and the user's `gh` it passed over for being too old, if any. */
export interface GhLookup {
  tool: GhTool | undefined;
  passedOver?: GhPassedOver;
}

export interface GhLocateOptions {
  env?: NodeJS.ProcessEnv;
  appSupportDir?: string | undefined;
  extraDirectories?: readonly string[];
  fileSystem?: GhLocatorFileSystem;
  /** Runs `gh --version` and returns its output; absent or failing means the version is unknown. */
  readVersionOutput?: (ghPath: string) => Promise<string | undefined>;
}

/** The same search as `locateGhSync`, reading versions without blocking. */
export async function locateGh(options: GhLocateOptions): Promise<GhLookup> {
  const candidates = executableCandidates(
    { pathValue: pathOf(options.env ?? process.env), extraDirectories: options.extraDirectories ?? extraToolDirectories(), appSupportDir: options.appSupportDir },
    options.fileSystem ?? nodeGhFileSystem,
  );
  let passedOver: GhPassedOver | undefined;
  for (const candidate of candidates) {
    const output = await options.readVersionOutput?.(candidate.path).catch(() => undefined);
    const version = output === undefined ? undefined : parseGhVersion(output);
    if (options.readVersionOutput) rememberVersion(candidate.path, version);
    if (candidate.source !== "picky" && isGhTooOld(version)) {
      passedOver ??= { path: candidate.path, version };
      continue;
    }
    return { tool: { ...candidate, ...(version === undefined ? {} : { version }) }, ...(passedOver ? { passedOver } : {}) };
  }
  return { tool: undefined, ...(passedOver ? { passedOver } : {}) };
}
