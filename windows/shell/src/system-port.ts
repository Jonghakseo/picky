/** What client-core asks of Windows: the browser, files, the clipboard. */
import { existsSync, statSync } from "node:fs";
import { clipboard, shell, systemPreferences } from "electron";
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import { isExternalUrl, wouldRun } from "./links";
import { permissionPort } from "./permissions";

function requireFile(path: string): void {
  if (!existsSync(path)) throw new Error("The file is not there any more.");
}

export const systemPort: Omit<ShellPort, "openWindow" | "showNotice" | "withdrawNotice" | "chooseFolder" | "chooseFile" | "chooseFiles"> = {
  openUrl: async (url) => {
    if (!isExternalUrl(url)) throw new Error("Only http and https addresses are opened.");
    await shell.openExternal(url);
  },
  openFile: async (path) => {
    requireFile(path);
    if (!statSync(path).isDirectory() && wouldRun(path, process.env.PATHEXT)) throw new Error("Windows would run this file instead of opening it.");
    const problem = await shell.openPath(path);
    if (problem) throw new Error(problem);
  },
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
