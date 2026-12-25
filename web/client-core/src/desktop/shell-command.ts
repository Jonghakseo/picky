/**
 * Installs the `picky` command for the user's own terminals. It starts this Picky's own Node with this Picky's CLI, so it works without a
 * Node of the user's. Its files say which Picky they belong to; anything else that has the name is somebody else's and stays.
 */
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomicSync } from "@src/platform/atomic-file";
import { launcherPath, writeWindowsNodeLauncher } from "@src/platform/node-launcher";
import { setOnUserPath } from "@src/platform/user-path";
import { CommandRefusal } from "../commands/context";
import { errorMessage, silentLog, type Log } from "../log";
import type { ShellCommandState } from "../page/protocol";

const MARKER = "// PICKY_APP_PATH=";
/** What `writeWindowsNodeLauncher` writes. */
const FILES = ["picky.mjs", "picky", "picky.cmd"];

export interface ShellCommandOptions {
  /** Where the command goes (`userCommandFolder`). */
  folder: string;
  agentdRoot: string;
  /** Keeps that the user removed the command. */
  supportDir: string;
  node?: string;
  setOnPath?(folder: string, isOn: boolean): Promise<void>;
  log?: Log;
}

export class ShellCommand {
  /** The topic changed. Set by client-core. */
  onChanged: () => void = () => {};
  private readonly path: string;
  private readonly app: string;
  private readonly choiceFile: string;
  private readonly setOnPath: (folder: string, isOn: boolean) => Promise<void>;
  /** One change at a time: two of them write the same files. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ShellCommandOptions) {
    this.path = launcherPath(options.folder, "picky", "win32");
    this.app = appFolder(options.agentdRoot);
    this.choiceFile = join(options.supportDir, "Client", "shell-command.json");
    this.setOnPath = options.setOnPath ?? setOnUserPath;
  }

  state(): ShellCommandState {
    const { path } = this;
    const { folder } = this.options;
    if (![...FILES, "picky.exe"].some((name) => existsSync(join(folder, name)))) return { status: "notInstalled", path };
    const app = pinnedApp(join(folder, "picky.mjs"));
    if (app === undefined) return { status: "foreign", path };
    return isSameFolder(app, this.app) ? { status: "current", path } : { status: "stale", path, app };
  }

  /** At the start of Picky: only where there is nothing yet, and never against the user's choice. */
  async installAtStart(): Promise<void> {
    const { log = silentLog } = this.options;
    if (this.isOptedOut || this.state().status !== "notInstalled" || !existsSync(this.entry)) return;
    await this.inTurn(() => this.write()).then(() => log("picky command installed", { path: this.path }), (error: unknown) => log("picky command not installed", { error: errorMessage(error) }));
  }

  install(): Promise<{ path: string }> {
    return this.inTurn(async () => {
      if (this.state().status === "foreign") throw new CommandRefusal("shellCommandForeign", this.path);
      if (!existsSync(this.entry)) throw new CommandRefusal("shellCommandMissing", this.entry);
      await this.write();
      this.setOptedOut(false);
      return { path: this.path };
    });
  }

  uninstall(): Promise<{ path: string }> {
    return this.inTurn(async () => {
      const { folder } = this.options;
      const { status } = this.state();
      if (status === "foreign") throw new CommandRefusal("shellCommandForeign", this.path);
      try {
        if (status !== "notInstalled") {
          for (const name of FILES) rmSync(join(folder, name), { force: true });
          await this.setOnPath(folder, false);
          removeIfEmpty(folder);
        }
      } catch (error) {
        throw new CommandRefusal("shellCommandRemove", errorMessage(error));
      }
      this.setOptedOut(true);
      return { path: this.path };
    });
  }

  private get entry(): string {
    return join(this.options.agentdRoot, "dist", "cli.js");
  }

  private async write(): Promise<void> {
    const { folder, agentdRoot, node = process.execPath } = this.options;
    try {
      await writeWindowsNodeLauncher({ binDir: folder, name: "picky", execPath: node, keepArguments: true, body: launcherBody(this.app, agentdRoot) });
      await this.setOnPath(folder, true);
    } catch (error) {
      throw new CommandRefusal("shellCommandWrite", errorMessage(error));
    }
  }

  private inTurn<T>(act: () => Promise<T>): Promise<T> {
    const result = this.last.then(act).finally(() => this.onChanged());
    this.last = result.catch(() => {});
    return result;
  }

  private get isOptedOut(): boolean {
    try {
      return (JSON.parse(readFileSync(this.choiceFile, "utf8")) as { autoInstallOptedOut?: unknown }).autoInstallOptedOut === true;
    } catch {
      return false;
    }
  }

  private setOptedOut(autoInstallOptedOut: boolean): void {
    if (this.isOptedOut === autoInstallOptedOut) return;
    mkdirSync(join(this.options.supportDir, "Client"), { recursive: true });
    writeFileAtomicSync(this.choiceFile, `${JSON.stringify({ autoInstallOptedOut })}\n`, { temporaryPath: `${this.choiceFile}.${process.pid}.tmp`, mode: 0o600 });
  }
}

/** The folder the user knows: the installed app's, for the agentd inside it. */
function appFolder(agentdRoot: string): string {
  return agentdRoot.replace(/[\\/]+$/, "").replace(/[\\/]resources[\\/]runtime[\\/]agentd$/i, "");
}

function isSameFolder(one: string, other: string): boolean {
  const plain = (path: string): string => path.replace(/[\\/]+$/, "").replaceAll("/", "\\").toLowerCase();
  return plain(one) === plain(other);
}

function pinnedApp(file: string): string | undefined {
  try {
    const line = readFileSync(file, "utf8").split("\n").find((candidate) => candidate.startsWith(MARKER));
    const app: unknown = line === undefined ? undefined : JSON.parse(line.slice(MARKER.length));
    return typeof app === "string" ? app : undefined;
  } catch {
    return undefined;
  }
}

/** `PICKY_AGENTD_ROOT_OVERRIDE` and `PICKY_NODE_OVERRIDE` name another agentd and another Node, for developers. */
function launcherBody(app: string, agentdRoot: string): string {
  return [
    `${MARKER}${JSON.stringify(app)}`,
    'import { join } from "node:path";',
    `const entry = join(process.env.PICKY_AGENTD_ROOT_OVERRIDE || ${JSON.stringify(agentdRoot)}, "dist", "cli.js");`,
    "const node = process.env.PICKY_NODE_OVERRIDE;",
    "if (node && node !== process.execPath) {",
    '  const { spawnSync } = await import("node:child_process");',
    '  const { error, status } = spawnSync(node, [entry, ...process.argv.slice(2)], { stdio: "inherit" });',
    '  if (error) console.error(`picky: Node was not found at ${node}. Set PICKY_NODE_OVERRIDE to another one, or unset it.`);',
    "  process.exit(error ? 127 : status ?? 1);",
    "}",
    "process.argv.splice(1, 1, entry); await import(pathToFileURL(entry).href);",
  ].join("\n");
}

function removeIfEmpty(folder: string): void {
  try {
    rmdirSync(folder);
  } catch {
    // Something of somebody else's is in it.
  }
}
