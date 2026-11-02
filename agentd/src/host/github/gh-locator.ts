import { accessSync, constants, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { extraToolDirectories, homebrewToolDirectories } from "../../platform/tool-path.js";
import { ghBinaryPath, ghLinkDirectory, ghToolsRoot } from "./gh-paths.js";
import { compareGhVersions, isGhVersionName, parseGhVersion } from "./gh-version.js";

/**
 * Finds the `gh` the Host uses (docs/github-connector-plan.md 4.1). One search, used by the GitHub connector and by the repository
 * worker's process runner, so the card, the PR badge, and the watch all run the same binary. The order:
 *
 * 1. The `PATH` the Host runs with. The app builds it for the daemons (`PickyAgentDaemonLauncher.augmentedExecutablePATH`), so it
 *    already stands for the user's shell plus the usual tool folders.
 * 2. `extraToolDirectories()`, for a Host started with a bare `PATH` (Finder).
 * 3. The copy Picky downloaded, newest version first.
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
}

interface SearchEntry {
  directory: string;
  source: GhSource;
}

/** Which kind of install a folder on `PATH` is. A guess from the folder name: it is only shown to the user. */
export function classifyGhDirectory(directory: string, appSupportDir?: string): GhSource {
  const resolved = path.resolve(directory);
  if (appSupportDir !== undefined && resolved.startsWith(path.join(path.resolve(appSupportDir), "Tools") + path.sep)) return "picky";
  if (homebrewToolDirectories().includes(resolved) || /\/(homebrew|cellar|\.linuxbrew)\//i.test(`${resolved}/`)) return "homebrew";
  return "path";
}

/** The folders to look in, first match wins. A folder that appears twice keeps its first place. */
export function ghSearchOrder(input: GhLocatorInput, installedVersions: readonly string[]): SearchEntry[] {
  const entries: SearchEntry[] = [];
  const seen = new Set<string>();
  const add = (directory: string): void => {
    const key = path.resolve(directory);
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ directory, source: classifyGhDirectory(directory, input.appSupportDir) });
  };
  for (const directory of (input.pathValue ?? "").split(path.delimiter)) if (directory) add(directory);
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
};

export function locateGhSync(input: GhLocatorInput, fileSystem: GhLocatorFileSystem = nodeGhFileSystem): GhLocation | undefined {
  const installed = input.appSupportDir === undefined ? [] : fileSystem.installedPickyVersions(input.appSupportDir);
  for (const entry of ghSearchOrder(input, installed)) {
    const candidate = path.join(entry.directory, "gh");
    if (fileSystem.isExecutableFile(candidate)) return { path: candidate, source: entry.source };
  }
  return undefined;
}

/** What the connector reports about the `gh` it found. */
export interface GhTool extends GhLocation {
  version?: string;
}

export interface GhLocateOptions {
  env?: NodeJS.ProcessEnv;
  appSupportDir?: string | undefined;
  extraDirectories?: readonly string[];
  fileSystem?: GhLocatorFileSystem;
  /** Runs `gh --version` and returns its output; absent or failing means the version is unknown. */
  readVersionOutput?: (ghPath: string) => Promise<string | undefined>;
}

export async function locateGh(options: GhLocateOptions): Promise<GhTool | undefined> {
  const location = locateGhSync(
    { pathValue: (options.env ?? process.env).PATH, extraDirectories: options.extraDirectories ?? extraToolDirectories(), appSupportDir: options.appSupportDir },
    options.fileSystem,
  );
  if (!location) return undefined;
  const output = await options.readVersionOutput?.(location.path).catch(() => undefined);
  const version = output === undefined ? undefined : parseGhVersion(output);
  return { ...location, ...(version === undefined ? {} : { version }) };
}
