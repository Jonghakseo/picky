/**
 * The languages the user prefers in the operating system, most preferred first, for text a background process writes for the user
 * (a background Host has no app to ask). macOS keeps them in the global `AppleLanguages` default; a LaunchAgent's environment often has
 * no `LANG`. Windows keeps the display languages in the registry: the ones the user chose, and otherwise the one the system was
 * installed with. The process locale is not that there: it follows the regional format, which can be another language, and Git Bash
 * sets `LANG` too. Elsewhere the process locale is all there is. Read once per process: a change applies when the process starts again.
 */
import { execFileSync, windowsSystemProgram } from "./spawn.js";

let cached: string[] | undefined;

/** The display languages, chosen by the user first. The second key is Windows' own copy of the installed ones. */
const WINDOWS_LANGUAGE_VALUES: ReadonlyArray<readonly [key: string, value: string]> = [
  ["HKCU\\Control Panel\\Desktop", "PreferredUILanguages"],
  ["HKCU\\Control Panel\\Desktop\\MuiCached", "MachinePreferredUILanguages"],
];

export interface SystemLanguageOptions {
  platform?: NodeJS.Platform;
  readDefaults?: () => string;
  /** What `reg query <key> /v <value>` prints; throws when there is no such value. */
  readRegistry?: (key: string, value: string) => string;
}

export function systemPreferredLanguages(options: SystemLanguageOptions = {}): string[] {
  const injected = options.readDefaults !== undefined || options.readRegistry !== undefined;
  if (cached && !injected) return cached;
  const platform = options.platform ?? process.platform;
  const languages: string[] = platform === "win32" ? windowsDisplayLanguages(options.readRegistry ?? queryRegistry) : [];
  if (platform === "darwin") {
    try {
      const output = options.readDefaults?.() ?? execFileSync("/usr/bin/defaults", ["read", "-g", "AppleLanguages"], { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] });
      for (const match of output.matchAll(/"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?\s*,?\s*$/gm)) languages.push(match[1]!);
    } catch {
      // No defaults: the process locale below.
    }
  }
  const locale = process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
  if (locale) languages.push(locale.split(".")[0]!.replace("_", "-"));
  if (!injected) cached = languages;
  return languages;
}

function windowsDisplayLanguages(readRegistry: (key: string, value: string) => string): string[] {
  for (const [key, value] of WINDOWS_LANGUAGE_VALUES) {
    try {
      // `    PreferredUILanguages    REG_MULTI_SZ    ko-KR\0en-US`, with the separator written as a backslash and a zero.
      const found = /REG_(?:MULTI_)?SZ\s+(\S+)/.exec(readRegistry(key, value))?.[1];
      const languages = (found ?? "").split("\\0").filter((language) => /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(language));
      if (languages.length > 0) return languages;
    } catch {
      // Not set: the next one.
    }
  }
  return [];
}

function queryRegistry(key: string, value: string): string {
  return execFileSync(windowsSystemProgram("reg.exe"), ["query", key, "/v", value], { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] });
}
