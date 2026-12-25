/** What the pages say to the shell. */
import type { IpcMain, IpcMainEvent } from "electron";
import { LastWords } from "./last-words";
import { leave } from "./links";
import type { Log } from "./log";
import { READ_STORAGE, VALID, type FromPage } from "./preload/channels";
import type { StateFile } from "./state-file";

/** Electron's `ipcMain`, and the user's browser (`shell.openExternal`). */
export interface PageMessagesSystem {
  ipc: { on(channel: string, listener: Parameters<IpcMain["on"]>[1]): unknown };
  openExternal(url: string): Promise<void>;
}

/** What it needs of a `PageWindow`. */
export interface MessageWindow {
  isFrom(event: IpcMainEvent): boolean;
  readonly window: { once(event: "closed", listener: () => void): unknown; isDestroyed(): boolean };
  readonly contents: { isCrashed(): boolean };
  send(channel: "page:flush", value: null): void;
}

/** Messages of all windows, each to the one it came from. What is not valid, or not from a page of ours, is dropped. */
export class PageMessages {
  private readonly openExternal: PageMessagesSystem["openExternal"];
  private readonly windows = new Map<MessageWindow, { name: string; listener(channel: keyof FromPage, value: unknown): void }>();

  private readonly lastWords = new LastWords<MessageWindow>((page) => {
    if (page.window.isDestroyed() || page.contents.isCrashed()) return false;
    page.send("page:flush", null);
    return true;
  });

  constructor(private readonly state: Pick<StateFile, "storage" | "setStorage">, private readonly log: Log, { ipc, openExternal }: PageMessagesSystem) {
    this.openExternal = openExternal;
    ipc.on(READ_STORAGE, (event) => { event.returnValue = this.from(event) ? this.state.storage(this.from(event)!.entry.name) : {}; });
    for (const channel of Object.keys(VALID) as Array<keyof FromPage>) ipc.on(channel, (event, value: unknown) => this.receive(event, channel, value));
  }

  add(window: MessageWindow, name: string, listener: { [Channel in keyof FromPage]?: (value: FromPage[Channel]) => void }): void {
    this.windows.set(window, { name, listener: (channel, value) => (listener[channel] as ((value: unknown) => void) | undefined)?.(value) });
    window.window.once("closed", () => {
      this.windows.delete(window);
      this.lastWords.settle(window);
    });
  }

  /** Before windows are destroyed, which tells their pages nothing: what was typed last reaches client-core. */
  async flush(windows: Iterable<MessageWindow> = this.windows.keys()): Promise<void> {
    await this.lastWords.from(windows);
  }

  private from(event: IpcMainEvent) {
    for (const [window, entry] of this.windows) if (window.isFrom(event)) return { window, entry };
    return undefined;
  }

  private receive(event: IpcMainEvent, channel: keyof FromPage, value: unknown): void {
    const sender = this.from(event);
    if (!sender || !VALID[channel](value)) return this.log("a page's message was dropped", { channel, isKnown: sender !== undefined });
    if (channel === "page:flushed") this.lastWords.settle(sender.window);
    else if (channel === "page:storage") this.state.setStorage(sender.entry.name, value as Record<string, string>);
    else if (channel === "page:external") leave(value, { openExternal: this.openExternal });
    else sender.entry.listener(channel, value);
  }
}
