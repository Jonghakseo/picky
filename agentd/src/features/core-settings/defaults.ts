import { DEFAULT_MAIN_AGENT_DISPLAY_NAME } from "../../domain/main-agent-name.js";
import { pathFor } from "../../platform/paths.js";
import type { CoreSettingsValues } from "./schema.js";

/**
 * The value of every core setting no client has set yet. The Mac app's
 * `PickySettings.defaults` must give the same values, or a key would change
 * when the app hands over its copy: `contracts/core-settings/defaults.json` is
 * generated from this function, and a Swift test compares the app's defaults
 * with it.
 */
export function defaultCoreSettings(appSupportDir: string, platform: NodeJS.Platform = process.platform): CoreSettingsValues {
  return {
    "mainAgent.model": "",
    "mainAgent.thinkingLevel": "off",
    "mainAgent.fastMode": false,
    "pickleAgent.model": "",
    "pickleAgent.thinkingLevel": "automatic",
    "notifications.newPicklesNotifyMainOnCompletion": false,
    "notifications.newPicklesNotifyMacOSOnCompletion": false,
    "mainAgent.displayName": DEFAULT_MAIN_AGENT_DISPLAY_NAME,
    "mainAgent.disabledBuiltinTools": [],
    "mainAgent.taskModelPresets": {},
    // The workspace the Mac app seeds (PickyWorkspaceSeeder.defaultWorkspacePath).
    "pickleAgent.defaultCwd": pathFor(platform).join(appSupportDir, "Workspace"),
    "memory.cleanupModel": "",
    "meetingNotes.model": "",
    "pickleAgent.autoName": true,
    "pickleAgent.autoNameModel": "",
    "pickleAgent.autoRoute": false,
    "pickleAgent.autoRouteModel": "",
    "virtualMeeting.model": "",
  };
}
