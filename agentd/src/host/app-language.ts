import { readFileSync } from "node:fs";
import { systemPreferredLanguages } from "../platform/system-language.js";
import { appSettingsPath } from "./background-environment.js";

/** The languages the Host writes user-facing text in: those the app's catalog has. */
export type HostTextLanguage = "en" | "ko";

/**
 * The app's language for text the Host writes while no app is there (docs/host-background-mode.md): `appLanguage` in the app's
 * `settings.json` when the user picked one, otherwise the system's preferred languages, otherwise English. Read at each use, so a
 * change in the app applies to the next item.
 */
export function hostTextLanguage(appSupportDir: string, system: () => string[] = systemPreferredLanguages): HostTextLanguage {
  let picked: unknown;
  try {
    picked = (JSON.parse(readFileSync(appSettingsPath(appSupportDir), "utf8")) as Record<string, unknown>).appLanguage;
  } catch {
    picked = undefined;
  }
  if (picked === "ko" || picked === "en") return picked;
  for (const language of system()) {
    const code = language.toLowerCase().split(/[-_]/)[0];
    if (code === "ko" || code === "en") return code;
  }
  return "en";
}
