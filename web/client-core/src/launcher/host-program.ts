/** Which Host this client starts, and how its process is started. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildBackgroundLaunchEnvironment, readAppLaunchSettings } from "@src/host/background-environment";
import { HOST_LIFETIME_ENV, readBuildInfo, type BuildInfo } from "@src/host/lifetime";

export interface HostExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface HostProcess {
  readonly pid: number;
  /** Also what a daemon of an earlier Host still writes to this process's pipes. */
  onOutput(listener: (stream: "stdout" | "stderr", chunk: Buffer) => void): void;
  /** Once, after everything it wrote was handed over. */
  onExit(listener: (exit: HostExit) => void): void;
}

/** Tests replace it. Rejects when nothing could be started. */
export interface HostStarter {
  start(environment: NodeJS.ProcessEnv): Promise<HostProcess>;
}

export interface HostProgram {
  node: string;
  arguments: string[];
  folder: string;
  build: BuildInfo;
  /** A checkout, not what was installed. */
  isFromSources: boolean;
}

export class HostFilesMissing extends Error {}

/**
 * The Host of the agentd folder: its sources with tsx in a checkout, whatever was compiled there earlier, else the compiled one. `PICKY_NODE_PATH` names another Node than the
 * one that runs this process.
 */
export function findHostProgram(agentdRoot: string, environment: NodeJS.ProcessEnv = process.env): HostProgram {
  const node = environment.PICKY_NODE_PATH?.trim() || process.execPath;
  if (!existsSync(node)) throw new HostFilesMissing(`Node was not found at ${node}.`);
  if (!existsSync(join(agentdRoot, "package.json"))) throw new HostFilesMissing(`picky-agentd was not found at ${agentdRoot}.`);
  const built = join(agentdRoot, "dist", "host", "index.js");
  const source = join(agentdRoot, "src", "host", "index.ts");
  if (existsSync(source)) return { node, arguments: ["--import=tsx", source], folder: agentdRoot, build: readBuildInfo(join(agentdRoot, "src")), isFromSources: true };
  if (existsSync(built)) return { node, arguments: [built], folder: agentdRoot, build: readBuildInfo(join(agentdRoot, "dist")), isFromSources: false };
  throw new HostFilesMissing(`The Host of picky-agentd was not found in ${agentdRoot}.`);
}

/**
 * What the Mac app gives a Host that is its child (`baseLaunchEnvironment`): the settings, Pi, and `PATH` that a background Host works
 * out for itself, then the tie to this process. The Host and its daemons end by themselves when `parentPid` is gone.
 */
export function hostEnvironment(options: { base: NodeJS.ProcessEnv; supportDir: string; token: string; build: BuildInfo; runId: string; parentPid?: number }): NodeJS.ProcessEnv {
  const { base, supportDir, token, build, runId, parentPid = process.pid } = options;
  return {
    ...buildBackgroundLaunchEnvironment({ env: base, appSupportDir: supportDir, token, build, settings: readAppLaunchSettings(supportDir), homeDir: homedir() }),
    [HOST_LIFETIME_ENV]: "app",
    // There is no Mac app beside it: this Host keeps the settings and runs remote access itself (`HOST_APP_SETTINGS_ENV`).
    PICKY_HOST_APP_SETTINGS: "host",
    PICKY_AGENTD_PARENT_PID: String(parentPid),
    PICKY_APP_RUN_ID: runId,
  };
}

export function nodeHostStarter(program: HostProgram): HostStarter {
  return {
    start: async (environment) => {
      const child = spawn(program.node, program.arguments, { cwd: program.folder, env: environment, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      child.on("error", () => {});
      return {
        pid: child.pid!,
        onOutput: (listener) => {
          child.stdout.on("data", (chunk: Buffer) => listener("stdout", chunk));
          child.stderr.on("data", (chunk: Buffer) => listener("stderr", chunk));
        },
        // Not "close": a daemon that outlives its Host keeps the pipes open.
        onExit: (listener) => child.once("exit", (code, signal) => setImmediate(() => listener({ code, signal }))),
      };
    },
  };
}
