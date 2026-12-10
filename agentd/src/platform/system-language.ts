/**
 * The languages the user prefers in the operating system, most preferred first, for text a background process writes for the user
 * (a background Host has no app to ask). macOS keeps them in the global `AppleLanguages` default; a LaunchAgent's environment often has
 * no `LANG`. Elsewhere the process locale is all there is. Read once per process: a change applies when the process starts again.
 */
import { execFileSync } from "node:child_process";

let cached: string[] | undefined;

export function systemPreferredLanguages(options: { platform?: NodeJS.Platform; readDefaults?: () => string } = {}): string[] {
  if (cached && !options.readDefaults) return cached;
  const languages: string[] = [];
  if ((options.platform ?? process.platform) === "darwin") {
    try {
      const output = options.readDefaults?.() ?? execFileSync("/usr/bin/defaults", ["read", "-g", "AppleLanguages"], { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] });
      for (const match of output.matchAll(/"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?\s*,?\s*$/gm)) languages.push(match[1]!);
    } catch {
      // No defaults: the process locale below.
    }
  }
  const locale = process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
  if (locale) languages.push(locale.split(".")[0]!.replace("_", "-"));
  if (!options.readDefaults) cached = languages;
  return languages;
}
