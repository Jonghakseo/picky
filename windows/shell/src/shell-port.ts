/** Answers client-core's calls: what `ShellPort` (web/client-core/src/shell/port.ts) asks, for one that is on the other end of a pipe. */
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import type { ToShell } from "../../../web/client-core/src/shell/stdio";
import type { ToCore } from "./core-process";

type Call = Extract<ToShell, { type: "call" }>;

export async function answerCall(port: ShellPort, { id, method, args }: Call, send: (message: ToCore) => void): Promise<void> {
  try {
    const value = await run(port, method, args);
    if (id !== undefined) send({ type: "answer", id, ...(value === undefined ? {} : { value }) });
  } catch (error) {
    if (id !== undefined) send({ type: "answer", id, error: error instanceof Error ? error.message : String(error) });
  }
}

/** client-core is trusted, so the arguments are taken as its types say. */
async function run(port: ShellPort, method: Call["method"], args: unknown): Promise<unknown> {
  switch (method) {
    case "openWindow": return port.openWindow(args as Parameters<ShellPort["openWindow"]>[0]);
    case "showNotice": return port.showNotice(args as Parameters<ShellPort["showNotice"]>[0]);
    case "withdrawNotice": return port.withdrawNotice((args as { id: string }).id);
    case "requestAttention": return port.requestAttention?.((args as { isWanted: boolean }).isWanted);
    case "openUrl": return port.openUrl((args as { url: string }).url);
    case "openFile": return port.openFile((args as { path: string }).path);
    case "revealFile": return port.revealFile((args as { path: string }).path);
    case "chooseFolder": return port.chooseFolder(args as { startIn?: string });
    case "chooseFile": return port.chooseFile(args as { extensions: string[]; startIn?: string });
    case "chooseFiles": return port.chooseFiles(args as Parameters<ShellPort["chooseFiles"]>[0]);
    case "readClipboardText": return port.readClipboardText();
    case "permissions": return port.permissions();
    case "requestPermission": return port.requestPermission((args as { id: Parameters<ShellPort["requestPermission"]>[0] }).id);
    case "writeClipboardText": return port.writeClipboardText((args as { text: string }).text);
    case "playSound": return port.playSound((args as { sound: "alarm" }).sound);
    default: throw new Error(`This shell cannot do ${String(method satisfies never)}.`);
  }
}
