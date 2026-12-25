/**
 * What Windows asks the user to allow a desktop app: the microphone, by one switch for all desktop apps (Settings > Privacy & security >
 * Microphone, "Let desktop apps access your microphone"). Windows never asks for one by itself, so the button opens that page. Reading the
 * screen, hearing keys and operating other apps need no permission.
 */
import type { ShellPort } from "../../../web/client-core/src/shell/port";

/** https://learn.microsoft.com/windows/apps/develop/launch/launch-settings */
const MICROPHONE_PAGE = "ms-settings:privacy-microphone";

export interface PermissionSystem {
  microphone(): "not-determined" | "granted" | "denied" | "restricted" | "unknown";
  open(url: string): Promise<void>;
}

export function permissionPort(system: PermissionSystem): Pick<ShellPort, "permissions" | "requestPermission"> {
  return {
    // Only a plain no counts: for anything else the user would find nothing to turn on.
    permissions: async () => [{ id: "microphone", isGranted: !["denied", "restricted"].includes(system.microphone()) }],
    requestPermission: async (id) => {
      if (id !== "microphone") throw new Error(`Windows asks for no permission called ${id}.`);
      await system.open(MICROPHONE_PAGE);
    },
  };
}
