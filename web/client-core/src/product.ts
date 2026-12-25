/** client-core, its page server, and its Host, put together for one shell. `main.ts` is the process around it. */
import { join, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { parseArgs } from "node:util";
import { defaultPickyAppSupportDir } from "@src/platform/app-support-dir";
import { userCommandFolder } from "@src/platform/user-path";
import { PageServer } from "./bridge/page-server";
import { ClientCore } from "./client-core";
import { pruneReports } from "./documents/report-files";
import { ShellCommand } from "./desktop/shell-command";
import { HostLauncher, type HostLauncherOptions } from "./launcher/host-launcher";
import { errorMessage, type Log } from "./log";
import { StdioShell, type FromShell } from "./shell/stdio";
import { openClientStores } from "./sqlite-stores";

export interface ProductOptions {
  supportDir: string;
  pages: string;
  /** Without it this client only attaches to a Host somebody else runs. */
  agentdRoot?: string;
  isProduct: boolean;
}

/** Arguments win over the environment. */
export function readOptions(args: string[], environment: NodeJS.ProcessEnv): ProductOptions {
  const { values } = parseArgs({
    args,
    options: { "support-dir": { type: "string" }, pages: { type: "string" }, agentd: { type: "string" }, attach: { type: "boolean", default: false }, product: { type: "boolean", default: false } },
  });
  const text = (argument: string | undefined, name: string): string | undefined => argument?.trim() || environment[name]?.trim() || undefined;
  const pages = text(values.pages, "PICKY_CLIENT_PAGES");
  if (!pages) throw new Error("--pages <folder> is required: the built pages this process serves");
  const agentdRoot = values.attach ? undefined : text(values.agentd, "PICKY_AGENTD_ROOT");
  if (!values.attach && !agentdRoot) throw new Error("--agentd <folder> is required, or --attach for a Host that already runs");
  return {
    supportDir: resolve(text(values["support-dir"], "PICKY_APP_SUPPORT_DIR") ?? defaultPickyAppSupportDir({ env: environment })),
    pages: resolve(pages),
    ...(agentdRoot ? { agentdRoot: resolve(agentdRoot) } : {}),
    isProduct: values.product || environment.PICKY_CLIENT_PRODUCT === "1",
  };
}

/** Only the Picky that keeps the user's own files: a test or a second Picky on another folder must not give the user a command. */
function userShellCommand(supportDir: string, agentdRoot: string, environment: NodeJS.ProcessEnv = process.env, log: Log): ShellCommand | undefined {
  const folder = userCommandFolder(process.platform, environment);
  const { PICKY_APP_SUPPORT_DIR: _, ...own } = environment;
  return folder !== undefined && resolve(supportDir) === resolve(defaultPickyAppSupportDir({ env: own })) ? new ShellCommand({ folder, supportDir, agentdRoot, log }) : undefined;
}

export interface Product {
  /** Also when the shell asked for it, or went away. */
  readonly stopped: Promise<void>;
  stop(): Promise<void>;
}

export async function startProduct(options: ProductOptions, pipes: { input: Readable; output: Writable; environment?: NodeJS.ProcessEnv; log: Log; launcher?: Pick<HostLauncherOptions, "timing" | "starter"> }): Promise<Product> {
  const { log } = pipes;
  const { supportDir, agentdRoot, isProduct } = options;
  const shell = new StdioShell(pipes.input, pipes.output, {
    onMessage: (message) => receive(message),
    onEnd: () => void stop(),
    onUnreadable: (reason) => log("unreadable line from the shell", { reason }),
  });
  const launcher = agentdRoot === undefined ? undefined : new HostLauncher({
    ...pipes.launcher,
    supportDir,
    agentdRoot,
    ...(pipes.environment ? { environment: pipes.environment } : {}),
    onState: (state) => {
      shell.send({ type: "host", state });
      core.hostServiceChanged(state);
    },
    onClipboard: (text) => void shell.writeClipboardText(text).catch((error: unknown) => log("a tool's copy did not reach the clipboard", { error: errorMessage(error) })),
    log,
  });
  const shellCommand = isProduct && agentdRoot !== undefined ? userShellCommand(supportDir, agentdRoot, pipes.environment, log) : undefined;
  const core = new ClientCore({
    supportDir,
    stores: openClientStores(supportDir, log),
    shell,
    seedHostStores: isProduct,
    samplePages: join(options.pages, "onboarding"),
    ...(pipes.environment ? { environment: pipes.environment } : {}),
    ...(launcher ? { verifyHost: launcher.verify, hostService: launcher } : {}),
    ...(shellCommand ? { shellCommand } : {}),
    log,
  });
  const server = new PageServer(core, options.pages);
  let detachPresenter: (() => void) | undefined;
  let stopping: Promise<void> | undefined;

  function setPresenter(attached: boolean): void {
    if (!attached) {
      detachPresenter?.();
      detachPresenter = undefined;
    } else if (isProduct) {
      detachPresenter ??= core.shellEvents.attachPresenter({ onUnacknowledged: (notice) => shell.send({ type: "unacknowledged", notice }) });
    } else log("only the product client may present");
  }

  function receive(message: FromShell): void {
    if (stopping) return;
    const events = core.shellEvents;
    switch (message.type) {
      case "presenter": return setPresenter(message.attached);
      case "visibleCards": return events.visibleCardsChanged(message.cards);
      case "dockShown": return events.dockShownChanged(message.isShown);
      case "notice": {
        const act = { shown: events.noticeShown, clicked: events.noticeClicked, dismissed: events.noticeDismissed }[message.event];
        return act(message.id);
      }
      case "issueLink": return shell.send({ type: "link", id: message.id, link: server.issueLink(message.page) });
      case "retryHost": return launcher?.retry();
      case "stopOtherHost": return launcher?.stopOtherHostAndStart();
      case "shutdown": void stop();
    }
  }

  function stop(): Promise<void> {
    stopping ??= (async () => {
      // Drafts and choices first: whatever takes long after this, they are safe (P21-028).
      await server.stop();
      await core.stop();
      await launcher?.stop();
      shell.send({ type: "stopped" });
      markStopped();
    })();
    return stopping;
  }

  let markStopped!: () => void;
  const stopped = new Promise<void>((done) => { markStopped = done; });
  const url = await server.start();
  shell.listen();
  shell.send({ type: "ready", protocol: 1, url, link: server.issueLink() });
  core.start();
  launcher?.start();
  // Beside a Mac app the folder is that app's.
  if (isProduct) void pruneReports(supportDir, log);
  void shellCommand?.installAtStart();
  return { stopped, stop };
}
