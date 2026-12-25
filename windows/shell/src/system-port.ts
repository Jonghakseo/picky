/** What client-core asks of Windows: the browser, files, dialogs, the clipboard. */
import { existsSync, statSync } from "node:fs";
import { clipboard, dialog, shell } from "electron";
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import { isExternalUrl, wouldRun } from "./links";

function requireFile(path: string): void {
  if (!existsSync(path)) throw new Error("The file is not there any more.");
}

export const systemPort: Omit<ShellPort, "openWindow" | "showNotice" | "withdrawNotice"> = {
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
  chooseFolder: async ({ startIn }) => {
    const { filePaths } = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"], ...(startIn ? { defaultPath: startIn } : {}) });
    return filePaths[0] ?? null;
  },
  chooseFile: async ({ extensions }) => {
    const { filePaths } = await dialog.showOpenDialog({ properties: ["openFile"], filters: [{ name: extensions.map((extension) => `*.${extension}`).join(", "), extensions }] });
    return filePaths[0] ?? null;
  },
  readClipboardText: async () => clipboard.readText(),
  writeClipboardText: async (text) => clipboard.writeText(text),
};
