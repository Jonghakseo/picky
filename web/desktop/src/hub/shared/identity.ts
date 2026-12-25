/** The main agent's name, for the editor that the settings and the dashboard's first-run card share. */
import { DEFAULT_NAME, normalizeName, type IdentityState } from "@ui/hub/settings/model/name-editor";
import type { SettingsActions } from "@ui/hub/settings/model/types";
import type { SettingsState } from "../../../../client-core/src/page/protocol";
import type { PageSource } from "../../page/source";

/** Undefined `settings`, or halves the Host has not sent: nothing can be edited, and nobody is asked for a name. */
export function identityOf(settings: SettingsState | undefined): IdentityState {
  // One that breaks the rules, written by hand, reads as the default; what is stored stays.
  const stored = normalizeName(String(settings?.values["mainAgent.displayName"] ?? ""));
  const name = "name" in stored ? stored.name : DEFAULT_NAME;
  if (!settings?.app || !settings.core) return { name, canEdit: false, needsSetup: false, loadFailed: false, sync: "synchronized" };
  const loadFailed = settings.app.file === "unreadable";
  return { name, canEdit: !loadFailed, needsSetup: settings.app.values.mainAgentNameSetupCompleted !== true, loadFailed, sync: "synchronized" };
}

/** The running agent hears of the name from its daemon, so there is no second step that could fail. */
export const identityActions = (source: Pick<PageSource, "command">): SettingsActions["identity"] => ({
  async save(name) {
    const outcome = await source.command("settings.change", { changes: [{ path: ["mainAgent.displayName"], value: name }, { path: ["mainAgentNameSetupCompleted"], value: true }] });
    return outcome.ok ? { ok: true } : { ok: false, detail: outcome.error.message };
  },
  retrySync: () => {},
  reload: () => {},
});
