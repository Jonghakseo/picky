import { copyEnvironment, joinPathList, pathListIncludes, pathOf, setEnvironmentValue, setPath, splitPathList } from "../../platform/env.js";
import { noBrowserCommand } from "../../platform/no-browser.js";
import { ghLinkDirectory } from "./gh-paths.js";

/**
 * The environment of the `gh` the Host runs for itself (docs/github-connector-plan.md 3 and 4.3), so the watching account is the one
 * `gh` has signed in and not whatever the shell that started the app exported. A user's push or merge in a Pickle's folder is not run
 * with this: it keeps that folder's own environment.
 */
export const GH_ACCOUNT_VARIABLES = ["GH_TOKEN", "GITHUB_TOKEN", "GH_CONFIG_DIR", "GH_HOST"] as const;

/** For the process runner: an `undefined` value removes the variable. */
export function ghWatchEnvironmentOverrides(): Record<string, string | undefined> {
  const overrides: Record<string, string | undefined> = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  for (const name of GH_ACCOUNT_VARIABLES) overrides[name] = undefined;
  return overrides;
}

/** The full environment for a `gh` that is started directly (`auth login`): `GH_BROWSER` names a no-op so `gh` never opens a browser itself. */
export function ghLoginEnvironment(base: NodeJS.ProcessEnv, extraDirectories: readonly string[], platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env = copyEnvironment(base, platform);
  for (const [name, value] of Object.entries(ghWatchEnvironmentOverrides())) setEnvironmentValue(env, name, value, platform);
  setEnvironmentValue(env, "GH_BROWSER", noBrowserCommand(platform, base), platform);
  setEnvironmentValue(env, "GH_SPINNER_DISABLED", "1", platform);
  setPath(env, withExtraDirectories(pathOf(env, platform), extraDirectories, platform), platform);
  return env;
}

/** Appends the directories missing from a `PATH` value. */
export function withExtraDirectories(pathValue: string | undefined, extraDirectories: readonly string[], platform: NodeJS.Platform = process.platform): string {
  const existing = splitPathList(pathValue, platform);
  const missing = extraDirectories.filter((directory) => !pathListIncludes(existing, directory, platform));
  return joinPathList([...existing, ...missing], platform);
}

/**
 * Puts the folder of the `gh` Picky downloaded at the end of the `PATH` the daemon (and so the main agent, every Pickle, and every Task
 * worker it starts) runs with (docs/github-connector-plan.md 4.2). At the end: a `gh` the user installed is found first. It is never
 * written to the user's shell. The folder holds a link that follows the newest copy, so one installed while a Pickle runs is found too.
 */
export function exposePickyGh(appSupportDir: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): void {
  setPath(env, withExtraDirectories(pathOf(env, platform), [ghLinkDirectory(appSupportDir)], platform), platform);
}
