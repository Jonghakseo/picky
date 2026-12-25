/**
 * How every window of Picky is made. Its page is Picky's own and still gets no more than its bridge: no Node, a sandbox, a world apart
 * from the preload script, no way to another address and no request to anything but client-core.
 */
import { BrowserWindow, session, shell, type BrowserWindowConstructorOptions, type IpcMainEvent, type WebContents } from "electron";
import { isExternalUrl } from "./links";
import type { Log } from "./log";
import type { ToPage } from "./preload/channels";

export interface PageAddress {
  /** `http://127.0.0.1:<port>`, of the client-core that runs now. */
  origin: string;
  /** Signs one window in, once. */
  link: string;
}

export interface PageWindowOptions {
  /** Names the window: its storage is kept under it. */
  name: string;
  /** The page's document, `hub.html`. The HUD is what the link itself opens. */
  document?: string;
  preload: string;
  arguments: string[];
  window: BrowserWindowConstructorOptions;
}

export class PageWindow {
  readonly window: BrowserWindow;
  private origin?: string;

  constructor(private readonly options: PageWindowOptions, private readonly log: Log) {
    this.window = new BrowserWindow({
      ...options.window,
      webPreferences: {
        preload: options.preload,
        additionalArguments: options.arguments,
        // Each window has its own sign-in cookie, and nothing of it is written to disk.
        partition: `picky-${options.name}`,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
        // Its dictionaries would come from the network.
        spellcheck: false,
        // Windows covers and hides these windows all the time; the dock's clock and animations go on.
        backgroundThrottling: false,
      },
    });
    const { webContents } = this.window;
    webContents.setWindowOpenHandler(({ url }) => {
      if (isExternalUrl(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    webContents.on("will-navigate", (event) => this.navigating(event));
    webContents.on("will-attach-webview", (event) => event.preventDefault());
    webContents.on("render-process-gone", (_event, { reason, exitCode }) => {
      log("a page's process ended", { window: options.name, reason, exitCode });
      if (reason !== "clean-exit" && !this.window.isDestroyed()) webContents.reload();
    });
    webContents.on("console-message", ({ level, message }) => { if (level === "error") log("page error", { window: options.name, message: message.slice(0, 500) }); });
  }

  get contents(): WebContents {
    return this.window.webContents;
  }

  /** Only this window's own document may speak for it. */
  isFrom(event: IpcMainEvent): boolean {
    return !this.window.isDestroyed() && event.sender === this.contents && event.senderFrame === this.contents.mainFrame && this.origin !== undefined && event.senderFrame.origin === this.origin;
  }

  send<Channel extends keyof ToPage>(channel: Channel, value: ToPage[Channel]): void {
    if (!this.window.isDestroyed()) this.contents.send(channel, value);
  }

  async load({ origin, link }: PageAddress): Promise<void> {
    this.origin = origin;
    this.window.webContents.session.webRequest.onBeforeRequest(({ url }, answer) => {
      const isOwn = URL.canParse(url) && (["data:", "blob:", "devtools:"].includes(new URL(url).protocol) || new URL(url).host === new URL(origin).host);
      if (!isOwn) this.log("a page's request was stopped", { window: this.options.name, url: url.slice(0, 200) });
      answer({ cancel: !isOwn });
    });
    try {
      await this.contents.loadURL(link);
    } catch (error) {
      // The sign-in page goes on to the page itself, which ends the load that is waited for here.
      if (!/ERR_ABORTED/.test(String(error))) this.log("a page did not load", { window: this.options.name, error: String(error).replace(/token=[^'&\s]+/, "token=...") });
    }
  }

  private navigating(event: { url: string; preventDefault(): void }): void {
    const { origin, options } = this;
    if (origin !== undefined && event.url === `${origin}/` && options.document !== undefined) {
      event.preventDefault();
      void this.contents.loadURL(`${origin}/${options.document}`).catch((error: unknown) => this.log("a page did not load", { window: options.name, error: String(error) }));
    } else if (origin === undefined || event.url !== `${origin}/`) {
      event.preventDefault();
      if (isExternalUrl(event.url) && new URL(event.url).origin !== origin) void shell.openExternal(event.url);
    }
  }
}

/** No page needs the camera, the microphone, the location or anything else a browser would ask for; the helper records. */
export function refusePermissions(): void {
  const refuse = (target: Electron.Session): void => {
    target.setPermissionRequestHandler((_contents, permission, answer) => answer(permission === "clipboard-sanitized-write"));
    target.setPermissionCheckHandler((_contents, permission) => permission === "clipboard-sanitized-write");
  };
  refuse(session.defaultSession);
}
export function refusePermissionsOf(window: PageWindow): void {
  const target = window.contents.session;
  target.setPermissionRequestHandler((_contents, permission, answer) => answer(permission === "clipboard-sanitized-write"));
  target.setPermissionCheckHandler((_contents, permission) => permission === "clipboard-sanitized-write");
}

/** The window of a normal page (`AppWindowsOptions.newPage`). */
export function newAppPage(options: PageWindowOptions, log: Log): PageWindow {
  const page = new PageWindow(options, log);
  refusePermissionsOf(page);
  return page;
}
