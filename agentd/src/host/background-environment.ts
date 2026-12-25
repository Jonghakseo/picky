import { readFileSync } from "node:fs";
import path from "node:path";
import { copyEnvironment, joinPathList, pathListIncludes, pathOf, setPath, splitPathList } from "../platform/env.js";
import { executableNames, isExecutableFile } from "../platform/find-executable.js";
import { expandHome, pathFor, toNativePath } from "../platform/paths.js";
import { launchPathFallbacks, piSearchFallbacks } from "../platform/tool-path.js";
import type { BuildInfo } from "./lifetime.js";
import { HOST_LIFETIME_ENV } from "./lifetime.js";

/**
 * The launch environment a background Host builds for itself and its daemons (docs/host-background-mode.md, "Launch environment").
 * In the app's lifetime the app builds it (`baseLaunchEnvironment`, `applyPrimaryEnvironment`, `applyPersistedSettingsEnvironment`,
 * and `augmentedExecutablePATH` in `Picky/PickyAgentDaemonLauncher.swift`); launchd starts a background Host with almost nothing, so
 * the Host does the same work from the app's settings file, which it only reads. Values the primary keeps in its core settings are
 * not here: the primary reads them itself.
 */

/** The app's settings this environment is made from: `PickySettings` Codable keys in `<app support>/Settings/settings.json`. */
export interface AppLaunchSettings {
  defaultCwd?: string;
  mainAgentCwd?: string;
  piBinaryPath?: string;
  piCodingAgentDir?: string;
  mainAgentModelPattern?: string;
  mainAgentThinkingLevel?: string;
  pickleAgentModelPattern?: string;
  pickleAgentThinkingLevel?: string;
  mainAgentDisplayName?: string;
  archivedPickleAutoDeleteEnabled?: boolean;
}

export function appSettingsPath(appSupportDir: string): string {
  return path.join(appSupportDir, "Settings", "settings.json");
}

const MAIN_THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const PICKLE_THINKING_LEVELS = new Set(["automatic", ...MAIN_THINKING_LEVELS]);

/**
 * Reads the keys above, each on its own: a key that is missing or of another type is left out, as the app's decoder falls back to its
 * default for it. A missing or unreadable file is no settings at all.
 */
export function readAppLaunchSettings(appSupportDir: string): AppLaunchSettings {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(appSettingsPath(appSupportDir), "utf8"));
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null) return {};
  const object = raw as Record<string, unknown>;
  const text = (key: keyof AppLaunchSettings): string | undefined => (typeof object[key] === "string" ? object[key] : undefined);
  const settings: AppLaunchSettings = {};
  for (const key of ["defaultCwd", "mainAgentCwd", "piBinaryPath", "piCodingAgentDir", "mainAgentModelPattern", "pickleAgentModelPattern", "mainAgentDisplayName"] as const) {
    const value = text(key);
    if (value !== undefined) settings[key] = value;
  }
  const mainThinking = text("mainAgentThinkingLevel");
  if (mainThinking !== undefined && MAIN_THINKING_LEVELS.has(mainThinking)) settings.mainAgentThinkingLevel = mainThinking;
  const pickleThinking = text("pickleAgentThinkingLevel");
  if (pickleThinking !== undefined && PICKLE_THINKING_LEVELS.has(pickleThinking)) settings.pickleAgentThinkingLevel = pickleThinking;
  if (typeof object.archivedPickleAutoDeleteEnabled === "boolean") settings.archivedPickleAutoDeleteEnabled = object.archivedPickleAutoDeleteEnabled;
  return settings;
}

export interface BackgroundLaunchInput {
  /** The environment the Host was started with (launchd's, or a developer's shell). */
  env: NodeJS.ProcessEnv;
  appSupportDir: string;
  token: string;
  settings: AppLaunchSettings;
  build: BuildInfo;
  homeDir: string;
  platform?: NodeJS.Platform;
  isExecutableFile?: (file: string) => boolean;
}

/** The app's defaults where the settings file names nothing (`PickySettings.defaults`). */
export const DEFAULT_HOST_PORT = "17631";
const DEFAULT_MAIN_THINKING_LEVEL = "off";
const DEFAULT_MAIN_AGENT_NAME = "Picky";

/**
 * The environment the primary starts with, and every child's is derived from (`host/environment.ts`). A setting the file holds wins;
 * otherwise a value the Host was started with is kept (a developer's shell, a test), otherwise the app's default. No app pid and no
 * app run id: nothing ties these daemons to an app process.
 */
export function buildBackgroundLaunchEnvironment(input: BackgroundLaunchInput): NodeJS.ProcessEnv {
  const platform = input.platform ?? process.platform;
  const env = copyEnvironment(input.env, platform);

  setPath(env, augmentedPath(env, input.homeDir, platform), platform);
  env.PICKY_AGENTD_TOKEN = input.token;
  env[HOST_LIFETIME_ENV] = "background";
  delete env.PICKY_AGENTD_PARENT_PID;
  delete env.PICKY_APP_RUN_ID;
  setOrRemove(env, "PICKY_APP_VERSION", input.build.appVersion);
  env.PICKY_APP_SUPPORT_DIR = input.appSupportDir;
  applyPi(env, input.settings, input.homeDir, platform, input.isExecutableFile ?? ((file) => isExecutableFile(file, { platform, env })));
  applyPrimary(env, input.settings, input.homeDir, input.appSupportDir, platform);
  applyPersisted(env, input.settings);
  return env;
}

/** Pi's own folder: the setting's, else the environment's, else the one in the user's home. */
export function piAgentDir({ piCodingAgentDir }: Pick<AppLaunchSettings, "piCodingAgentDir">, env: NodeJS.ProcessEnv, homeDir: string, platform: NodeJS.Platform = process.platform): string {
  return normalizedPath(piCodingAgentDir, homeDir, platform) ?? normalizedPath(env.PI_CODING_AGENT_DIR, homeDir, platform) ?? pathFor(platform).join(homeDir, ".pi", "agent");
}

/** Pi, as `PickyPiInstallation.resolve` finds it, and its `bin` first on `PATH` (`baseLaunchEnvironment`). */
function applyPi(env: NodeJS.ProcessEnv, settings: AppLaunchSettings, homeDir: string, platform: NodeJS.Platform, isExecutable: (file: string) => boolean): void {
  const { join } = pathFor(platform);
  // On Windows the file is `pi.cmd` or `pi.exe`, also where the user's setting leaves the extension out.
  const executableAt = (file: string): string | undefined => executableNames(file, { platform, env }).find(isExecutable);
  const configuredBinary = normalizedPath(settings.piBinaryPath, homeDir, platform);
  const configuredAgentDir = normalizedPath(settings.piCodingAgentDir, homeDir, platform);
  const environmentAgentDir = normalizedPath(env.PI_CODING_AGENT_DIR, homeDir, platform);
  const agentDir = piAgentDir(settings, env, homeDir, platform);
  const binary = configuredBinary !== undefined
    ? executableAt(configuredBinary)
    : [configuredAgentDir, environmentAgentDir].map((dir) => (dir ? executableAt(join(dir, "bin", "pi")) : undefined)).find((found) => found !== undefined)
      ?? findPi(pathOf(env, platform), homeDir, platform, executableAt);
  env.PI_CODING_AGENT_DIR = agentDir;
  delete env.PICKY_PI_BINARY_PATH;
  if (binary !== undefined) env.PICKY_PI_BINARY_PATH = binary;
  const piBin = join(agentDir, "bin");
  const entries = splitPathList(pathOf(env, platform), platform);
  if (!pathListIncludes(entries, piBin, platform)) setPath(env, joinPathList([piBin, ...entries], platform), platform);
}

/** The primary's own values (`applyPrimaryEnvironment`). The Host listens on the port the app has always used. */
function applyPrimary(env: NodeJS.ProcessEnv, settings: AppLaunchSettings, homeDir: string, appSupportDir: string, platform: NodeJS.Platform): void {
  env.PICKY_AGENTD_MODE = "primary";
  env.PICKY_AGENTD_PORT = env.PICKY_AGENTD_PORT?.trim() || DEFAULT_HOST_PORT;
  const defaultCwd = normalizedPath(settings.defaultCwd, homeDir, platform) ?? (env.PICKY_DEFAULT_CWD?.trim() || pathFor(platform).join(appSupportDir, "Workspace"));
  env.PICKY_DEFAULT_CWD = defaultCwd;
  // The app's decoder falls back to the decoded `defaultCwd` for a missing `mainAgentCwd`.
  const mainAgentFallback = settings.defaultCwd !== undefined ? defaultCwd : env.PICKY_MAIN_AGENT_CWD?.trim() || defaultCwd;
  env.PICKY_MAIN_AGENT_CWD = normalizedPath(settings.mainAgentCwd, homeDir, platform) ?? mainAgentFallback;
  env.PICKY_MAIN_AGENT_THINKING_LEVEL = settings.mainAgentThinkingLevel ?? (env.PICKY_MAIN_AGENT_THINKING_LEVEL?.trim() || DEFAULT_MAIN_THINKING_LEVEL);
  setOrRemove(env, "PICKY_MAIN_AGENT_MODEL", settings.mainAgentModelPattern ?? env.PICKY_MAIN_AGENT_MODEL);
  setOrRemove(env, "PICKY_PICKLE_MODEL", settings.pickleAgentModelPattern ?? env.PICKY_PICKLE_MODEL);
  const pickleThinking = settings.pickleAgentThinkingLevel ?? env.PICKY_PICKLE_THINKING_LEVEL;
  setOrRemove(env, "PICKY_PICKLE_THINKING_LEVEL", pickleThinking === "automatic" ? undefined : pickleThinking);
  for (const key of ["PICKY_AGENTD_SESSION_ID", "PICKY_AGENTD_SESSION_CWD", "PICKY_AGENTD_PRIMARY_URL"]) delete env[key];
}

/** `applyPersistedSettingsEnvironment`. The daemon normalizes the name and falls back to the default for one it cannot use. */
function applyPersisted(env: NodeJS.ProcessEnv, settings: AppLaunchSettings): void {
  const autoDelete = settings.archivedPickleAutoDeleteEnabled;
  env.PICKY_ARCHIVED_PICKLE_AUTO_DELETE = autoDelete === undefined ? env.PICKY_ARCHIVED_PICKLE_AUTO_DELETE?.trim() || "1" : autoDelete ? "1" : "0";
  env.PICKY_MAIN_AGENT_DISPLAY_NAME = settings.mainAgentDisplayName ?? (env.PICKY_MAIN_AGENT_DISPLAY_NAME?.trim() || DEFAULT_MAIN_AGENT_NAME);
}

/** `PATH` with the app's fallback folders appended, each once, after what it already holds. */
export function augmentedPath(env: NodeJS.ProcessEnv, homeDir: string, platform: NodeJS.Platform = process.platform): string {
  const entries = splitPathList(pathOf(env, platform), platform);
  for (const fallback of launchPathFallbacks(homeDir, env, platform)) {
    if (!pathListIncludes(entries, fallback, platform)) entries.push(fallback);
  }
  return joinPathList(entries, platform);
}

function findPi(pathValue: string | undefined, homeDir: string, platform: NodeJS.Platform, executableAt: (file: string) => string | undefined): string | undefined {
  const { join } = pathFor(platform);
  const directories = [...splitPathList(pathValue, platform), join(homeDir, ".pi", "agent", "bin"), ...piSearchFallbacks(platform)];
  const seen = new Set<string>();
  for (const directory of directories) {
    const normalized = normalizedPath(directory, homeDir, platform);
    if (normalized === undefined || seen.has(normalized)) continue;
    seen.add(normalized);
    const found = executableAt(join(normalized, "pi"));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Trimmed, `~` expanded, and normalized (on Windows also a Git Bash path made native), without a separator at its end, as `standardizingPath` leaves it; undefined for an empty value. */
function normalizedPath(value: string | undefined, homeDir: string, platform: NodeJS.Platform): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const { normalize, parse, sep } = pathFor(platform);
  const normalized = normalize(expandHome(toNativePath(trimmed, platform), homeDir, platform));
  // A drive or the file system's own root is nothing without its separator.
  return normalized.endsWith(sep) && normalized.length > parse(normalized).root.length ? normalized.slice(0, -sep.length) : normalized;
}

function setOrRemove(env: NodeJS.ProcessEnv, key: string, value: string | undefined): void {
  const trimmed = value?.trim();
  if (trimmed) env[key] = trimmed;
  else delete env[key];
}
