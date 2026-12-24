/** A second, real process with the Windows control endpoint. Outside Windows a Unix socket in the test's folder stands in for the named pipe. */
import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect } from "vitest";
import type { ProcessControlSeams, ProcessDetails, ProcessRole } from "../process-control.js";

export const KEY = "the-support-folder-control-key";

export function windowsSeams(dir: string): ProcessControlSeams {
  return { platform: "win32", ...(process.platform === "win32" ? {} : { pipePath: (id) => join(dir, id) }) };
}

export interface ControlledScript {
  role: ProcessRole;
  /** The recorded id; without one the process reads it from its environment, as a real one does. */
  controlId?: string;
  key?: string;
  details?: ProcessDetails;
  opensAfterMs?: number;
  /** The pid it claims, for a pid that was given out again. */
  pid?: number;
  /** Runs once the endpoint listens (unless it opens later), with `control` (the module) and `seams` in scope. */
  body?: string;
}

/** The source of a process that opens an endpoint, runs `body`, prints "up", and stays. */
export function controlledSource(dir: string, script: ControlledScript): string {
  const open = `await control.openProcessControl({ role: ${JSON.stringify(script.role)}, controlId: ${script.controlId === undefined ? "control.takeControlId()" : JSON.stringify(script.controlId)}, key: () => ${JSON.stringify(script.key ?? KEY)}, details: () => (${JSON.stringify(script.details ?? {})}), onMoved: (id) => console.log(control.controlMovedLine(id)), onError: (error) => console.log("error " + error.message) }, seams).listening;`;
  return `import { writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
const control = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "process-control.ts")).href)});
const seams = { platform: "win32", ...(process.platform === "win32" ? {} : { pipePath: (id) => join(${JSON.stringify(dir)}, id) }) };
setInterval(() => {}, 1_000);
${script.pid === undefined ? "" : `Object.defineProperty(process, "pid", { value: ${script.pid} });`}
${script.opensAfterMs === undefined ? open : `setTimeout(async () => { ${open} }, ${script.opensAfterMs});`}
${script.body ?? ""}
console.log("up");
`;
}

/** Keeps the process from answering anything from now on, for `ms`. */
export const hang = (ms = 60_000): string => `setTimeout(() => { for (const end = Date.now() + ${ms}; Date.now() < end;); }, 0);`;

export class ControlledProcesses {
  private readonly started: ChildProcess[] = [];

  constructor(private readonly dir: string) {}

  async start(script: ControlledScript): Promise<{ pid: number; entry: string; lines: () => string[]; exited: Promise<number | null> }> {
    return this.run(controlledSource(this.dir, script));
  }

  async run(source: string): Promise<{ pid: number; entry: string; lines: () => string[]; exited: Promise<number | null> }> {
    const entry = join(this.dir, `entry-${this.started.length}.mjs`);
    writeFileSync(entry, source);
    const child = spawn(process.execPath, [entry], { stdio: ["ignore", "pipe", "inherit"] });
    this.started.push(child);
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
    await expect.poll(() => output, { timeout: 30_000 }).toContain("up");
    return { pid: child.pid as number, entry, lines: () => output.trim().split("\n"), exited };
  }

  stop(): void {
    for (const child of this.started.splice(0)) child.kill("SIGKILL");
  }
}

/** Short enough for a Unix socket path on macOS (104 bytes) with a control id behind it. */
export const controlDirPrefix = (): string => join(tmpdir(), "pc-");
