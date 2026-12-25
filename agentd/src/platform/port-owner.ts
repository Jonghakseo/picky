/**
 * Which program listens on a port of this computer, so that a user who has to quit it knows its name (`PickyPortOwnerLookup`). An app
 * with a window goes by the name it shows, any other program by its file's name. Undefined when the system does not say.
 */
import path from "node:path";
import { windowsPowerShellCommand } from "./powershell.js";
import { execFile, windowsSystemProgram } from "./spawn.js";

export interface PortOwner {
  pid: number;
  name: string;
}

export type PortOwnerRunner = (file: string, args: readonly string[], env?: NodeJS.ProcessEnv) => Promise<string>;

const TIMEOUT_MS = 15_000;
/** Windows itself: nothing the user could quit. */
const WINDOWS_SYSTEM_PIDS: ReadonlySet<number> = new Set([0, 4]);

const run: PortOwnerRunner = (file, args, env) => new Promise((resolve, reject) => {
  execFile(file, args, { encoding: "utf8", timeout: TIMEOUT_MS, ...(env ? { env } : {}) }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});

export async function findPortOwner(port: number, options: { platform?: NodeJS.Platform; run?: PortOwnerRunner } = {}): Promise<PortOwner | undefined> {
  const { platform = process.platform, run: runProgram = run } = options;
  try {
    return platform === "win32" ? await onWindows(port, runProgram) : await onPosix(port, runProgram);
  } catch {
    return undefined;
  }
}

async function onWindows(port: number, runProgram: PortOwnerRunner): Promise<PortOwner | undefined> {
  const pid = windowsListener(await runProgram(windowsSystemProgram("netstat.exe"), ["-ano", "-p", "TCP"]), port);
  if (pid === undefined || WINDOWS_SYSTEM_PIDS.has(pid)) return undefined;
  const { command, args, env } = windowsPowerShellCommand(windowsNameQuery(pid));
  const name = Buffer.from((await runProgram(command, args, env)).trim(), "base64").toString("utf8").trim();
  return name === "" ? undefined : { pid, name };
}

/** The word for the state is in the system's language; a listener is the one line without a program at the other end. */
export function windowsListener(output: string, port: number): number | undefined {
  for (const line of output.split(/\r?\n/)) {
    const [, local, , pid] = /^\s*TCP\s+(\S+)\s+(0\.0\.0\.0:0)\s.*?(\d+)\s*$/.exec(line) ?? [];
    if (local?.endsWith(`:${port}`)) return Number(pid);
  }
  return undefined;
}

/** Base64, because the console writes in the system's code page. A program of another user has a name but no file to read. */
function windowsNameQuery(pid: number): string {
  return [
    `$p = [Diagnostics.Process]::GetProcessById(${pid})`,
    "$name = $p.ProcessName + '.exe'",
    "if ($p.MainWindowHandle -ne 0) { try { $shown = $p.MainModule.FileVersionInfo.FileDescription; if ($shown) { $name = $shown } } catch {} }",
    "[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($name)))",
  ].join("; ");
}

async function onPosix(port: number, runProgram: PortOwnerRunner): Promise<PortOwner | undefined> {
  const pid = Number((await runProgram("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"])).split("\n")[0]);
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  const name = path.basename((await runProgram("ps", ["-p", String(pid), "-o", "comm="])).trim());
  return name === "" ? undefined : { pid, name };
}
