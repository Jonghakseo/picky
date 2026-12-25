/** The system's file and folder dialogs, one at a time. A second request brings the open one to the front (P05-164). */
import { dialog, type BrowserWindow, type OpenDialogOptions } from "electron";
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import { words, type Language } from "./words";

export interface DialogsOptions {
  language(): Language;
  /** Runs `ask` with the window the dialog belongs to in front; undefined when there is none. */
  withOwner(ask: (owner: BrowserWindow) => Promise<string | null>): Promise<string | null | undefined>;
}

export class Dialogs implements Pick<ShellPort, "chooseFolder" | "chooseFile"> {
  private owner?: BrowserWindow;
  private isOpen = false;

  constructor(private readonly options: DialogsOptions) {}

  chooseFolder: ShellPort["chooseFolder"] = ({ startIn, use }) => {
    const say = words(this.options.language());
    return this.ask({
      title: say("folderTitle"),
      ...(use ? { buttonLabel: say(use) } : {}),
      ...(startIn ? { defaultPath: startIn } : {}),
      properties: ["openDirectory", "createDirectory"],
    });
  };

  chooseFile: ShellPort["chooseFile"] = ({ extensions, startIn }) =>
    this.ask({ properties: ["openFile"], ...(startIn ? { defaultPath: startIn } : {}), filters: [{ name: extensions.map((extension) => `*.${extension}`).join(", "), extensions }] });

  private async ask(options: OpenDialogOptions): Promise<string | null> {
    if (this.isOpen) {
      // Windows hands the focus of a window that waits for its dialog on to the dialog.
      this.owner?.focus();
      return null;
    }
    this.isOpen = true;
    try {
      const chosen = await this.options.withOwner(async (owner) => {
        this.owner = owner;
        return (await dialog.showOpenDialog(owner, options)).filePaths[0] ?? null;
      });
      return chosen ?? null;
    } finally {
      this.isOpen = false;
      this.owner = undefined;
    }
  }
}
