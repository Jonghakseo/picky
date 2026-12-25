/**
 * Picky for Windows. This process has the windows, the tray icon and the notifications; client-core, a child process, has everything
 * that Picky knows and decides, and the Host. See README.md.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { app, crashReporter, dialog, ipcMain, Menu, nativeImage, nativeTheme, screen, shell, type BrowserWindow, type Tray } from "electron";
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import { AppWindows } from "./app-windows";
import { CorePage } from "./core-page";
import { CoreSession } from "./core-session";
import { Dialogs } from "./dialogs";
import { HudWindows } from "./hud-windows";
import { linkIn, SCHEME } from "./links";
import { fileLog } from "./log";
import { helperPointerHook } from "./native/pointer-helper";
import { foreground, startPointerHook } from "./native/pointer-standin";
import { setTitleBarColor } from "./native/win32";
import { NoticeCenter } from "./notice-center";
import { PageMessages } from "./page-messages";
import { refusePermissions } from "./page-windows";
import { coreEnvironment, runtimeAt, userFolders } from "./paths";
import { answerCall } from "./shell-port";
import { StateFile } from "./state-file";
import { systemPort } from "./system-port";
import { createTray } from "./tray";
import { appearanceOf, trayImage, trayTemplate, windowBackground } from "../../../web/desktop/src/page/window-colors";
import type { Language } from "./words";

/** Names the app to Windows: its toasts, its taskbar button, and the shortcut the installer makes. It never changes. */
const APP_ID = "com.jonghakseo.picky";
/** What Windows starts for a click on a toast while Picky is closed. It never changes either. */
const TOAST_ACTIVATOR = "{B0A5C0E4-7C0B-4E0F-9C5D-3B1C6F2A7D41}";

const folders = userFolders(process.env);
const log = fileLog(join(folders.logs, "shell.log"));
app.setPath("userData", folders.profile);
app.setPath("crashDumps", folders.crashes);
crashReporter.start({ uploadToServer: false });
app.setAppUserModelId(APP_ID);
app.setToastActivatorCLSID(TOAST_ACTIVATOR);
// Chromium's own keys (Ctrl+R, Ctrl+W, zoom) come with the default menu.
Menu.setApplicationMenu(null);

process.on("uncaughtException", (error) => log("uncaught", { error: error.stack ?? String(error) }));
process.on("unhandledRejection", (error) => log("unhandled rejection", { error: error instanceof Error ? error.stack : String(error) }));

if (app.requestSingleInstanceLock()) void app.whenReady().then(run);
else app.exit(0);

function run(): void {
  const here = import.meta.dirname;
  const runtime = runtimeAt(process.env.PICKY_SHELL_RUNTIME?.trim() || join(process.resourcesPath, "runtime"));
  // client-core starts it. The pipe between it and this process has a name nobody can guess and take first.
  const helper = existsSync(runtime.helper) ? { program: runtime.helper, shellPipe: `picky-shell-${randomUUID()}` } : undefined;
  log("start", { version: app.getVersion(), electron: process.versions.electron, windows: release(), arch: process.arch, pid: process.pid });
  refusePermissions();
  const state = new StateFile(folders.state, log);
  const messages = new PageMessages(state, log, { ipc: ipcMain, openExternal: (url) => shell.openExternal(url) });
  const page = new CorePage(log);
  const settings = (): AppSettings | undefined => page.state("settings")?.app?.values as AppSettings | undefined;
  const isDockVisible = (display: string): boolean => settings()?.hudDockVisibilityByDisplayID[display] ?? settings()?.hudDockVisible ?? true;
  const pointerDisplay = (): string => String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id);

  const hud = new HudWindows({
    preload: join(here, "preload-hud.cjs"),
    screen,
    messages,
    foreground,
    startPointer: (events) => helper && process.env.PICKY_SHELL_POINTER === "helper"
      ? helperPointerHook(`\\\\.\\pipe\\${helper.shellPipe}`, events, log)
      : startPointerHook(join(here, "pointer-worker.mjs"), events, log),
    // Windows gives a few seconds.
    onSessionEnd: () => app.quit(),
    onShown: ({ cards, isDockShown }) => {
      core.send({ type: "visibleCards", cards });
      core.send({ type: "dockShown", isShown: isDockShown });
    },
    log,
  });
  const windows = new AppWindows({
    preload: join(here, "preload-hub.cjs"),
    pages: runtime.pages,
    version: `Picky ${app.getVersion()}`,
    screen,
    state,
    messages,
    background: (kind) => windowBackground(kind, page.state("settings")),
    colorTitleBar: setTitleBarColor,
    issue: () => core.issueLink(),
    quit: (choice) => {
      if (choice === "restart") app.relaunch();
      app.quit();
    },
    log,
  });

  const notices = new NoticeCenter({
    send: (message) => core.send(message),
    open: (target) => {
      if (target.kind === "session") void page.command("ui.openCard", { sessionId: target.sessionId, display: pointerDisplay() });
      else if (target.kind === "inbox") void windows.showHub({ kind: "hub", page: "inbox", itemId: target.itemId });
      else void windows.showHub({ kind: "hub", page: "meetings", itemId: target.meetingId });
    },
    log,
  });
  const language = (): Language => languageOf(settings());
  const dialogs = new Dialogs<BrowserWindow>({
    language,
    show: (owner, options) => dialog.showOpenDialog(owner, options),
    withOwner: (ask) => {
      const window = windows.focused();
      return window ? ask(window) : hud.withWindow(pointerDisplay(), ask);
    },
  });
  /** The cards that were open when client-core went away. */
  let openCards: ReturnType<HudWindows["cards"]> = [];

  const port = shellPort({ dialogs, windows, notices });

  const core = new CoreSession({
    command: {
      node: runtime.node,
      arguments: [runtime.clientCore, "--support-dir", folders.support, "--pages", runtime.pages, "--agentd", runtime.agentd, "--product"],
      environment: coreEnvironment(process.env, folders.support, helper),
      folder: folders.support,
    },
    onReady: (address) => void opened(address).catch((error: unknown) => log("Picky did not open its windows", { error: String(error) })),
    onLost: () => {
      openCards = hud.cards();
      page.disconnect();
    },
    onCall: (call) => void answerCall(port, call, (message) => core.send(message)),
    onBeep: () => port.beep?.(),
    // Every toast is shown or its failure is in the log; the dock marks the Pickle unread either way.
    onUnacknowledged: ({ completionId }) => log("nobody showed a notice", { completionId }),
    onLog: (line) => log.line(line),
    log,
  });

  async function opened({ origin, link }: { origin: string; link: string }): Promise<void> {
    await page.connect(origin, link);
    core.send({ type: "presenter", attached: true });
    await Promise.all([hud.open(() => core.issueLink()), windows.reload()]);
    for (const card of openCards.splice(0)) void page.command("ui.openCard", card);
  }

  page.subscribe("settings", () => hud.setDockVisibility(isDockVisible));

  // Picky's own light or dark, also in menus, dialogs and title bars. A new install is dark until the settings say another.
  nativeTheme.themeSource = "dark";
  let look = "";
  page.subscribe("settings", (state) => {
    const next = JSON.stringify([appearanceOf(state), (state.app?.values as Partial<AppSettings> | undefined)?.uiTheme, state.themeImages]);
    if (next === look) return;
    look = next;
    nativeTheme.themeSource = appearanceOf(state);
    windows.repaint();
    drawTray();
  });

  followStarts(windows);
  // Held: a tray icon that is collected disappears.
  const icon = join(here, "tray.png");
  const tray = addTray({ icon, page, settings, language, isDockVisible, pointerDisplay, open: () => void windows.showHub() });
  function drawTray(): void {
    const file = trayImage(page.state("settings"));
    tray.setImage(file === undefined ? nativeImage.createFromPath(icon) : themedTrayIcon(file));
  }
  // The taskbar turned light or dark.
  nativeTheme.on("updated", drawTray);
  app.on("child-process-gone", (_event, { type, reason, exitCode }) => {
    log("a process of Electron ended", { type, reason, exitCode });
    if (type === "GPU") hud.redraw();
  });
  endWith(core, () => {
    hud.close();
    windows.close();
    tray.destroy();
    page.disconnect();
  });

  mkdirSync(folders.support, { recursive: true });
  core.start();
}

/** The one the user chose, or else Windows' own. */
function languageOf(settings: AppSettings | undefined): Language {
  const chosen = settings?.appLanguage;
  return chosen === "ko" || chosen === "en" ? chosen : app.getPreferredSystemLanguages()[0]?.startsWith("ko") ? "ko" : "en";
}

function shellPort({ dialogs, windows, notices }: { dialogs: Dialogs<BrowserWindow>; windows: AppWindows; notices: NoticeCenter }): ShellPort {
  return {
    ...systemPort,
    chooseFolder: dialogs.chooseFolder,
    chooseFile: dialogs.chooseFile,
    chooseFiles: dialogs.chooseFiles,
    openWindow: async (request) => {
      if (request.kind === "hub") return await windows.showHub(request);
      if (request.kind === "quickInput") throw new Error("This Picky has no Quick Input yet.");
      await windows.showDocument(request);
    },
    showNotice: (notice) => notices.show(notice),
    withdrawNotice: (id) => notices.withdraw(id),
  };
}

/** Picky ends when the user says so, not with its last window, and takes its processes along. */
function endWith(core: CoreSession, close: () => void): void {
  app.on("window-all-closed", () => {});
  let isQuitting = false;
  app.on("before-quit", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    isQuitting = true;
    log("quit");
    core.send({ type: "presenter", attached: false });
    close();
    void core.stop().finally(() => {
      log("stopped");
      app.exit(0);
    });
  });
}

/** Starts of Picky while it runs, and the address this one was started with. */
function followStarts(windows: AppWindows): void {
  const follow = (link: string | undefined): void => {
    // Anybody can make Windows start an address, so it opens a page of the Hub at most, as a link in a text does.
    void windows.showHub(link ? { url: link } : undefined);
  };
  app.on("second-instance", (_event, args) => follow(linkIn(args.slice(1))));
  const link = linkIn(process.argv.slice(1));
  if (link) follow(link);
  if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME);
}

/** At each scale Windows asks for. */
function themedTrayIcon(file: string): Electron.NativeImage {
  const source = nativeImage.createFromPath(file);
  const { width, height } = source.getSize();
  const icon = nativeImage.createEmpty();
  for (const scaleFactor of [1, 1.5, 2, 3]) {
    const side = Math.round(16 * scaleFactor);
    const sized = source.resize({ ...(width >= height ? { width: side } : { height: side }), quality: "best" });
    icon.addRepresentation({ scaleFactor, width: side, height: side, buffer: Buffer.from(trayTemplate(sized.toBitmap(), sized.getSize(), side, nativeTheme.shouldUseDarkColorsForSystemIntegratedUI)) });
  }
  return icon;
}

interface TraySources {
  icon: string;
  page: CorePage;
  settings(): AppSettings | undefined;
  language(): Language;
  isDockVisible(display: string): boolean;
  pointerDisplay(): string;
  open(): void;
}

function addTray({ icon, page, settings, language, isDockVisible, pointerDisplay, open }: TraySources): Tray {
  const change = (path: string[], value: unknown): void => void page.command("settings.change", { changes: [{ path, value }] });
  return createTray(nativeImage.createFromPath(icon), () => ({ language: language(), isDockVisible: settings() && isDockVisible(pointerDisplay()), appearance: settings()?.appearance }), {
    open,
    setDockVisible: (isVisible) => change(["hudDockVisibilityByDisplayID", pointerDisplay()], isVisible),
    setAppearance: (appearance) => change(["appearance"], appearance),
    quit: () => app.quit(),
  });
}
