import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProcessControlSeams } from "../platform/process-control.js";
import { daemonIdentity } from "./daemon-identity.js";

const SUPPORT = "C:\\Users\\u\\AppData\\Local\\Picky";

/** Real processes answer for themselves; outside Windows a Unix socket stands in for the pipe. */
describe("recognizing a recorded daemon on Windows", () => {
  let dir: string;
  let entry: string;
  let seams: ProcessControlSeams & { startingWaitMs: number };
  const children: ChildProcess[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "picky-id-"));
    entry = join(dir, "index.mjs");
    seams = { platform: "win32", startingWaitMs: 5_000, ...(process.platform === "win32" ? {} : { pipePath: (role, pid) => join(dir, `${role}-${pid}`) }) };
  });
  afterEach(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function start(options: { role?: "host" | "daemon"; supportDir?: string; opensAfterMs?: number }): number {
    writeFileSync(entry, `import { join } from "node:path";
const control = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "platform", "process-control.ts")).href)});
const seams = { platform: "win32", ...(process.platform === "win32" ? {} : { pipePath: (role, pid) => join(${JSON.stringify(dir)}, role + "-" + pid) }) };
setTimeout(() => control.openProcessControl({ role: ${JSON.stringify(options.role ?? "daemon")}, token: () => "t", details: () => ({ supportDir: ${JSON.stringify(options.supportDir ?? SUPPORT)} }) }, seams), ${options.opensAfterMs ?? 0});
setInterval(() => {}, 1_000);
`);
    const child = spawn(process.execPath, [entry], { stdio: "ignore" });
    children.push(child);
    return child.pid as number;
  }

  it("waits for a daemon that is still starting, and compares folders the way Windows does", async () => {
    const pid = start({ opensAfterMs: 500 });
    const identity = daemonIdentity({ daemonEntry: entry, supportDir: "c:/users/U/AppData/Local/Picky/" }, seams);
    expect(await identity.isDaemonProcess(pid)).toBe(true);
    expect(await identity.isOurDaemon(pid)).toBe(true);
  });

  it("takes another build's entry for ours in this folder, but not for this Host's own daemon", async () => {
    const pid = start({});
    const identity = daemonIdentity({ daemonEntry: join(dir, "newer", "index.mjs"), supportDir: SUPPORT }, seams);
    expect(await identity.isDaemonProcess(pid)).toBe(false);
    expect(await identity.isOurDaemon(pid)).toBe(true);
  });

  it("leaves alone a daemon of another support folder and a process that is no daemon", async () => {
    const places = { daemonEntry: entry, supportDir: SUPPORT };
    const elsewhere = start({ supportDir: "C:\\Users\\u\\AppData\\Local\\Picky Dev" });
    const identity = daemonIdentity(places, seams);
    expect(await identity.isDaemonProcess(elsewhere)).toBe(false);
    expect(await identity.isOurDaemon(elsewhere)).toBe(false);

    const host = start({ role: "host" });
    expect(await daemonIdentity(places, { ...seams, startingWaitMs: 1_000 }).isDaemonProcess(host)).toBe(false);
    expect(await identity.isOurDaemon(host)).toBe(false);
  });
});
