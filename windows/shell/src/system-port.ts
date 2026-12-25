/** What client-core asks of Windows: the browser, files, the clipboard. */
import { clipboard, shell, systemPreferences } from "electron";
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import { isExternalUrl, openInItsApp, requireFile } from "./links";
import { permissionPort } from "./permissions";

export const systemPort: Omit<ShellPort, "openWindow" | "showNotice" | "withdrawNotice" | "chooseFolder" | "chooseFile" | "chooseFiles"> = {
  openUrl: async (url) => {
    if (!isExternalUrl(url)) throw new Error("Only http and https addresses are opened.");
    await shell.openExternal(url);
  },
  openFile: (path) => openInItsApp(path, shell, process.env.PATHEXT),
  revealFile: async (path) => {
    requireFile(path);
    shell.showItemInFolder(path);
  },
  ...permissionPort({ microphone: () => systemPreferences.getMediaAccessStatus("microphone"), open: (url) => shell.openExternal(url) }),
  readClipboardText: async () => clipboard.readText(),
  writeClipboardText: async (text) => clipboard.writeText(text),
  // The sound the user chose in Windows. A file of its own comes with the overlay windows.
  playSound: () => shell.beep(),
  beep: () => shell.beep(),
};
