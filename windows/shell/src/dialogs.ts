/** The system's file and folder dialogs, one at a time. A second request brings the open one to the front (P05-164). */
import type { OpenDialogOptions } from "electron";
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import { words, type Language } from "./words";

export interface DialogsOptions<Owner> {
  language(): Language;
  /** The system's dialog on top of `owner` (Electron's `dialog.showOpenDialog`). */
  show(owner: Owner, options: OpenDialogOptions): Promise<{ filePaths: string[] }>;
  /** Runs `ask` with the window the dialog belongs to in front; undefined when there is none. */
  withOwner(ask: (owner: Owner) => Promise<string[]>): Promise<string[] | undefined>;
}

const only = (extensions: string[]): OpenDialogOptions["filters"] => [{ name: extensions.map((extension) => `*.${extension}`).join(", "), extensions }];

export class Dialogs<Owner extends { focus(): void }> implements Pick<ShellPort, "chooseFolder" | "chooseFile" | "chooseFiles"> {
  private owner?: Owner;
  private isOpen = false;

  constructor(private readonly options: DialogsOptions<Owner>) {}

  chooseFolder: ShellPort["chooseFolder"] = async ({ startIn, use }) => {
    const say = words(this.options.language());
    const [folder] = await this.ask({
      title: say("folderTitle"),
      ...(use ? { buttonLabel: say(use) } : {}),
      ...(startIn ? { defaultPath: startIn } : {}),
      properties: ["openDirectory", "createDirectory"],
    });
    return folder ?? null;
  };

  chooseFile: ShellPort["chooseFile"] = async ({ extensions, startIn }) =>
    (await this.ask({ properties: ["openFile"], ...(startIn ? { defaultPath: startIn } : {}), filters: only(extensions) }))[0] ?? null;

  /** Recordings and transcripts for the Hub's meetings (`presentImportPanel`). */
  chooseFiles: ShellPort["chooseFiles"] = ({ extensions }) => {
    const say = words(this.options.language());
    return this.ask({ title: say("importTitle"), buttonLabel: say("importPrompt"), properties: ["openFile", "multiSelections"], filters: only(extensions) });
  };

  private async ask(options: OpenDialogOptions): Promise<string[]> {
    if (this.isOpen) {
      // Windows hands the focus of a window that waits for its dialog on to the dialog.
      this.owner?.focus();
      return [];
    }
    this.isOpen = true;
    try {
      const chosen = await this.options.withOwner(async (owner) => {
        this.owner = owner;
        return (await this.options.show(owner, options)).filePaths;
      });
      return chosen ?? [];
    } finally {
      this.isOpen = false;
      this.owner = undefined;
    }
  }
}
